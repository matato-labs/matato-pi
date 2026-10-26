defmodule WebApp.Channels.VoiceActionsTest do
  use ExUnit.Case, async: false
  require Ecto.Query
  alias WebApp.Channels
  alias WebApp.Channels.{Binding, Connection, VoiceActions}
  alias WebApp.Channels.Discord.{LiveVoice, VoiceFake}
  alias WebApp.Data.Repo

  setup do
    previous =
      Map.new(
        [:channels_runtime, :discord_voice_transport, :discord_voice_test_owner],
        &{&1, Application.get_env(:web_app, &1)}
      )

    Application.put_env(:web_app, :channels_runtime, WebApp.ChannelsRuntime)
    Application.put_env(:web_app, :discord_voice_transport, VoiceFake)
    Application.put_env(:web_app, :discord_voice_test_owner, self())

    :ok = WebApp.Settings.put_secret(%{key: "unused.fake", value: "voiceFakeToken"})

    connection =
      Repo.insert!(%Connection{
        provider: "discord",
        label: "Voice tools",
        mode: "gateway",
        secret_ref: "unused.fake",
        enabled: true,
        state: "connected",
        bot_id: "voiceFixture",
        credential_fingerprint: WebApp.Channels.Credentials.fingerprint("voiceFakeToken"),
        allowed_sender_ids: ["200"],
        allowed_destination_ids: ["100", "900"],
        config: %{
          "voice" => %{"guild_id" => "400", "channel_id" => "900", "participant_ids" => ["200"]}
        }
      })

    binding =
      Repo.insert!(%Binding{
        connection_id: connection.id,
        channel_key: "100",
        guild_key: "400",
        scope_key: "200",
        session_id: "voiceTools#{System.unique_integer([:positive])}"
      })

    start_supervised!(
      Supervisor.child_spec(
        {DynamicSupervisor,
         name: LiveVoice.supervisor_name(connection), strategy: :one_for_one, max_children: 4},
        id: :voiceTools
      )
    )

    on_exit(fn ->
      Channels.disconnect(connection.id)
      Repo.delete_all(Ecto.Query.from(b in Binding, where: b.connection_id == ^connection.id))
      Repo.delete!(connection)
      WebApp.Settings.delete_secret("unused.fake")

      for {key, value} <- previous do
        if is_nil(value),
          do: Application.delete_env(:web_app, key),
          else: Application.put_env(:web_app, key, value)
      end
    end)

    %{
      connection: connection,
      binding: binding,
      context: %{session_id: binding.session_id, agent_id: nil, generation: "runtime-generation"}
    }
  end

  test "only an admitted participant in the configured guild can request live controls", c do
    assert "voice_join" in VoiceActions.capabilities(c.connection, c.binding)
    assert [] == VoiceActions.capabilities(c.connection, %{c.binding | guild_key: "other"})
    assert [] == VoiceActions.capabilities(c.connection, %{c.binding | scope_key: "999"})

    assert {:error, :forbidden_or_stale} =
             Channels.perform_action(%{c.context | generation: "old"}, %{"action" => "voice_join"})

    assert {:error, :forbidden_or_stale} =
             Channels.perform_action(c.context, %{
               "action" => "voice_join",
               "destination" => "999"
             })

    refute_receive {:join, _, _, _}
  end

  test "tool controls report safe process state and never claim live verification", c do
    assert {:ok, %{state: "joining", live_verified: false}} =
             Channels.perform_action(c.context, %{"action" => "voice_join"})

    assert_receive {:join, 1, 400, 900}

    assert {:ok, %{voice: %{state: "joining", listening: false, live_verified: false} = status}} =
             Channels.perform_action(c.context, %{"action" => "status"})

    refute Map.has_key?(status, :participants)

    assert {:ok, %{state: "left"}} =
             Channels.perform_action(c.context, %{"action" => "voice_leave"})

    assert %{state: "disconnected", live_verified: false} = LiveVoice.status(c.connection)
  end
end
