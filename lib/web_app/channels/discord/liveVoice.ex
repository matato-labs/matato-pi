defmodule WebApp.Channels.Discord.LiveVoice do
  @moduledoc """
  Explicit, supervised per-guild voice session. No auto join or listen.

  Connection config must contain `"voice" => %{"guild_id" => "...",
  "channel_id" => "...", "participant_ids" => ["..."]}`. At most eight
  participants, all in allowed_sender_ids; channel must be in allowed_destination_ids.
  Actions are string maps: `join`, `listen`, `speak` (text), `interrupt`, `leave`.
  One fixed guild/channel per connection; actions cannot override destinations.

  Four sessions maximum per Gateway; one pull and one STT/TTS job per session, no
  pending job queue. Single-speaker capture drops overlaps, unknown SSRCs and
  discontinuous packets. Finalize after 800ms silence or 10 seconds/500 packets;
  1MB utterance cap, 60s inactivity, 15 minute session and 15s join deadline.
  A changed voice session stops capture and leaves: explicit rejoin is required.
  Only finalized attributed transcripts reach Channels.receive_event, never packets.
  """
  use GenServer
  alias WebApp.Channels.{Media, Voice}
  alias WebApp.Channels.Discord.VoiceTransport

  def supervisor_name(connection), do: {:global, {__MODULE__, connection.id, connection.epoch}}
  defp name(connection), do: {:global, {__MODULE__, :session, connection.id, connection.epoch}}

  def action(connection, %{"action" => "join"}) do
    with {:ok, policy} <- policy(connection) do
      case DynamicSupervisor.start_child(
             supervisor_name(connection),
             {__MODULE__, {connection, policy}}
           ) do
        {:ok, _pid} -> {:ok, %{state: "joining", live_verified: false}}
        {:error, {:already_started, _}} -> {:error, :voice_already_joined}
        error -> error
      end
    end
  catch
    :exit, _ -> {:error, :voice_gateway_unavailable}
  end

  def action(connection, %{"action" => action} = attrs)
      when action in ["listen", "speak", "interrupt", "leave"] do
    GenServer.call(name(connection), {action, attrs})
  catch
    :exit, _ -> {:error, :voice_session_unavailable}
  end

  def action(_, _), do: {:error, :unsupported_voice_action}

  def status(connection) do
    GenServer.call(name(connection), :status)
  catch
    :exit, _ -> %{state: "disconnected", live_verified: false}
  end

  @doc false
  def provider_state(options, payload, bot_id) do
    name = {__MODULE__, :session, options.channel_connection_id, options.channel_connection_epoch}

    case :global.whereis_name(name) do
      :undefined -> :ok
      pid -> GenServer.cast(pid, {:membership, payload, bot_id})
    end
  end

  def policy(%{provider: "discord", enabled: true, config: %{"voice" => config}} = connection) do
    with %{"guild_id" => guild, "channel_id" => channel, "participant_ids" => participants} <-
           config,
         true <- is_binary(guild) and is_binary(channel),
         {guild_id, ""} when guild_id > 0 <- Integer.parse(guild),
         {channel_id, ""} when channel_id > 0 <- Integer.parse(channel),
         true <- is_list(participants) and length(participants) in 1..8,
         true <-
           Enum.all?(participants, &(discord_id?(&1) and &1 in connection.allowed_sender_ids)),
         true <- guild == to_string(guild_id) and channel == to_string(channel_id),
         true <- channel in connection.allowed_destination_ids do
      {:ok, %{guild: guild_id, channel: channel_id, participants: participants}}
    else
      _ -> {:error, :voice_policy_required}
    end
  rescue
    ArgumentError -> {:error, :voice_policy_required}
  end

  def policy(_), do: {:error, :voice_policy_required}

  defp discord_id?(value) when is_binary(value) do
    case Integer.parse(value) do
      {id, ""} when id > 0 -> value == to_string(id)
      _ -> false
    end
  end

  defp discord_id?(_), do: false

  def child_spec(args),
    do: %{id: __MODULE__, start: {__MODULE__, :start_link, [args]}, restart: :temporary}

  def start_link({connection, _policy} = args),
    do: GenServer.start_link(__MODULE__, args, name: name(connection))

  @impl true
  def init({connection, policy}) do
    Process.flag(:trap_exit, true)
    transport = Application.get_env(:web_app, :discord_voice_transport, VoiceTransport)

    case transport.join(connection, policy.guild, policy.channel) do
      :ok ->
        now = now()
        Process.send_after(self(), :tick, 250)

        {:ok,
         %{
           connection: connection,
           policy: policy,
           transport: transport,
           listening: false,
           session: nil,
           utterance: nil,
           pull: nil,
           work: nil,
           started: now,
           active: now
         }}

      _ ->
        {:stop, :voice_join_failed}
    end
  end

  @impl true
  def handle_call(:status, _from, state) do
    status = %{
      state: if(is_nil(state.session), do: "joining", else: "ready"),
      listening: state.listening,
      working: not is_nil(state.work),
      live_verified: false
    }

    {:reply, status, state}
  end

  def handle_call({"leave", _}, _from, state),
    do: {:stop, :normal, {:ok, %{state: "left"}}, state}

  def handle_call({"listen", _}, _from, state) do
    case state.transport.listen(state.connection, state.policy.guild, state.policy.channel) do
      :ok ->
        {:reply, {:ok, %{state: "listening_requested"}},
         %{state | listening: true, active: now()}}

      _ ->
        {:reply, {:error, :voice_listen_failed}, state}
    end
  end

  def handle_call({"interrupt", _}, _from, state) do
    cancel(state.work)
    state.transport.stop(state.connection, state.policy.guild)
    {:reply, {:ok, %{state: "interrupted"}}, %{state | work: nil, active: now()}}
  end

  def handle_call({"speak", _}, _from, %{session: nil} = state),
    do: {:reply, {:error, :voice_not_ready}, state}

  def handle_call({"speak", %{"text" => text}}, _from, %{work: nil} = state)
      when is_binary(text) and byte_size(text) in 1..4000 do
    work = task(fn -> service(:synthesize_audio, text) end, :speech)

    {:reply, {:ok, %{state: "synthesizing"}}, %{state | work: work, active: now()}}
  end

  def handle_call({"speak", _}, _from, state),
    do: {:reply, {:error, :voice_busy_or_invalid_text}, state}

  @impl true
  def handle_cast({:membership, member, bot_id}, state) do
    guild = to_string(member.guild_id)
    channel = to_string(member.channel_id)
    actor = to_string(member.user_id)
    policy = state.policy
    known = actor in [bot_id | policy.participants]
    relevant = guild == to_string(policy.guild)
    at_destination = channel == to_string(policy.channel)

    if relevant and ((at_destination and not known) or (known and not at_destination)) do
      {:stop, :normal, state}
    else
      {:noreply, state}
    end
  end

  @impl true
  def handle_info(:tick, state) do
    cond do
      now() - state.started >= 900_000 or now() - state.active >= 60_000 ->
        {:stop, :normal, state}

      state.session == nil and now() - state.started >= 15_000 ->
        {:stop, :normal, state}

      true ->
        state =
          if state.utterance && now() - state.utterance.last >= 800,
            do: finalize(state),
            else: state

        state = if state.pull == nil, do: start_pull(state), else: state
        Process.send_after(self(), :tick, 250)
        {:noreply, state}
    end
  end

  def handle_info({ref, result}, %{pull: %{task: %{ref: ref}}} = state) do
    Process.demonitor(ref, [:flush])
    state = %{state | pull: nil}

    case result do
      {:ok, session, identities, packet} ->
        accept(state, session, identities, packet)

      {:ready, session} when state.session == nil or state.session == session ->
        {:noreply, %{state | session: session}}

      {:error, :voice_not_ready} when state.session == nil ->
        {:noreply, state}

      _ ->
        {:stop, :normal, state}
    end
  end

  def handle_info({ref, result}, %{work: %{task: %{ref: ref}, kind: kind}} = state) do
    Process.demonitor(ref, [:flush])
    cleanup(state.work)
    state = %{state | work: nil}

    case {kind, result} do
      {:speech, {:ok, bytes}} ->
        state.transport.play(state.connection, state.policy.guild, bytes, state.session)

      {{:transcript, event}, {:ok, text}} when is_binary(text) and byte_size(text) in 1..16_000 ->
        receiver =
          Application.get_env(:web_app, :discord_voice_receiver, &WebApp.Channels.receive_event/3)

        with :ok <- state.transport.fence(state.connection, state.policy.guild, state.session) do
          receiver.(state.connection.id, state.connection.epoch, %{event | text: text})
        end

      _ ->
        :ok
    end

    {:noreply, state}
  end

  def handle_info({:deadline, ref}, state) do
    cond do
      state.pull && state.pull.task.ref == ref ->
        cancel(state.pull)
        {:noreply, %{state | pull: nil}}

      state.work && state.work.task.ref == ref ->
        cancel(state.work)
        {:noreply, %{state | work: nil}}

      true ->
        {:noreply, state}
    end
  end

  def handle_info({:DOWN, _, :process, _, _}, state), do: {:noreply, state}
  def handle_info({:EXIT, _, _}, state), do: {:noreply, state}
  def handle_info({ref, _result}, state) when is_reference(ref), do: {:noreply, state}

  defp start_pull(state) do
    operation = if state.listening, do: :pull, else: :status

    pull =
      task(
        fn -> apply(state.transport, operation, [state.connection, state.policy.guild]) end,
        :pull
      )

    %{state | pull: pull}
  end

  defp accept(%{session: previous} = state, session, _ids, _packet)
       when previous != nil and previous != session, do: {:stop, :normal, state}

  defp accept(state, session, identities, {{seq, timestamp, ssrc}, bytes})
       when is_binary(bytes) and byte_size(bytes) in 1..8192 do
    actor = identities |> Map.get(ssrc, "") |> to_string()
    state = %{state | session: session}

    if actor in state.policy.participants do
      {:noreply, state |> append(actor, {{seq, timestamp, ssrc}, bytes}) |> start_pull()}
    else
      {:noreply, start_pull(state)}
    end
  end

  defp accept(state, _session, _ids, _packet), do: {:noreply, state}

  defp append(%{utterance: nil} = state, actor, {{seq, timestamp, ssrc}, bytes}) do
    %{
      state
      | active: now(),
        utterance: %{
          actor: actor,
          ssrc: ssrc,
          seq: seq,
          timestamp: timestamp,
          packets: [bytes],
          count: 1,
          bytes: byte_size(bytes),
          started: now(),
          last: now()
        }
    }
  end

  defp append(%{utterance: utterance} = state, actor, {{seq, timestamp, ssrc}, bytes}) do
    cond do
      utterance.actor != actor or utterance.ssrc != ssrc ->
        state

      rem(utterance.seq + 1, 65_536) != seq or
          rem(utterance.timestamp + 960, 4_294_967_296) != timestamp ->
        %{state | utterance: nil}

      utterance.bytes + byte_size(bytes) > 1_000_000 ->
        %{state | utterance: nil}

      true ->
        utterance = %{
          utterance
          | seq: seq,
            timestamp: timestamp,
            packets: [bytes | utterance.packets],
            count: utterance.count + 1,
            bytes: utterance.bytes + byte_size(bytes),
            last: now()
        }

        state = %{state | utterance: utterance, active: now()}

        if utterance.count >= 500 or now() - utterance.started >= 10_000,
          do: finalize(state),
          else: state
    end
  end

  defp finalize(%{work: nil, utterance: %{count: count} = utterance} = state) when count >= 2 do
    event = %{
      event_key:
        "discord:voice:" <> Base.url_encode64(:crypto.strong_rand_bytes(24), padding: false),
      kind: "voice_segment",
      channel_key: to_string(state.policy.channel),
      guild_key: to_string(state.policy.guild),
      thread_key: "",
      actor_key: utterance.actor,
      external_message_key: "",
      text: "",
      metadata: %{source: "discord_voice"}
    }

    case admit_utterance(state.transport, utterance.packets) do
      {:ok, artifact} ->
        work = task(fn -> service(:transcribe, artifact) end, {:transcript, event})
        %{state | utterance: nil, work: Map.put(work, :artifact, artifact)}

      {:error, _} ->
        %{state | utterance: nil}
    end
  end

  defp finalize(state), do: %{state | utterance: nil}

  defp admit_utterance(transport, packets) do
    Media.admit(transport.encode(Enum.reverse(packets)))
  rescue
    _ -> {:error, :invalid_voice_packets}
  end

  defp task(fun, kind) do
    task =
      Task.async(fn ->
        try do
          fun.()
        rescue
          _ -> {:error, :voice_operation_failed}
        catch
          _, _ -> {:error, :voice_operation_failed}
        end
      end)

    Process.send_after(self(), {:deadline, task.ref}, if(kind == :pull, do: 1000, else: 65_000))
    %{task: task, kind: kind}
  end

  defp service(operation, input),
    do: apply(Application.get_env(:web_app, :discord_voice_service, Voice), operation, [input])

  defp cancel(nil), do: :ok

  defp cancel(%{task: task} = job) do
    Task.shutdown(task, :brutal_kill)
    cleanup(job)
  end

  defp cleanup(%{artifact: artifact}), do: Media.delete(artifact)
  defp cleanup(_), do: :ok

  defp now do
    clock =
      Application.get_env(:web_app, :discord_voice_clock, fn ->
        System.monotonic_time(:millisecond)
      end)

    clock.()
  end

  @impl true
  def terminate(_, state) do
    cancel(state.pull)
    cancel(state.work)
    state.transport.leave(state.connection, state.policy.guild)
    :ok
  catch
    _, _ -> :ok
  end
end
