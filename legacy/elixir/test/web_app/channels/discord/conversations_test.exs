defmodule WebApp.Channels.Discord.ConversationsTest do
  use ExUnit.Case, async: false
  import Ecto.Query
  alias WebApp.Channels
  alias WebApp.Channels.{Attempt, Binding, Connection, Delivery, Event, Worker}
  alias WebApp.Channels.Discord.{Events, Threads}
  alias WebApp.Data.Repo

  setup do
    start_supervised!(WebApp.ChannelsRuntime)
    remote = start_supervised!({Agent, fn -> %{} end})
    Application.put_env(:web_app, :channels_runtime, WebApp.ChannelsRuntime)
    Application.put_env(:web_app, :discord_thread_req_options, plug: {Req.Test, __MODULE__})
    Application.put_env(:web_app, :discord_req_options, plug: {Req.Test, __MODULE__})
    Req.Test.set_req_test_to_shared()
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      send(owner, {:http, conn.method, conn.request_path})
      parts = String.split(conn.request_path, "/", trim: true)

      case {conn.method, parts} do
        {"GET", ["api", "v10", "channels", id]} ->
          channel = Agent.get(remote, &Map.get(&1, id))
          if channel, do: Req.Test.json(conn, channel), else: Plug.Conn.send_resp(conn, 404, "{}")

        {"POST", ["api", "v10", "channels", parent, "messages", id, "threads"]} ->
          body = thread(id, parent)
          Agent.update(remote, &Map.put(&1, id, body))
          Req.Test.json(conn, body)

        {"POST", ["api", "v10", "channels", channel, "messages"]} ->
          {:ok, body, conn} = Plug.Conn.read_body(conn)
          send(owner, {:reply, channel, Jason.decode!(body)})
          Req.Test.json(conn, %{id: "900"})

        _ ->
          Plug.Conn.send_resp(conn, 204, "")
      end
    end)

    Agent.update(remote, &Map.put(&1, "20", %{"id" => "20", "guild_id" => "10", "type" => 0}))
    secret = "discord.conversations#{System.unique_integer([:positive])}"
    :ok = WebApp.Settings.put_secret(%{key: secret, value: "discord-test-token"})

    {:ok, c} =
      Channels.configure_connection(%{
        "provider" => "discord",
        "label" => "Threads",
        "mode" => "gateway",
        "secret_ref" => secret,
        "allowed_sender_ids" => ["7", "8", "99"]
      })

    {:ok, c} =
      Worker.run(fn ->
        Channels.update(c, %{
          enabled: true,
          state: "connected",
          bot_id: "99",
          credential_fingerprint: WebApp.Channels.Credentials.fingerprint("discord-test-token")
        })
      end)

    on_exit(fn ->
      Channels.disconnect(c.id)
      Worker.flush()
      Application.delete_env(:web_app, :channels_runtime)
      Application.delete_env(:web_app, :discord_thread_req_options)
      Application.delete_env(:web_app, :discord_req_options)

      Worker.run(fn ->
        for schema <- [Delivery, Event, Binding],
            do: Repo.delete_all(from(r in schema, where: r.connection_id == ^c.id))

        Repo.delete_all(from(r in Connection, where: r.id == ^c.id))
      end)

      WebApp.Settings.delete_secret(secret)
    end)

    %{connection: c, remote: remote}
  end

  test "a mention creates a durable thread before the first turn and sends replies there", %{
    connection: c
  } do
    input = event("30")
    assert {:ok, e} = Channels.receive_event(c.id, c.epoch, input)
    assert {:ok, duplicate} = Channels.receive_event(c.id, c.epoch, input)
    assert duplicate.id == e.id
    Worker.run(fn -> Channels.update(e, %{event_key: "discord:MESSAGE_CREATE:legacy-hash"}) end)
    assert {:ok, legacy_duplicate} = Channels.receive_event(c.id, c.epoch, input)
    assert legacy_duplicate.id == e.id
    assert Repo.get!(Binding, e.binding_id).thread_key == "30"
    assert is_nil(WebApp.ChannelsRuntime.turn_by_source("channel:#{e.id}"))

    assert [%{purpose: "conversation", operation: "create_thread", destination: destination}] =
             deliveries(c)

    assert destination["thread_key"] == ""
    Worker.scan()
    Worker.scan()
    Worker.scan()
    assert_receive {:http, "POST", "/api/v10/channels/20/messages/30/threads"}
    refute_receive {:http, "POST", "/api/v10/channels/20/messages/30/threads"}
    assert_receive {:reply, "30", %{"content" => "Reply: <@99> hello"}}
    refute_receive {:reply, "20", _}
    binding = Repo.get!(Binding, e.binding_id)
    assert is_binary(binding.session_id)

    assert WebApp.ChannelsRuntime.turn_by_source("channel:#{e.id}")["session_id"] ==
             binding.session_id

    assert {:ok, followup} = Channels.receive_event(c.id, c.epoch, event("31", "30", "8", []))
    assert followup.binding_id == e.binding_id
    Worker.scan()

    assert WebApp.ChannelsRuntime.turn_by_source("channel:#{followup.id}")["session_id"] ==
             binding.session_id

    Worker.scan()
    assert_receive {:reply, "30", _}

    assert {:ok, independent} = Channels.receive_event(c.id, c.epoch, event("32"))
    refute independent.binding_id == e.binding_id
    Worker.scan()
    Worker.scan()
    refute Repo.get!(Binding, independent.binding_id).session_id == binding.session_id
    assert_receive {:http, "POST", "/api/v10/channels/20/messages/32/threads"}
  end

  test "existing threads use their real parent and never create nested threads", %{
    connection: c,
    remote: remote
  } do
    Agent.update(remote, &Map.put(&1, "50", thread("50", "20")))
    assert {:ok, e} = Channels.receive_event(c.id, c.epoch, event("51", "50"))
    b = Repo.get!(Binding, e.binding_id)
    assert {b.channel_key, b.thread_key, b.scope_key} == {"20", "50", "thread"}
    Worker.scan()
    Worker.scan()
    assert_receive {:reply, "50", _}
    refute Enum.any?(deliveries(c), &(&1.operation == "create_thread"))
    assert {:ok, next} = Channels.receive_event(c.id, c.epoch, event("52", "50", "8", []))
    assert next.binding_id == e.binding_id

    assert {:error, :forbidden_or_stale} =
             Channels.receive_event(c.id, c.epoch, event("53", "50", "666", []))
  end

  test "DMs retain per-sender sessions without mentions or thread creation", %{connection: c} do
    first = %{event("30", "20", "7", []) | guild_key: ""}
    second = %{event("31", "20", "8", []) | guild_key: ""}
    assert {:ok, a} = Channels.receive_event(c.id, c.epoch, first)
    assert {:ok, b} = Channels.receive_event(c.id, c.epoch, second)
    refute a.binding_id == b.binding_id
    Worker.scan()
    Worker.scan()
    assert_receive {:reply, "20", _}
    refute Enum.any?(deliveries(c), &(&1.operation == "create_thread"))
    refute_receive {:http, "GET", _}
  end

  test "unauthorized actors, other bots and unmentioned parents cannot start work", %{
    connection: c
  } do
    assert {:error, :forbidden_or_stale} =
             Channels.receive_event(c.id, c.epoch, event("30", "20", "666"))

    assert {:error, :forbidden_or_stale} =
             Channels.receive_event(c.id, c.epoch, event("30", "20", "99"))

    assert {:error, :mention_required} =
             Channels.receive_event(c.id, c.epoch, event("30", "20", "7", []))

    assert {:error, :mention_required} =
             Channels.receive_event(c.id, c.epoch, event("30", "20", "7", ["100"]))

    assert [] == deliveries(c)
    refute Repo.exists?(from(e in Event, where: e.connection_id == ^c.id))
  end

  test "authorized senders can bind threads under any parent without destination allowlists", %{
    connection: c,
    remote: remote
  } do
    assert c.allowed_destination_ids == []
    Agent.update(remote, &Map.put(&1, "60", thread("60", "666")))
    assert {:ok, e} = Channels.receive_event(c.id, c.epoch, event("61", "60"))
    assert Repo.get!(Binding, e.binding_id).channel_key == "666"
    Worker.scan()
    Worker.scan()
    assert_receive {:reply, "60", _}
    refute Enum.any?(deliveries(c), &(&1.operation == "create_thread"))
  end

  test "an established thread rejects a foreign guild or unauthorized sender", %{
    connection: c,
    remote: remote
  } do
    Agent.update(remote, &Map.put(&1, "50", thread("50", "20")))
    assert {:ok, _} = Channels.receive_event(c.id, c.epoch, event("51", "50"))

    assert {:error, :invalid_provider_channel} =
             Channels.receive_event(c.id, c.epoch, %{event("52", "50") | guild_key: "666"})

    assert {:error, :mention_required} =
             Channels.receive_event(c.id, c.epoch, %{
               event("53", "50", "7", [])
               | guild_key: "666"
             })

    assert {:error, :forbidden_or_stale} =
             Channels.receive_event(c.id, c.epoch, event("54", "50", "666", []))

    assert 1 == Repo.aggregate(from(e in Event, where: e.connection_id == ^c.id), :count)
  end

  test "channel discovery fails closed on denied access or a mismatched guild", %{connection: c} do
    Req.Test.stub(__MODULE__, &Plug.Conn.send_resp(&1, 403, "{}"))

    assert {:error, {:rejected, :missing_access_or_permissions}} =
             Channels.receive_event(c.id, c.epoch, event("30"))

    Req.Test.stub(__MODULE__, &Req.Test.json(&1, %{id: "20", guild_id: "666", type: 0}))

    assert {:error, :invalid_provider_channel} =
             Channels.receive_event(c.id, c.epoch, event("30"))

    assert [] == deliveries(c)
  end

  test "reset cancels pending creation and its initial event", %{connection: c} do
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event("30"))
    binding = Repo.get!(Binding, e.binding_id)
    assert {:ok, _} = Channels.reset_binding(binding.id, binding.epoch)
    Worker.scan()
    Worker.scan()
    assert [%{state: "cancelled"}] = deliveries(c)
    assert Repo.get!(Event, e.id).state == "cancelled"
    assert is_nil(WebApp.ChannelsRuntime.turn_by_source("channel:#{e.id}"))
  end

  test "creation permission failures never run a turn or send to the parent", %{connection: c} do
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event("30"))

    Req.Test.stub(__MODULE__, fn conn ->
      if conn.method == "GET",
        do: Plug.Conn.send_resp(conn, 404, "{}"),
        else: Plug.Conn.send_resp(conn, 403, "{}")
    end)

    Worker.scan()
    Worker.scan()
    assert Repo.get!(Event, e.id).state == "failed"
    assert is_nil(Repo.get!(Binding, e.binding_id).session_id)
    assert is_nil(WebApp.ChannelsRuntime.turn_by_source("channel:#{e.id}"))
    assert [%{state: "rejected"}] = deliveries(c)
  end

  test "a wrong thread receipt blocks the initial turn", %{connection: c} do
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event("30"))

    Req.Test.stub(__MODULE__, fn conn ->
      if conn.method == "GET",
        do: Plug.Conn.send_resp(conn, 404, "{}"),
        else: Req.Test.json(conn, thread("30", "666"))
    end)

    Worker.scan()
    Worker.scan()
    assert [%{state: "uncertain", error: ":invalid_thread_receipt"}] = deliveries(c)
    assert is_nil(Repo.get!(Binding, e.binding_id).session_id)
    assert is_nil(WebApp.ChannelsRuntime.turn_by_source("channel:#{e.id}"))
    refute_receive {:reply, _, _}
  end

  test "interrupted creation reconciles the deterministic thread ID without another POST", %{
    connection: c,
    remote: remote
  } do
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event("30"))
    [d] = deliveries(c)
    [p] = d.parts
    now = DateTime.utc_now()

    p = %{
      p
      | state: "sending",
        attempts: 1,
        history: [%Attempt{state: "sending", inserted_at: now, updated_at: now}]
    }

    Worker.run(fn -> Channels.update(d, %{parts: [p]}) end)
    Agent.update(remote, &Map.put(&1, "30", thread("30", "20")))
    Worker.run(&Worker.recover/0)
    Worker.scan()
    Worker.scan()
    Worker.scan()
    assert_receive {:reply, "30", _}
    refute_receive {:http, "POST", "/api/v10/channels/20/messages/30/threads"}

    assert [%{parts: [%{history: [%{state: "uncertain"}, %{state: "sent"}]}]}] =
             Enum.filter(deliveries(c), &(&1.purpose == "conversation"))

    assert Repo.get!(Event, e.id).state == "completed"
  end

  test "internal creation rejects nested threads and invalid input before HTTP", %{connection: c} do
    destination = %{channel_key: "20", guild_key: "10", thread_key: ""}
    payload = %{external_message_key: "30", name: "Conversation"}

    assert {:error, {:rejected, :nested_thread}} =
             Threads.ensure_conversation_thread(c, %{destination | thread_key: "50"}, payload)

    for key <- [:channel_key, :guild_key] do
      assert {:error, {:rejected, :invalid_destination}} =
               Threads.ensure_conversation_thread(
                 c,
                 Map.put(destination, key, "invalid"),
                 payload
               )
    end

    for invalid <- [%{payload | external_message_key: "invalid"}, %{payload | name: ""}] do
      assert {:error, {:rejected, :invalid_action_parameters}} =
               Threads.ensure_conversation_thread(c, destination, invalid)
    end

    refute_receive {:http, _, _}
    assert WebApp.Channels.Native.capabilities(c) == []
  end

  test "a create race reconciles the existing thread after Discord returns 400", %{
    connection: c,
    remote: remote
  } do
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event("30"))
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      if conn.method == "POST" do
        send(owner, :create_raced)
        Agent.update(remote, &Map.put(&1, "30", thread("30", "20")))
        Plug.Conn.send_resp(conn, 400, "{}")
      else
        case Agent.get(remote, &Map.get(&1, "30")) do
          nil -> Plug.Conn.send_resp(conn, 404, "{}")
          body -> Req.Test.json(conn, body)
        end
      end
    end)

    Worker.scan()
    assert_receive :create_raced
    assert [%{parts: [%{state: "sent", message_key: "30"}]}] = deliveries(c)
    assert Repo.get!(Binding, e.binding_id).thread_key == "30"
  end

  test "thread lookup rate limits retain the pending delivery and block the turn", %{
    connection: c
  } do
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event("30"))
    Req.Test.stub(__MODULE__, &Req.Test.json(Plug.Conn.put_status(&1, 429), %{retry_after: 60}))
    Worker.scan()

    assert [
             %{
               state: "pending",
               parts: [%{state: "pending", history: [%{state: "rate_limited"}]}]
             }
           ] =
             deliveries(c)

    assert DateTime.compare(Channels.status(c.id).next_attempt_at, DateTime.utc_now()) == :gt
    assert is_nil(WebApp.ChannelsRuntime.turn_by_source("channel:#{e.id}"))
    refute_receive {:reply, _, _}
  end

  test "creation does not block Worker and attachments retain the source message channel", %{
    connection: c
  } do
    input = event("30")

    input =
      put_in(input, [:metadata, :attachments], [
        %{provider: "discord", channel_id: "20", message_id: "30", id: "70"}
      ])

    {:ok, e} = Channels.receive_event(c.id, c.epoch, input)
    assert [%{"channel_id" => "20", "message_id" => "30"}] = e.payload["metadata"]["attachments"]
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      if conn.method == "POST" do
        send(owner, {:creating, self()})
        receive do: (:release -> Req.Test.json(conn, thread("30", "20")))
      else
        Plug.Conn.send_resp(conn, 404, "{}")
      end
    end)

    Worker.scan_async()
    assert_receive {:creating, pid}
    assert :responsive == Worker.run(fn -> :responsive end)
    assert is_nil(WebApp.ChannelsRuntime.turn_by_source("channel:#{e.id}"))
    send(pid, :release)
    Worker.flush()
  end

  defp thread(id, parent),
    do: %{"id" => id, "parent_id" => parent, "guild_id" => "10", "type" => 11}

  defp event(id, channel \\ "20", actor \\ "7", mentions \\ ["99"]) do
    {:ok, event} =
      Events.normalize(:MESSAGE_CREATE, %{
        id: id,
        channel_id: channel,
        guild_id: "10",
        author: %{id: actor},
        content: if(mentions == [], do: "followup", else: "<@99> hello"),
        mentions: Enum.map(mentions, &%{id: &1})
      })

    event
  end

  defp deliveries(c),
    do: Repo.all(from(d in Delivery, where: d.connection_id == ^c.id, order_by: d.id))
end
