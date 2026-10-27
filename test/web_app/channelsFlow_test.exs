defmodule WebApp.ChannelsFlowTest do
  use ExUnit.Case, async: false

  import Ecto.Query
  alias WebApp.{Agents, Channels, Sessions, Settings}
  alias WebApp.Channels.{Attempt, Binding, Connection, Delivery, Event, Part, Worker}
  alias WebApp.Data.Repo

  setup do
    :sys.replace_state(WebApp.Sessions.Registry, &%{&1 | creation_times: []})
    root = Path.join(System.tmp_dir!(), "channelFlow#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    executable = Path.join(root, "pi")
    File.cp!(Path.expand("../fixtures/bot_messages_pi.py", __DIR__), executable)
    File.chmod!(executable, 0o755)

    previous = %{
      path: System.fetch_env!("PATH"),
      storage: Application.fetch_env!(:web_app, :automation_storage_path),
      sessions: Application.fetch_env!(:web_app, :session_dir),
      media: Application.fetch_env!(:web_app, :channel_media_root)
    }

    System.put_env("PATH", "#{root}:#{previous.path}")
    Application.put_env(:web_app, :automation_storage_path, root)
    Application.put_env(:web_app, :session_dir, root)
    Application.put_env(:web_app, :telegram_req_options, plug: {Req.Test, __MODULE__})
    Application.put_env(:web_app, :media_req_options, plug: {Req.Test, __MODULE__})
    Application.put_env(:web_app, :channel_media_root, Path.join(root, "media"))

    on_exit(fn ->
      System.put_env("PATH", previous.path)
      Application.put_env(:web_app, :automation_storage_path, previous.storage)
      Application.put_env(:web_app, :session_dir, previous.sessions)
      Application.put_env(:web_app, :channel_media_root, previous.media)
      Application.delete_env(:web_app, :telegram_req_options)
      Application.delete_env(:web_app, :media_req_options)
      File.rm_rf!(root)
    end)

    Req.Test.set_req_test_to_shared()
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      cond do
        String.ends_with?(conn.request_path, "/getFile") ->
          Req.Test.json(conn, %{
            ok: true,
            result: %{file_id: "opaquePhoto", file_path: "photos/photo.png", file_size: 10}
          })

        String.ends_with?(conn.request_path, "/photos/photo.png") ->
          Plug.Conn.send_resp(conn, 200, <<137, 80, 78, 71, 13, 10, 26, 10, 0, 0>>)

        String.ends_with?(conn.request_path, "/setMessageReaction") ->
          {:ok, body, conn} = Plug.Conn.read_body(conn)
          send(owner, {:provider_reaction, Jason.decode!(body)})
          Req.Test.json(conn, %{ok: true, result: true})

        true ->
          {:ok, body, conn} = Plug.Conn.read_body(conn)
          send(owner, {:provider_send, Jason.decode!(body)})
          Req.Test.json(conn, %{ok: true, result: %{message_id: 42}})
      end
    end)

    secret = "channel.flow.n#{System.unique_integer([:positive])}"
    :ok = Settings.put_secret(%{key: secret, value: "fake-never-connected"})
    {:ok, agent} = Agents.create(%{name: "Channel flow #{System.unique_integer([:positive])}"})

    {:ok, connection} =
      Channels.configure_connection(%{
        "provider" => "telegram",
        "label" => "Integration fixture",
        "secret_ref" => secret,
        "mode" => "polling",
        "agent_id" => agent.id,
        "allowed_sender_ids" => ["7"],
        "allowed_destination_ids" => ["-9"]
      })

    {:ok, connection} =
      Worker.run(fn ->
        Channels.update(connection, %{
          enabled: true,
          state: "connected",
          bot_id: "fixture#{connection.id}",
          credential_fingerprint: WebApp.Channels.Credentials.fingerprint("fake-never-connected")
        })
      end)

    on_exit(fn ->
      WebApp.Channels.MediaWorker.flush()
      Channels.disconnect(connection.id)
      sessions = Sessions.list_for_agent(agent.id)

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

      for session <- sessions, do: Sessions.delete(session["id"])
      Repo.delete!(agent)
      Settings.delete_secret(secret)
    end)

    %{connection: connection, root: root}
  end

  test "a duplicate external event executes one real RPC turn and delivers its durable result", %{
    connection: connection
  } do
    event = %{
      event_key: "telegram:100",
      kind: "message",
      actor_key: "7",
      channel_key: "-9",
      guild_key: "",
      thread_key: "",
      external_message_key: "100",
      text: "Answer this integration check",
      metadata: %{}
    }

    assert {:ok, admitted} = Channels.receive_event(connection.id, connection.epoch, event)
    assert {:ok, duplicate} = Channels.receive_event(connection.id, connection.epoch, event)
    assert admitted.id == duplicate.id
    Worker.scan()
    binding = Repo.get!(Binding, admitted.binding_id)
    Sessions.subscribe_agent(binding.session_id)
    turn = Sessions.turn_by_source("channel:#{admitted.id}")
    completed = await_completion(binding.session_id, turn["id"])
    assert completed["result"]["content"] == [%{"type" => "text", "text" => "specialist answer"}]
    assert is_binary(completed["started_at"])

    Worker.scan()
    Worker.scan()
    Worker.scan()
    assert_receive {:provider_send, %{"chat_id" => "-9", "text" => "specialist answer"}}

    assert_receive {:provider_reaction,
                    %{
                      "chat_id" => "-9",
                      "message_id" => "100",
                      "reaction" => [%{"type" => "emoji", "emoji" => "👀"}]
                    }}

    assert_receive {:provider_reaction,
                    %{
                      "chat_id" => "-9",
                      "message_id" => "100",
                      "reaction" => [%{"type" => "emoji", "emoji" => "👍"}]
                    }}

    refute_receive {:provider_send, _}
    refute_receive {:provider_reaction, _}

    [delivery] =
      Enum.filter(
        Channels.list_deliveries(),
        &(&1.connection_id == connection.id and &1.purpose == "reply")
      )

    assert delivery.state == "sent"
    assert delivery.source_key == "turn:#{turn["id"]}"
    assert Repo.get!(Event, admitted.id).state == "completed"

    assert [%{message_key: "42"}] =
             Repo.all(from(p in Part, where: p.delivery_id == ^delivery.id))
  end

  test "Telegram photo preparation reaches the real RPC image field and clears its transport copy",
       %{
         connection: connection,
         root: root
       } do
    {:ok, event} =
      Channels.normalize_event("telegram", %{
        "update_id" => 200,
        "message" => %{
          "message_id" => 200,
          "chat" => %{"id" => -9},
          "from" => %{"id" => 7},
          "caption" => "Describe this image",
          "photo" => [%{"file_id" => "opaquePhoto", "width" => 2, "height" => 2}]
        }
      })

    {:ok, admitted} = Channels.receive_event(connection.id, connection.epoch, event)
    Worker.scan()
    WebApp.Channels.MediaWorker.flush()
    Worker.scan()
    binding = Repo.get!(Binding, admitted.binding_id)
    Sessions.subscribe_agent(binding.session_id)
    turn = Sessions.turn_by_source("channel:#{admitted.id}")
    assert await_completion(binding.session_id, turn["id"])["status"] == "completed"
    Worker.scan()
    Worker.scan()
    assert_receive {:provider_send, %{"text" => "specialist answer"}}

    commands =
      root
      |> Path.join("commands")
      |> File.read!()
      |> String.split("\n", trim: true)
      |> Enum.map(&Jason.decode!/1)

    prompt = Enum.find(commands, &(&1["type"] == "prompt"))
    assert prompt["message"] == "Describe this image"
    assert [%{"mimeType" => "image/png", "data" => encoded}] = prompt["images"]
    assert Base.decode64!(encoded) == <<137, 80, 78, 71, 13, 10, 26, 10, 0, 0>>
    assert is_nil(Repo.get!(Event, admitted.id).prepared_input)
  end

  defp await_completion(session, turn_id) do
    case Sessions.turn_status(turn_id) do
      %{"status" => "completed"} = turn ->
        turn

      %{"status" => status} when status in ["failed", "cancelled", "uncertain"] ->
        flunk("Channel turn unexpectedly #{status}")

      _ ->
        receive do
          {:agent_update, ^session, _sequence, _update} -> await_completion(session, turn_id)
        after
          5_000 -> flunk("Channel RPC turn did not complete")
        end
    end
  end
end
