defmodule WebApp.Channels.AdmissionWorkerTest do
  use ExUnit.Case, async: false
  import Ecto.Query
  alias WebApp.{AdmissionRuntime, Channels, Sessions, Settings}

  alias WebApp.Channels.{
    AdmissionWorker,
    Attempt,
    Binding,
    Connection,
    Delivery,
    Event,
    MediaWorker,
    Part,
    Worker
  }

  alias WebApp.Data.Repo

  setup do
    start_supervised!(AdmissionRuntime)
    previous = Application.get_env(:web_app, :channels_runtime)
    Application.put_env(:web_app, :channels_runtime, AdmissionRuntime)
    root = Path.join(System.tmp_dir!(), "admission#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    media = Application.fetch_env!(:web_app, :channel_media_root)
    Application.put_env(:web_app, :channel_media_root, Path.join(root, "media"))
    Application.put_env(:web_app, :media_req_options, plug: {Req.Test, __MODULE__})
    Req.Test.set_req_test_to_shared()
    discord = Application.get_env(:web_app, :discord_req_options)
    Application.put_env(:web_app, :discord_req_options, plug: {Req.Test, AdmissionRuntime})
    Req.Test.stub(AdmissionRuntime, fn conn -> Req.Test.json(conn, %{id: "42"}) end)
    ref = "admission#{System.unique_integer([:positive])}"
    Settings.put_secret(%{key: ref, value: "not-a-live-token"})

    {:ok, connection} =
      Channels.configure_connection(%{
        "provider" => "discord",
        "label" => ref,
        "secret_ref" => ref,
        "mode" => "gateway",
        "allowed_sender_ids" => ["7", "8"],
        "allowed_destination_ids" => ["9"]
      })

    {:ok, connection} =
      Worker.run(fn ->
        Channels.update(connection, %{
          enabled: true,
          state: "connected",
          bot_id: ref,
          credential_fingerprint: WebApp.Channels.Credentials.fingerprint("not-a-live-token")
        })
      end)

    on_exit(fn ->
      Channels.disconnect(connection.id)
      AdmissionWorker.flush()
      MediaWorker.flush()

      Worker.run(fn ->
        deliveries = from(d in Delivery, where: d.connection_id == ^connection.id, select: d.id)
        parts = from(p in Part, where: p.delivery_id in subquery(deliveries), select: p.id)
        Repo.delete_all(from(a in Attempt, where: a.part_id in subquery(parts)))
        Repo.delete_all(from(p in Part, where: p.delivery_id in subquery(deliveries)))
        Repo.delete_all(from(d in Delivery, where: d.connection_id == ^connection.id))
        Repo.delete_all(from(e in Event, where: e.connection_id == ^connection.id))
        Repo.delete_all(from(b in Binding, where: b.connection_id == ^connection.id))
        Repo.delete_all(from(c in Connection, where: c.id == ^connection.id))
      end)

      Settings.delete_secret(ref)
      Application.put_env(:web_app, :channel_media_root, media)
      Application.delete_env(:web_app, :media_req_options)

      if discord,
        do: Application.put_env(:web_app, :discord_req_options, discord),
        else: Application.delete_env(:web_app, :discord_req_options)

      if previous,
        do: Application.put_env(:web_app, :channels_runtime, previous),
        else: Application.delete_env(:web_app, :channels_runtime)

      File.rm_rf!(root)
    end)

    %{connection: connection, root: root}
  end

  test "a held image fences later text only until admission, not until execution", %{
    connection: c
  } do
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      send(owner, {:download, self()})

      receive do
        :release -> Plug.Conn.send_resp(conn, 200, <<137, 80, 78, 71, 13, 10, 26, 10, 0>>)
      end
    end)

    image = %{
      event("image")
      | text: "",
        external_message_key: "100",
        metadata: %{
          attachments: [
            %{
              provider: "discord",
              id: "50",
              channel_id: "9",
              message_id: "100",
              url: "https://cdn.discordapp.com/attachments/9/50/file"
            }
          ]
        }
    }

    {:ok, a} = Channels.receive_event(c.id, c.epoch, image)
    Worker.scan_async()
    assert_receive {:download, downloader}
    {:ok, b} = Channels.receive_event(c.id, c.epoch, event("text"))
    {:ok, other} = Channels.receive_event(c.id, c.epoch, %{event("other") | actor_key: "8"})
    Worker.scan()
    assert Repo.get!(Event, a.id).state == "preparing"
    assert Repo.get!(Event, b.id).state == "pending"
    assert AdmissionRuntime.turn_by_source(key(b)) == nil
    assert AdmissionRuntime.turn_by_source(key(other))["status"] == "queued"

    Worker.run(fn ->
      Channels.update(c, %{allowed_sender_ids: [], allowed_destination_ids: []})
    end)

    send(downloader, :release)
    MediaWorker.flush()
    Worker.scan()
    assert AdmissionRuntime.state().order == [key(other), key(a), key(b)]
    assert AdmissionRuntime.turn_by_source(key(a))["status"] == "queued"
    assert AdmissionRuntime.turn_by_source(key(b))["status"] == "queued"
    assert length(AdmissionRuntime.state().created) == 2
  end

  test "pending messages and commands use ingress allowlist decisions", %{connection: c} do
    {:ok, message} = Channels.receive_event(c.id, c.epoch, event("accepted"))

    {:ok, command} =
      Channels.receive_event(c.id, c.epoch, %{event("help") | actor_key: "8", text: "/help "})

    Worker.run(fn ->
      Channels.update(c, %{allowed_sender_ids: [], allowed_destination_ids: []})
    end)

    assert {:error, :forbidden_or_stale} =
             Channels.receive_event(c.id, c.epoch, event("denied"))

    Worker.scan()
    assert AdmissionRuntime.turn_by_source(key(message))["status"] == "queued"
    assert Repo.get!(Event, command.id).state == "completed"
  end

  test "stop bypasses a held download and fences its older ordinary admission", %{connection: c} do
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      send(owner, {:download, self()})

      receive do
        :release -> Plug.Conn.send_resp(conn, 200, <<137, 80, 78, 71, 13, 10, 26, 10, 0>>)
      end
    end)

    image = %{
      event("image")
      | text: "",
        external_message_key: "100",
        metadata: %{
          attachments: [
            %{
              provider: "discord",
              id: "50",
              channel_id: "9",
              message_id: "100",
              url: "https://cdn.discordapp.com/attachments/9/50/file"
            }
          ]
        }
    }

    {:ok, a} = Channels.receive_event(c.id, c.epoch, image)
    Worker.scan_async()
    assert_receive {:download, downloader}
    {:ok, stop} = Channels.receive_event(c.id, c.epoch, %{event("stop") | text: "/stop"})
    {:ok, later} = Channels.receive_event(c.id, c.epoch, event("later"))
    Worker.scan()
    assert Repo.get!(Event, stop.id).state == "completed"
    assert Repo.get!(Event, a.id).state == "cancelled"
    assert AdmissionRuntime.state().order == [key(later)]
    send(downloader, :release)
    MediaWorker.flush()
    assert Repo.get!(Event, a.id).state == "cancelled"
    assert is_nil(AdmissionRuntime.turn_by_source(key(a)))
  end

  test "recovery links a reserved source without a second enqueue and never replays ambiguity", %{
    connection: c
  } do
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event("reserved"))

    {:ok, ambiguous} =
      Channels.receive_event(c.id, c.epoch, %{event("ambiguous") | actor_key: "8"})

    Worker.run(fn ->
      Channels.update(Repo.get!(Binding, e.binding_id), %{session_id: "existing"})
      Channels.update(e, %{state: "admitting", admission_session_id: "existing"})
      Channels.update(ambiguous, %{state: "admitting", admission_session_id: "orphan"})
    end)

    {:ok, turn} =
      AdmissionRuntime.enqueue_turn("existing", %{"message" => "Hello"}, %{
        key: key(e),
        kind: "channel"
      })

    :ok = Supervisor.terminate_child(WebApp.Supervisor, AdmissionWorker)
    {:ok, _pid} = Supervisor.restart_child(WebApp.Supervisor, AdmissionWorker)
    Worker.scan()
    assert Repo.get!(Event, e.id).turn_id == turn["id"]
    assert Repo.get!(Event, e.id).state == "running"
    assert Repo.get!(Event, ambiguous.id).state == "uncertain"
    assert AdmissionRuntime.state().order == [key(e)]
    assert "orphan" in AdmissionRuntime.state().deleted
  end

  test "real Pi startup leaves ingress and Registry responsive and reset deletes its unattached session",
       %{connection: c, root: root} do
    Application.delete_env(:web_app, :channels_runtime)
    :sys.replace_state(WebApp.Sessions.Registry, &%{&1 | creation_times: []})
    {:ok, listener} = :gen_tcp.listen(0, [:binary, active: false, reuseaddr: true])
    {:ok, {_address, port}} = :inet.sockname(listener)
    executable = Path.join(root, "pi")
    fixture = File.read!(Path.expand("../../fixtures/bot_messages_pi.py", __DIR__))
    fixture = String.replace(fixture, "import sys", "import sys\nimport socket")

    fixture =
      String.replace(
        fixture,
        "    kind = command['type']",
        "    kind = command['type']\n    if kind == 'get_state':\n        barrier = socket.create_connection(('127.0.0.1', #{port}))\n        barrier.recv(1)\n        barrier.close()"
      )

    File.write!(executable, fixture)
    File.chmod!(executable, 0o755)
    path = System.fetch_env!("PATH")
    storage = Application.fetch_env!(:web_app, :automation_storage_path)
    System.put_env("PATH", "#{root}:#{path}")
    Application.put_env(:web_app, :automation_storage_path, root)

    on_exit(fn ->
      :gen_tcp.close(listener)
      System.put_env("PATH", path)
      Application.put_env(:web_app, :automation_storage_path, storage)
    end)

    {:ok, e} = Channels.receive_event(c.id, c.epoch, event("startup"))
    Worker.scan_async()
    {:ok, socket} = :gen_tcp.accept(listener, 5_000)
    assert Repo.get!(Event, e.id).state == "admitting"
    assert is_list(:sys.get_state(WebApp.Sessions.Registry).creation_times)
    {:ok, other} = Channels.receive_event(c.id, c.epoch, %{event("responsive") | actor_key: "8"})
    assert other.binding_id != e.binding_id
    binding = Repo.get!(Binding, e.binding_id)
    assert is_nil(binding.session_id)
    assert {:ok, _new} = Channels.reset_binding(binding.id, binding.epoch)
    assert :ok = Channels.disconnect(c.id)
    session_id = Repo.get!(Event, e.id).admission_session_id
    assert Sessions.get(session_id)
    :ok = :gen_tcp.send(socket, "x")
    :gen_tcp.close(socket)
    AdmissionWorker.flush()
    assert Repo.get!(Event, e.id).state == "cancelled"
    assert is_nil(Repo.get!(Binding, e.binding_id).session_id)
    assert is_nil(Sessions.get(session_id))
    assert is_nil(Sessions.turn_by_source(key(e)))
  end

  test "delayed credential notifications cannot revoke a currently matching connection", %{
    connection: c
  } do
    send(Worker, {:credential_changed, c.id})
    Worker.run(fn -> :ok end)
    assert Channels.status(c.id).state == "connected"

    Settings.put_secret(%{key: c.secret_ref, value: "rotated-token"})
    send(Worker, {:credential_changed, c.id})
    Worker.run(fn -> :ok end)
    assert Channels.status(c.id).state == "disconnected"
    assert Channels.status(c.id).epoch == c.epoch + 1
  end

  defp key(event), do: "channel:#{event.id}"

  defp event(id),
    do: %{
      event_key: id,
      kind: "message",
      actor_key: "7",
      channel_key: "9",
      guild_key: "",
      thread_key: "",
      external_message_key: id,
      text: "Hello",
      metadata: %{}
    }
end
