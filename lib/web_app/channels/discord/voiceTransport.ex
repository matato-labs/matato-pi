defmodule WebApp.Channels.Discord.VoiceTransport do
  @moduledoc "Narrow pinned-Nostrum boundary. Nostrum alone owns RTP, Opus/Ogg and DAVE."

  def join(connection, guild, channel),
    do: bot(connection, fn -> Nostrum.Voice.join_channel(guild, channel, false, true, false) end)

  def listen(connection, guild, channel),
    do:
      bot(connection, fn -> Nostrum.Api.Self.update_voice_state(guild, channel, false, false) end)

  def leave(connection, guild) do
    bot(connection, fn ->
      Nostrum.Voice.stop(guild)
      Nostrum.Voice.leave_channel(guild)
      Nostrum.Voice.remove_voice(guild)
      :ok
    end)
  end

  def status(connection, guild), do: bot(connection, fn -> current(connection, guild) end)
  def pull(connection, guild), do: bot(connection, fn -> receive_packet(connection, guild) end)

  defp current(connection, guild) do
    Nostrum.Voice.connect_to_gateway(guild)
    voice = Nostrum.Voice.get_voice(guild)

    if Nostrum.Voice.ready?(guild) and voice.dave_session != nil and
         Dave.protocol_version(voice.dave_session) > 0 and Dave.ready?(voice.dave_session) and
         Dave.status(voice.dave_session) == :active do
      generation =
        {voice.session_pid, voice.session, voice.dave_session, Dave.epoch(voice.dave_session)}

      with :ok <- participants(connection, voice.session_pid), do: {:ready, generation}
    else
      {:error, :voice_not_ready}
    end
  end

  defp receive_packet(connection, guild) do
    with {:ready, {session, _, _, _} = generation} <- current(connection, guild),
         before <- Nostrum.Voice.Session.get_ws_state(session),
         [packet] <- Nostrum.Voice.listen(guild, 1),
         {:ready, ^generation} <- current(connection, guild) do
      ws = Nostrum.Voice.Session.get_ws_state(session)
      identities = stable_identities(before, ws)
      {:ok, generation, identities, packet}
    else
      {:error, reason} -> {:error, reason}
      _ -> {:error, :voice_session_changed}
    end
  end

  defp stable_identities(before, after_state) do
    Map.filter(after_state.ssrc_map, fn {ssrc, user} ->
      Map.get(before.ssrc_map, ssrc) == user and MapSet.member?(before.connected_clients, user) and
        MapSet.member?(after_state.connected_clients, user) and
        not Dave.can_passthrough?(after_state.dave_session, user)
    end)
  end

  def encode(packets),
    do: packets |> Nostrum.Voice.create_ogg_bitstream() |> IO.iodata_to_binary()

  def play(connection, guild, bytes, expected) do
    bot(connection, fn -> play_ready(connection, guild, bytes, expected) end)
  end

  defp play_ready(connection, guild, bytes, expected) do
    case current(connection, guild) do
      {:ready, ^expected} -> Nostrum.Voice.play(guild, bytes, :pipe, duration: "30")
      _ -> {:error, :stale_voice_session}
    end
  end

  def fence(connection, guild, expected) do
    case status(connection, guild) do
      {:ready, ^expected} -> :ok
      _ -> {:error, :stale_voice_session}
    end
  end

  defp participants(connection, session) do
    with {:ok, policy} <- WebApp.Channels.Discord.LiveVoice.policy(connection),
         %{id: bot_id} <- Nostrum.Cache.Me.get() do
      ws = Nostrum.Voice.Session.get_ws_state(session)
      allowed = MapSet.new([to_string(bot_id) | policy.participants])
      present = MapSet.new(ws.connected_clients, &to_string/1)
      if MapSet.subset?(present, allowed), do: :ok, else: {:error, :voice_participant_not_allowed}
    else
      _ -> {:error, :voice_identity_unavailable}
    end
  end

  def stop(connection, guild), do: bot(connection, fn -> Nostrum.Voice.stop(guild) end)
  defp bot(connection, fun), do: Nostrum.Bot.with_bot("channel:#{connection.id}", fun)
end
