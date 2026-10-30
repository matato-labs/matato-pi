defmodule WebApp.Channels.IntegrationTest do
  use ExUnit.Case, async: false
  import ExUnit.CaptureLog
  alias WebApp.Channels
  alias WebApp.Channels.{Binding, Connection, Delivery, Event, Worker}
  alias WebApp.Data.Repo
  alias WebApp.Settings

  setup do
    clear()
    Application.put_env(:web_app, :telegram_req_options, plug: {Req.Test, __MODULE__})
    Application.put_env(:web_app, :discord_req_options, plug: {Req.Test, __MODULE__})
    Req.Test.set_req_test_to_shared()
    stub()

    on_exit(fn ->
      for c <- Channels.list_connections(), do: Channels.disconnect(c.id)
      Worker.flush()
      clear()

      for key <- ["channels.telegram.botToken", "channels.discord.botToken", "integration.legacy"],
          do: Settings.delete_secret(key)

      Application.delete_env(:web_app, :telegram_req_options)
      Application.delete_env(:web_app, :discord_req_options)
    end)

    :ok
  end

  defp clear do
    Worker.run(fn ->
      for schema <- [Delivery, Event, Binding, Connection], do: Repo.delete_all(schema)
    end)
  end

  defp stub do
    Req.Test.stub(__MODULE__, fn conn ->
      case Path.basename(conn.request_path) do
        "getMe" -> Req.Test.json(conn, %{ok: true, result: %{id: 123, is_bot: true}})
        "getUpdates" -> Req.Test.json(conn, %{ok: true, result: []})
      end
    end)
  end

  test "save encrypts the token, connects, and admits only allowed senders in any destination" do
    assert {:ok, c} = Channels.save_integration("telegram", "private-token", ["7"])
    assert c.state == "connected"
    assert c.label == "Telegram"
    assert c.mode == "polling"
    assert c.enabled
    assert c.agent_id == nil
    assert c.config == %{}
    assert c.allowed_destination_ids == []
    assert {:ok, "private-token"} = Settings.fetch_secret(c.secret_ref)

    %{rows: [[ciphertext]]} =
      Repo.query!("SELECT ciphertext FROM secrets WHERE key = $1", [c.secret_ref])

    assert :binary.match(ciphertext, "private-token") == :nomatch
    refute inspect(c) =~ "private-token"

    input = %{
      event_key: "allowed",
      kind: "message",
      actor_key: "7",
      channel_key: "anywhere",
      text: "/status"
    }

    assert {:ok, event} = Channels.receive_event(c.id, c.epoch, input)
    Worker.run(fn -> Channels.update(event, %{state: "rejected"}) end)

    assert {:error, :forbidden_or_stale} =
             Channels.receive_event(c.id, c.epoch, %{input | actor_key: "8", event_key: "denied"})

    assert [%{channel_key: "anywhere"}] = Channels.message_destinations()
    assert Channels.explicit_route?(c, %{channel_key: "anywhere", guild_key: "", thread_key: ""})
    refute Channels.explicit_route?(c, %{channel_key: "spoof", guild_key: "", thread_key: ""})

    refute Channels.explicit_route?(c, %{
             channel_key: "anywhere",
             guild_key: "spoof",
             thread_key: ""
           })

    refute Channels.explicit_route?(c, %{
             channel_key: "anywhere",
             guild_key: "",
             thread_key: "spoof"
           })
  end

  test "blank token reuses the first connection, migrates its secret, and clears removed options" do
    :ok = Settings.put_secret(%{key: "integration.legacy", value: "private-token"})

    {:ok, old} =
      Channels.configure_connection(%{
        "provider" => "telegram",
        "label" => "Custom",
        "mode" => "polling",
        "secret_ref" => "integration.legacy",
        "allowed_sender_ids" => ["7"],
        "allowed_destination_ids" => ["old"],
        "config" => %{"native_actions" => ["pin"]}
      })

    assert {:ok, first} = Channels.save_integration("telegram", "", ["7"])
    assert first.id == old.id
    assert first.secret_ref == "channels.telegram.botToken"
    assert first.config == %{}
    Worker.run(fn -> Channels.update(first, %{cursor: "12345"}) end)
    [{adapter, _}] = Registry.lookup(WebApp.Channels.AdapterRegistry, first.id)
    monitor = Process.monitor(adapter)
    assert {:ok, updated} = Channels.save_integration("telegram", "  ", ["8"])
    assert_receive {:DOWN, ^monitor, :process, ^adapter, _}
    assert updated.id == first.id
    assert updated.epoch > first.epoch
    assert updated.cursor == "12345"
    assert updated.allowed_sender_ids == ["8"]
    assert length(Channels.list_connections()) == 1
    assert {:ok, "private-token"} = Settings.fetch_secret(updated.secret_ref)
  end

  test "token replacement reconnects with a fresh bot identity and retires old bindings" do
    assert {:ok, first} = Channels.save_integration("telegram", "first-token", ["7"])
    binding = Repo.insert!(%Binding{connection_id: first.id, channel_key: "9", scope_key: "7"})

    Req.Test.stub(__MODULE__, fn conn ->
      if Path.basename(conn.request_path) == "getMe",
        do: Req.Test.json(conn, %{ok: true, result: %{id: 456, is_bot: true}}),
        else: Req.Test.json(conn, %{ok: true, result: []})
    end)

    assert {:ok, updated} = Channels.save_integration("telegram", "second-token", ["7"])
    assert updated.id == first.id
    assert updated.bot_id == "456"
    assert Repo.get!(Binding, binding.id).state == "retired"
    assert {:ok, "second-token"} = Settings.fetch_secret(updated.secret_ref)
  end

  test "invalid input does not disconnect an active integration or leak a token" do
    assert {:ok, first} = Channels.save_integration("telegram", "private-token", ["7"])

    for ids <- [[], ["*"], [""]] do
      assert {:error, changeset} = Channels.save_integration("telegram", "private-token", ids)
      refute changeset.valid?
      refute inspect(changeset) =~ "private-token"
    end

    assert Channels.status(first.id).epoch == first.epoch
    assert Channels.status(first.id).state == "connected"

    assert {:error, :invalid_integration} =
             Channels.save_integration("other", "private-token", ["7"])
  end

  test "failed token replacement disconnects the old adapter and returns no provider details" do
    assert {:ok, first} = Channels.save_integration("telegram", "first-token", ["7"])
    [{adapter, _}] = Registry.lookup(WebApp.Channels.AdapterRegistry, first.id)
    monitor = Process.monitor(adapter)

    Req.Test.stub(__MODULE__, fn conn ->
      Req.Test.json(conn, %{ok: false, description: "replacement-token"})
    end)

    assert {:error, :identity_verification_failed} =
             Channels.save_integration("telegram", "replacement-token", ["8"])

    assert_receive {:DOWN, ^monitor, :process, ^adapter, _}
    assert Registry.lookup(WebApp.Channels.AdapterRegistry, first.id) == []
    assert Channels.status(first.id).state == "disconnected"
    assert Channels.status(first.id).allowed_sender_ids == ["8"]
    refute inspect(Channels.status(first.id)) =~ "replacement-token"
    assert {:ok, "replacement-token"} = Settings.fetch_secret(first.secret_ref)
  end

  test "missing tokens and provider failures return safe errors" do
    assert {:error, :token_required} = Channels.save_integration("telegram", "", ["7"])
    assert Channels.list_connections() == []
    Req.Test.stub(__MODULE__, fn _conn -> raise "private-token" end)

    log =
      capture_log(fn ->
        assert {:error, :identity_verification_failed} =
                 Channels.save_integration("discord", "private-token", ["7"])
      end)

    refute log =~ "private-token"
    [saved] = Channels.list_connections()
    assert saved.provider == "discord"
    assert saved.label == "Discord"
    assert saved.mode == "gateway"
    assert saved.state == "disconnected"
    refute inspect(saved) =~ "private-token"
  end
end
