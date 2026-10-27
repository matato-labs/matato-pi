defmodule WebApp.Channels.CredentialsTest do
  use ExUnit.Case, async: false
  alias WebApp.Channels
  alias WebApp.Channels.{Attempt, Binding, Connection, Credentials, Delivery, Event, Part, Worker}
  alias WebApp.Channels.Telegram.Client
  alias WebApp.Data.Repo

  setup do
    clear()
    Application.put_env(:web_app, :telegram_req_options, plug: {Req.Test, __MODULE__})
    Req.Test.set_req_test_to_shared()

    Req.Test.stub(__MODULE__, fn conn ->
      case Path.basename(conn.request_path) do
        "getMe" -> Req.Test.json(conn, %{ok: true, result: %{id: 123, is_bot: true}})
        "getUpdates" -> Req.Test.json(conn, %{ok: true, result: []})
      end
    end)

    on_exit(fn ->
      for c <- Channels.list_connections(), do: Channels.disconnect(c.id)
      Worker.flush()
      clear()

      for ref <- ["credentials.first", "credentials.alias"],
          do: WebApp.Settings.delete_secret(ref)

      Application.delete_env(:web_app, :telegram_req_options)
    end)

    :ok
  end

  defp clear do
    Worker.run(fn ->
      for schema <- [Attempt, Part, Delivery, Event, Binding, Connection],
          do: Repo.delete_all(schema)
    end)
  end

  defp configure(ref, token) do
    :ok = WebApp.Settings.put_secret(%{key: ref, value: token})

    {:ok, c} =
      Channels.configure_connection(%{
        "provider" => "telegram",
        "label" => ref,
        "secret_ref" => ref,
        "enabled" => true,
        "mode" => "polling",
        "allowed_sender_ids" => ["7"],
        "allowed_destination_ids" => ["9"]
      })

    c
  end

  defp event(key),
    do: %{event_key: key, kind: "message", actor_key: "7", channel_key: "9", text: "/status"}

  test "browser string IDs own and terminate the same adapter as integer IDs" do
    connection = configure("credentials.first", "A")
    id = to_string(connection.id)
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      if String.ends_with?(conn.request_path, "/getMe") do
        Req.Test.json(conn, %{ok: true, result: %{id: 123, is_bot: true}})
      else
        send(owner, {:polling, self()})
        Req.Test.json(conn, %{ok: true, result: []})
      end
    end)

    assert :ok = Channels.connect(id)
    assert_receive {:polling, first}
    [{supervisor, _}] = Registry.lookup(WebApp.Channels.AdapterRegistry, connection.id)
    monitor = Process.monitor(supervisor)
    assert :ok = Channels.disconnect(id)
    assert_receive {:DOWN, ^monitor, :process, ^supervisor, _}
    assert Registry.lookup(WebApp.Channels.AdapterRegistry, connection.id) == []
    assert :ok = Channels.connect(id)
    assert_receive {:polling, second}
    refute first == second
  end

  test "malformed browser IDs cannot crash the shared coordinator" do
    worker = Process.whereis(Worker)
    assert is_nil(Channels.status("not-an-id"))
    assert is_nil(Channels.delivery_status("not-an-id"))
    assert {:error, :not_found} = Channels.connect("not-an-id")
    assert {:error, :not_found} = Channels.disconnect("not-an-id")
    assert {:error, :not_found} = Channels.reset_binding("not-an-id", 1)
    assert {:error, :not_found} = Channels.configure_connection(%{"id" => "not-an-id"})
    assert Process.whereis(Worker) == worker
  end

  test "real connection structs cannot bypass fingerprint checks and replacement tokens never reach adapters" do
    c = configure("credentials.first", "A")

    {:ok, c} =
      Worker.run(fn ->
        Channels.update(c, %{state: "connected", bot_id: "123"})
      end)

    assert {:error, :credential_changed} = Credentials.fetch(c)
    Worker.run(fn -> :ok end)

    {:ok, c} =
      Worker.run(fn ->
        Channels.update(Channels.status(c.id), %{
          state: "connected",
          credential_fingerprint: Credentials.fingerprint("A")
        })
      end)

    assert {:ok, "A"} = Credentials.fetch(c)
    previous = Application.get_env(:web_app, :channels_runtime)
    Application.put_env(:web_app, :channels_runtime, WebApp.ChannelsRuntime)

    on_exit(fn ->
      if previous,
        do: Application.put_env(:web_app, :channels_runtime, previous),
        else: Application.delete_env(:web_app, :channels_runtime)
    end)

    binding =
      Repo.insert!(%Binding{
        connection_id: c.id,
        channel_key: "9",
        scope_key: "7",
        session_id: "credentialSession"
      })

    context = %{session_id: binding.session_id, agent_id: nil, generation: "runtime-generation"}
    assert {:ok, _status} = Channels.perform_action(context, %{"action" => "status"})
    :ok = WebApp.Settings.put_secret(%{key: c.secret_ref, value: "B"})
    assert {:error, _reason} = Channels.perform_action(context, %{"action" => "status"})

    assert {:error, _reason} =
             Channels.perform_action(context, %{"action" => "send", "text" => "blocked"})

    assert {:error, _reason} =
             Channels.enqueue_delivery(%{key: "blocked", purpose: "test"}, binding.id, "blocked")

    assert {:error, {:rejected, :secret_unavailable}} = Client.request(c, "sendMessage", %{})

    assert {:error, {:rejected, :credential_unavailable}} =
             WebApp.Channels.Discord.Client.send(c, %{channel_key: "9"}, "send", %{
               text: "blocked"
             })

    assert {:error, :credential_unavailable} = WebApp.Channels.Discord.Gateway.start_link(c)

    assert {:error, :credential_changed} =
             WebApp.Channels.Media.download_telegram(c, "photos/file.jpg")

    assert {:error, :credential_unavailable} = Credentials.fetch(%{secret_ref: c.secret_ref})
    Worker.run(fn -> :ok end)
    assert Channels.status(c.id).state == "disconnected"
  end

  test "Discord identity is verified as a bot and pins its provider ID" do
    c = configure("credentials.first", "A")
    c = %{c | provider: "discord"}
    Application.put_env(:web_app, :discord_req_options, plug: {Req.Test, __MODULE__})
    on_exit(fn -> Application.delete_env(:web_app, :discord_req_options) end)

    Req.Test.stub(__MODULE__, fn conn ->
      assert conn.request_path == "/api/v10/users/@me"
      assert Plug.Conn.get_req_header(conn, "authorization") == ["Bot A"]
      Req.Test.json(conn, %{id: "456", bot: true})
    end)

    assert {:ok, %{bot_id: "456", fingerprint: fingerprint}} = Credentials.verify(c)
    assert fingerprint == Credentials.fingerprint("A")
    Req.Test.stub(__MODULE__, fn conn -> Req.Test.json(conn, %{id: "456", bot: false}) end)
    assert {:error, :identity_verification_failed} = Credentials.verify(c)
  end

  test "a secret changed during identity verification cannot activate the old verification" do
    c = configure("credentials.first", "A")
    assert {:ok, verified} = Credentials.verify(c)
    :ok = WebApp.Settings.put_secret(%{key: c.secret_ref, value: "B"})

    assert {:error, :configuration_or_credential_changed} =
             Worker.run(fn -> Channels.activate(c.id, verified) end)

    assert Channels.status(c.id).state == "disconnected"
    assert Channels.status(c.id).credential_fingerprint == nil
  end

  test "alias secret refs cannot activate a second ingress owner for the verified bot" do
    first = configure("credentials.first", "A")
    second = configure("credentials.alias", "A")
    assert :ok = Channels.connect(first.id)
    assert {:error, :bot_identity_already_connected} = Channels.connect(second.id)
    assert %{bot_id: "123", state: "connected"} = connected = Channels.status(first.id)
    assert connected.credential_fingerprint == Credentials.fingerprint("A")
    assert Channels.status(second.id).state == "disconnected"
  end

  test "replacement token is never used by old authority and ingress retires its epoch" do
    c = configure("credentials.first", "A")
    assert :ok = Channels.connect(c.id)
    c = Channels.status(c.id)
    assert {:ok, e} = Channels.receive_event(c.id, c.epoch, event("before"))
    Worker.run(fn -> Channels.update(e, %{state: "rejected"}) end)
    :ok = WebApp.Settings.put_secret(%{key: c.secret_ref, value: "B"})

    # The stub permits only identity checks and polling, never mutations.
    assert {:error, {:rejected, :secret_unavailable}} = Client.request(c, "sendMessage", %{})
    assert {:error, :forbidden_or_stale} = Channels.receive_event(c.id, c.epoch, event("after"))
    Worker.run(fn -> :ok end)
    assert %{state: "disconnected", epoch: epoch} = Channels.status(c.id)
    assert epoch > c.epoch
    assert Repo.get!(Binding, e.binding_id).state == "retired"
  end

  test "same-bot rotation requires reconnect and revokes the previous binding and epoch" do
    original = configure("credentials.first", "A")
    assert :ok = Channels.connect(original.id)
    old = Channels.status(original.id)
    assert {:ok, e} = Channels.receive_event(old.id, old.epoch, event("old"))
    Worker.run(fn -> Channels.update(e, %{state: "rejected"}) end)
    assert :ok = Channels.disconnect(old.id)
    :ok = WebApp.Settings.put_secret(%{key: old.secret_ref, value: "B"})
    assert :ok = Channels.connect(old.id)
    current = Channels.status(old.id)
    assert current.bot_id == old.bot_id
    assert current.credential_fingerprint == Credentials.fingerprint("B")
    assert current.epoch > old.epoch
    assert Repo.get!(Binding, e.binding_id).state == "retired"
    assert {:error, :credential_changed} = Credentials.fetch(old)
    send(Worker, {:credential_changed, old.id})
    Worker.run(fn -> :ok end)
    assert Channels.status(old.id).state == "connected"

    Req.Test.stub(__MODULE__, fn conn ->
      case conn.request_path do
        "/botB/sendMessage" -> Req.Test.json(conn, %{ok: true, result: %{message_id: 1}})
        "/botB/getUpdates" -> Req.Test.json(conn, %{ok: true, result: []})
      end
    end)

    assert {:ok, %{"message_id" => 1}} = Client.request(current, "sendMessage", %{})
  end

  test "a different verified bot requires a new connection" do
    c = configure("credentials.first", "A")
    assert :ok = Channels.connect(c.id)
    assert :ok = Channels.disconnect(c.id)
    :ok = WebApp.Settings.put_secret(%{key: c.secret_ref, value: "B"})

    Req.Test.stub(__MODULE__, fn conn ->
      Req.Test.json(conn, %{ok: true, result: %{id: 456, is_bot: true}})
    end)

    assert {:error, :bot_identity_changed_requires_new_connection} = Channels.connect(c.id)
    assert Channels.status(c.id).bot_id == "123"
  end

  test "deleted secrets fail closed even without a REST mutation" do
    c = configure("credentials.first", "A")
    assert :ok = Channels.connect(c.id)
    c = Channels.status(c.id)
    :ok = WebApp.Settings.delete_secret(c.secret_ref)
    assert {:error, :forbidden_or_stale} = Channels.receive_event(c.id, c.epoch, event("deleted"))
    Worker.run(fn -> :ok end)
    assert Channels.status(c.id).state == "disconnected"
  end

  test "identity HTTP does not hold the coordinator or block unrelated ingress" do
    first = configure("credentials.first", "A")
    assert :ok = Channels.connect(first.id)
    first = Channels.status(first.id)
    second = configure("credentials.alias", "B")
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      if String.ends_with?(conn.request_path, "/getUpdates") do
        Req.Test.json(conn, %{ok: true, result: []})
      else
        send(owner, {:identity_waiting, self()})

        receive do
          :release_identity -> Req.Test.json(conn, %{ok: true, result: %{id: 456, is_bot: true}})
        end
      end
    end)

    task = Task.async(fn -> Channels.connect(second.id) end)
    assert_receive {:identity_waiting, identity_pid}
    assert {:ok, e} = Channels.receive_event(first.id, first.epoch, event("independent"))
    Worker.run(fn -> Channels.update(e, %{state: "rejected"}) end)
    send(identity_pid, :release_identity)
    assert :ok = Task.await(task)
    [{adapter, _}] = Registry.lookup(WebApp.Channels.AdapterRegistry, second.id)
    [{_, poller, _, _}] = Supervisor.which_children(adapter)
    _ = :sys.get_state(poller)
  end
end
