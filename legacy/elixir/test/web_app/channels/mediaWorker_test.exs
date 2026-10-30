defmodule WebApp.Channels.MediaWorkerTest do
  use ExUnit.Case, async: false
  import Ecto.Query
  alias WebApp.{Channels, Settings}
  alias WebApp.Channels.{Binding, Connection, Event, MediaWorker, Worker}
  alias WebApp.Data.Repo

  test "blocked media download does not block ingress or disconnect and cannot dispatch after revocation" do
    ref = "mediaWorker#{System.unique_integer([:positive])}"
    root = Path.join(System.tmp_dir!(), ref)
    previous = Application.fetch_env!(:web_app, :channel_media_root)
    Application.put_env(:web_app, :channel_media_root, root)
    Application.put_env(:web_app, :media_req_options, plug: {Req.Test, __MODULE__})
    Req.Test.set_req_test_to_shared()
    Settings.put_secret(%{key: ref, value: "fake-no-provider-sockets"})
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      send(owner, {:download_blocked, self()})

      receive do
        :release_download ->
          Plug.Conn.send_resp(conn, 200, <<137, 80, 78, 71, 13, 10, 26, 10, 0>>)
      after
        5_000 -> Plug.Conn.send_resp(conn, 503, "test barrier timed out")
      end
    end)

    {:ok, connection} =
      Channels.configure_connection(%{
        "provider" => "discord",
        "label" => ref,
        "secret_ref" => ref,
        "mode" => "gateway",
        "allowed_sender_ids" => ["7"],
        "allowed_destination_ids" => ["9"]
      })

    {:ok, connection} =
      Worker.run(fn ->
        Channels.update(connection, %{
          enabled: true,
          state: "connected",
          bot_id: "fixture#{connection.id}",
          credential_fingerprint:
            WebApp.Channels.Credentials.fingerprint("fake-no-provider-sockets")
        })
      end)

    on_exit(fn ->
      Channels.disconnect(connection.id)

      for pid <- Task.Supervisor.children(WebApp.Channels.MediaSupervisor),
          do: Task.Supervisor.terminate_child(WebApp.Channels.MediaSupervisor, pid)

      MediaWorker.flush()

      Worker.run(fn ->
        Repo.delete_all(from(e in Event, where: e.connection_id == ^connection.id))
        Repo.delete_all(from(b in Binding, where: b.connection_id == ^connection.id))
        Repo.delete_all(from(c in Connection, where: c.id == ^connection.id))
      end)

      Application.put_env(:web_app, :channel_media_root, previous)
      Application.delete_env(:web_app, :media_req_options)
      Settings.delete_secret(ref)
      File.rm_rf!(root)
    end)

    event = %{
      event_key: "media-blocked",
      kind: "message",
      actor_key: "7",
      channel_key: "9",
      guild_key: "",
      thread_key: "",
      external_message_key: "100",
      text: "",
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

    {:ok, admitted} = Channels.receive_event(connection.id, connection.epoch, event)
    Worker.scan()
    assert_receive {:download_blocked, downloader}
    assert Repo.get!(Event, admitted.id).state == "preparing"

    assert {:ok, _other} =
             Channels.receive_event(connection.id, connection.epoch, %{
               event
               | event_key: "still-responsive",
                 kind: "reaction",
                 metadata: %{}
             })

    assert :ok = Channels.disconnect(connection.id)
    assert Channels.status(connection.id).state == "disconnected"

    send(downloader, :release_download)
    MediaWorker.flush()
    assert Repo.get!(Event, admitted.id).state == "cancelled"
    assert is_nil(WebApp.Sessions.turn_by_source("channel:#{admitted.id}"))
  end
end
