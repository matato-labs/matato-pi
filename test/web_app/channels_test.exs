defmodule WebApp.ChannelsTest do
  use ExUnit.Case, async: false
  import Ecto.Query
  alias WebApp.Channels
  alias WebApp.Channels.{Attempt, Binding, Connection, Delivery, Event, Part, Worker}
  alias WebApp.Channels.Telegram.Poller
  alias WebApp.Data.Repo

  setup do
    clear()
    start_supervised!(WebApp.ChannelsRuntime)
    Application.put_env(:web_app, :channels_runtime, WebApp.ChannelsRuntime)
    Application.put_env(:web_app, :telegram_req_options, plug: {Req.Test, __MODULE__})

    Req.Test.set_req_test_to_shared()

    Req.Test.stub(__MODULE__, fn conn ->
      result =
        case Path.basename(conn.request_path) do
          "getMe" -> %{id: 123, is_bot: true}
          "getUpdates" -> []
          _ -> %{message_id: 42}
        end

      Req.Test.json(conn, %{ok: true, result: result})
    end)

    Req.Test.allow(__MODULE__, self(), Process.whereis(Worker))
    :ok = WebApp.Settings.put_secret(%{"key" => "channels.test", "value" => "123:private"})

    on_exit(fn ->
      for c <- Channels.list_connections(), do: Channels.disconnect(c.id)
      Worker.flush()
      Application.delete_env(:web_app, :channels_runtime)
      Application.delete_env(:web_app, :telegram_req_options)
      clear()
      WebApp.Settings.delete_secret("channels.test")
    end)

    :ok
  end

  defp clear do
    Worker.run(fn ->
      for schema <- [Attempt, Part, Delivery, Event, Binding, Connection],
          do: Repo.delete_all(schema)

      Repo.query!("DELETE FROM remote_sessions WHERE source = 'channel'")
    end)
  end

  defp connection do
    {:ok, c} =
      Channels.configure_connection(%{
        "provider" => "telegram",
        "label" => "Test",
        "secret_ref" => "channels.test",
        "mode" => "polling",
        "allowed_sender_ids" => ["7"],
        "allowed_destination_ids" => ["-9"]
      })

    c
  end

  defp online do
    c = connection()

    Worker.run(fn ->
      {:ok, c} =
        Channels.update(c, %{
          enabled: true,
          state: "connected",
          bot_id: "123",
          credential_fingerprint: WebApp.Channels.Credentials.fingerprint("123:private")
        })

      c
    end)
  end

  defp event(key \\ "1"),
    do: %{
      event_key: key,
      kind: "message",
      actor_key: "7",
      channel_key: "-9",
      guild_key: "",
      thread_key: "",
      external_message_key: key,
      text: "Hello",
      metadata: %{},
      cursor: key
    }

  test "connections default disabled and never infer public access" do
    c = connection()
    refute c.enabled
    assert {:error, :disabled_or_missing_allowlist} = Channels.connect(c.id)

    assert {:error, _} =
             Channels.configure_connection(%{
               "provider" => "telegram",
               "label" => "Bad",
               "secret_ref" => "channels.test",
               "mode" => "polling",
               "allowed_sender_ids" => ["*"]
             })

    c = online()
    assert {:error, :forbidden_or_stale} = Channels.receive_event(c.id, c.epoch + 1, event())

    assert {:error, :forbidden_or_stale} =
             Channels.receive_event(c.id, c.epoch, %{event() | actor_key: "77"})

    assert Repo.aggregate(Event, :count) == 0
  end

  test "admission atomically deduplicates event and cursor with exact per-user routes" do
    c = online()
    assert {:ok, first} = Channels.receive_event(c.id, c.epoch, event())
    assert {:ok, duplicate} = Channels.receive_event(c.id, c.epoch, event())
    assert duplicate.id == first.id
    assert Channels.status(c.id).cursor == "1"
    Worker.run(fn -> Channels.update(c, %{allowed_sender_ids: ["7", "8"]}) end)
    assert {:ok, second} = Channels.receive_event(c.id, c.epoch, %{event("2") | actor_key: "8"})
    refute second.binding_id == first.binding_id

    assert {:ok, topic} =
             Channels.receive_event(c.id, c.epoch, %{event("3") | thread_key: "topic"})

    refute topic.binding_id == first.binding_id
    assert Repo.aggregate(Event, :count) == 3
  end

  test "runtime result becomes durable ordered parts and a send receipt" do
    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())
    :ok = Worker.scan()
    assert Repo.get!(Event, e.id).state == "running"
    :ok = Worker.scan()
    [d] = Channels.list_deliveries()
    [p] = Repo.all(Part)
    assert p.text == "Reply: Hello"
    assert p.state == "sent"
    assert p.message_key == "42"
    :ok = Worker.scan()
    assert Channels.delivery_status(d.id).state == "sent"
    assert Repo.aggregate(Attempt, :count) == 1
    b = Repo.get!(Binding, e.binding_id)
    assert is_binary(b.session_id)
    assert byte_size(b.session_id) == 12

    assert {:ok, %{actions: ["status", "send"]}} =
             Channels.perform_action(
               %{session_id: b.session_id, agent_id: nil, generation: "runtime-generation"},
               %{"action" => "status"}
             )

    assert {:error, :forbidden_or_stale} =
             Channels.perform_action(
               %{session_id: b.session_id, agent_id: nil, generation: "stale"},
               %{"action" => "send", "text" => "No"}
             )

    assert {:error, :unsupported_action} = Channels.perform_action(%{}, %{"action" => "react"})
  end

  test "reset fences admitted work and queued deliveries without reusing session" do
    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())
    Worker.scan()
    b = Repo.get!(Binding, e.binding_id)
    assert is_binary(b.session_id)
    {:ok, d} = Channels.enqueue_delivery(%{key: "one", purpose: "test"}, b.id, "Old output")
    assert {:ok, reset} = Channels.reset_binding(b.id, b.epoch)
    assert reset.epoch == b.epoch + 1
    refute reset.id == b.id
    assert Repo.get!(Binding, b.id).session_id == b.session_id
    assert Repo.get!(Binding, b.id).state == "retired"
    assert {:error, :stale_epoch} = Channels.reset_binding(b.id, b.epoch)
    :ok = Worker.scan()
    assert Repo.get!(Event, e.id).state == "cancelled"
    assert Channels.delivery_status(d.id).state == "cancelled"
    assert Repo.aggregate(Attempt, :count) == 0
    {:ok, next} = Channels.receive_event(c.id, c.epoch, event("2"))
    Worker.scan()
    next_binding = Repo.get!(Binding, next.binding_id)
    assert is_binary(next_binding.session_id)
    refute next_binding.session_id == b.session_id
  end

  test "uncertain sends are never retried" do
    Req.Test.stub(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 502, "upstream error") end)
    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())
    Worker.run(fn -> Channels.update(e, %{state: "rejected"}) end)

    {:ok, d} =
      Channels.enqueue_delivery(%{key: "uncertain", purpose: "test"}, e.binding_id, "Output")

    Worker.scan()
    Worker.scan()
    assert Channels.delivery_status(d.id).state == "uncertain"
    assert Repo.aggregate(Attempt, :count) == 1
  end

  test "429 defers every delivery on the connection and never overtakes parts" do
    Req.Test.stub(__MODULE__, fn conn ->
      conn
      |> Plug.Conn.put_status(429)
      |> Req.Test.json(%{ok: false, parameters: %{retry_after: 60}})
    end)

    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())

    {:ok, d} =
      Channels.enqueue_delivery(
        %{key: "rate", purpose: "test"},
        e.binding_id,
        String.duplicate("x", 4_001)
      )

    {:ok, _} = Channels.enqueue_delivery(%{key: "next", purpose: "test"}, e.binding_id, "Next")
    Worker.scan()
    Worker.scan()
    assert Repo.aggregate(Attempt, :count) == 1
    assert Channels.delivery_status(d.id).state == "pending"

    assert Repo.all(from(p in Part, where: p.delivery_id == ^d.id, order_by: p.position))
           |> Enum.map(& &1.attempts) == [1, 0, 0]
  end

  test "Telegram rejects non-polling transports on create and update" do
    c = connection()

    for mode <- ["webhook", "gateway"] do
      attrs = %{
        "provider" => "telegram",
        "label" => "Unsupported transport",
        "secret_ref" => "channels.test",
        "mode" => mode
      }

      assert {:error, changeset} = Channels.configure_connection(attrs)
      assert changeset.errors[:mode]
      assert {:error, changeset} = Channels.configure_connection(%{"id" => c.id, "mode" => mode})
      assert changeset.errors[:mode]
    end

    assert Channels.status(c.id).mode == "polling"
  end

  test "legacy Telegram webhook connections cannot resume" do
    c = online()
    {:ok, c} = Worker.run(fn -> Channels.update(c, %{mode: "webhook"}) end)

    assert {:error, :connection_blocked} = Channels.resume_connection(c)
    assert Channels.status(c.id).state == "blocked"
    assert Registry.lookup(WebApp.Channels.AdapterRegistry, c.id) == []
  end

  test "polling admits updates before advancing its durable cursor" do
    Req.Test.set_req_test_to_shared()
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      send(owner, :polled)

      Req.Test.json(conn, %{
        ok: true,
        result: [
          %{
            update_id: 100,
            message: %{
              from: %{id: 7},
              chat: %{id: -9},
              message_id: 9,
              text: "/status"
            }
          }
        ]
      })
    end)

    c = online()
    pid = start_supervised!({Poller, c})
    assert_receive :polled
    assert :sys.get_state(pid).offset == 101
    assert Channels.status(c.id).cursor == "101"
    assert Repo.get_by!(Event, event_key: "telegram:100").connection_epoch == c.epoch

    assert {:ok, _} =
             Channels.receive_event(c.id, c.epoch, %{event("telegram:100") | cursor: "101"})

    assert Repo.aggregate(Event, :count) == 1
    :ok = Channels.disconnect(c.id)
    ref = Process.monitor(pid)
    send(pid, :poll)
    assert_receive {:DOWN, ^ref, :process, ^pid, :normal}
  end

  test "interaction acknowledgement is authorized and uncertain outcomes are not retried" do
    Req.Test.stub(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 502, "upstream error") end)
    c = online()
    interaction = %{event() | kind: "interaction", text: "/status"}
    {:ok, e} = Channels.receive_event(c.id, c.epoch, interaction)
    route = Map.merge(interaction, %{connection_id: c.id, connection_epoch: c.epoch})

    assert {:error, {:uncertain, :provider_response}} =
             Channels.answer_interaction("opaque-token", route, "Connected")

    assert Repo.get!(Event, e.id).interaction_ack_state == "uncertain"
    assert {:error, _} = Channels.answer_interaction("opaque-token", route, "Connected")
    Worker.scan()
    assert Repo.get!(Event, e.id).state == "completed"
    assert Agent.get(WebApp.ChannelsRuntime, &map_size/1) == 0
  end

  test "recovery records interrupted provider effects as uncertain" do
    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())
    {:ok, d} = Channels.enqueue_delivery(%{key: "crash", purpose: "test"}, e.binding_id, "Output")

    Worker.run(fn ->
      p = Repo.get_by!(Part, delivery_id: d.id)
      Channels.update(p, %{state: "sending", attempts: 1})
      Repo.insert!(%Attempt{part_id: p.id, state: "sending"})
      Worker.recover()
    end)

    assert Channels.delivery_status(d.id).state == "uncertain"
    assert Repo.one!(Part).state == "uncertain"
    assert Repo.one!(Attempt).state == "uncertain"
    assert Channels.status(c.id).state == "connected"
  end

  test "disconnect retires session authority permanently across reconnect" do
    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())
    Worker.scan()
    b = Repo.get!(Binding, e.binding_id)
    context = %{session_id: b.session_id, agent_id: nil, generation: "runtime-generation"}
    assert :ok = Channels.disconnect(c.id)
    assert Repo.get!(Binding, b.id).session_id == b.session_id
    assert Repo.get!(Binding, b.id).state == "retired"

    assert :ok = Channels.connect(c.id)

    assert {:error, :forbidden_or_stale} =
             Channels.perform_action(context, %{"action" => "send", "text" => "old runtime"})

    assert {:error, :forbidden_or_stale} =
             Channels.perform_action(context, %{"action" => "status"})

    assert {:error, :inactive_binding} =
             Channels.enqueue_delivery(%{key: "old", purpose: "test"}, b.id, "No")

    fresh = Channels.status(c.id)
    {:ok, next} = Channels.receive_event(c.id, fresh.epoch, event("fresh"))
    refute next.binding_id == b.id
    Worker.scan()
    assert Repo.get!(Event, e.id).state == "cancelled"
    refute Repo.get!(Binding, next.binding_id).session_id == b.session_id
  end

  test "disconnect stops the actual supervised consumer before reconnect" do
    Req.Test.set_req_test_to_shared()
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      if String.ends_with?(conn.request_path, "/getMe") do
        Req.Test.json(conn, %{ok: true, result: %{id: 123, is_bot: true}})
      else
        send(owner, {:polled, self()})
        Req.Test.json(conn, %{ok: true, result: []})
      end
    end)

    c = connection()
    {:ok, _} = Channels.configure_connection(%{"id" => c.id, "enabled" => true})
    assert :ok = Channels.connect(c.id)
    assert_receive {:polled, poller}
    [{supervisor, _}] = Registry.lookup(WebApp.Channels.AdapterRegistry, c.id)
    # Restarted adapter children remain owned by the same connection supervisor.
    Process.exit(poller, :kill)
    assert_receive {:polled, replacement}
    refute replacement == poller
    ref = Process.monitor(supervisor)
    child_ref = Process.monitor(replacement)
    assert {:error, :already_connected} = Channels.connect(c.id)
    assert :ok = Channels.disconnect(c.id)
    assert_receive {:DOWN, ^ref, :process, ^supervisor, _}
    assert_receive {:DOWN, ^child_ref, :process, ^replacement, _}
    assert Registry.lookup(WebApp.Channels.AdapterRegistry, c.id) == []
    assert :ok = Channels.connect(c.id)
    assert_receive {:polled, next}
    refute next == replacement
    assert :ok = Channels.disconnect(c.id)
  end

  test "uncertainty blocks the physical destination across actors and binding resets only" do
    Req.Test.stub(__MODULE__, fn conn ->
      {:ok, body, conn} = Plug.Conn.read_body(conn)

      if Jason.decode!(body)["chat_id"] == "-9",
        do: Plug.Conn.send_resp(conn, 502, "ambiguous"),
        else: Req.Test.json(conn, %{ok: true, result: %{message_id: 42}})
    end)

    c = online()

    Worker.run(fn ->
      Channels.update(c, %{allowed_sender_ids: ["7", "8"], allowed_destination_ids: ["-9", "-10"]})
    end)

    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())
    {:ok, other_actor} = Channels.receive_event(c.id, c.epoch, %{event("actor") | actor_key: "8"})

    {:ok, other_destination} =
      Channels.receive_event(c.id, c.epoch, %{event("destination") | channel_key: "-10"})

    Worker.run(fn -> Repo.update_all(Event, set: [state: "rejected"]) end)

    {:ok, first} =
      Channels.enqueue_delivery(
        %{key: "first", purpose: "test"},
        e.binding_id,
        String.duplicate("x", 2001)
      )

    {:ok, second} =
      Channels.enqueue_delivery(
        %{key: "second", purpose: "test"},
        other_actor.binding_id,
        "Blocked"
      )

    {:ok, independent} =
      Channels.enqueue_delivery(
        %{key: "independent", purpose: "test"},
        other_destination.binding_id,
        "Allowed"
      )

    Worker.scan()
    b = Repo.get!(Binding, e.binding_id)
    {:ok, reset} = Channels.reset_binding(b.id, b.epoch)

    {:ok, after_reset} =
      Channels.enqueue_delivery(%{key: "reset", purpose: "test"}, reset.id, "Still blocked")

    Worker.scan()
    assert Channels.delivery_status(first.id).state == "uncertain"
    assert Channels.delivery_status(independent.id).state == "sent"

    for d <- [second, after_reset] do
      assert Repo.get_by!(Part, delivery_id: d.id).attempts == 0
    end

    assert Repo.aggregate(Attempt, :count) == 2
  end

  test "multipart replies cannot interleave across actors at the same destination" do
    c = online()
    Worker.run(fn -> Channels.update(c, %{allowed_sender_ids: ["7", "8"]}) end)
    {:ok, a} = Channels.receive_event(c.id, c.epoch, event())
    {:ok, b} = Channels.receive_event(c.id, c.epoch, %{event("other") | actor_key: "8"})
    Worker.run(fn -> Repo.update_all(Event, set: [state: "rejected"]) end)

    {:ok, first} =
      Channels.enqueue_delivery(
        %{key: "first", purpose: "test"},
        a.binding_id,
        String.duplicate("x", 2001)
      )

    {:ok, second} =
      Channels.enqueue_delivery(%{key: "second", purpose: "test"}, b.binding_id, "Next")

    Worker.scan()
    assert Repo.get_by!(Part, delivery_id: second.id).attempts == 0
    Worker.scan()
    assert Repo.get_by!(Part, delivery_id: second.id).attempts == 0
    Worker.scan()
    assert Channels.delivery_status(first.id).state == "sent"
    assert Repo.get_by!(Part, delivery_id: second.id).state == "sent"
  end

  test "an uncertain runtime turn can settle without redispatch" do
    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())
    Worker.scan()
    e = Repo.get!(Event, e.id)

    Agent.update(
      WebApp.ChannelsRuntime,
      &update_in(&1[e.turn_id], fn turn -> Map.put(turn, "status", "uncertain") end)
    )

    Worker.scan()
    assert Repo.get!(Event, e.id).state == "uncertain"
    assert Repo.aggregate(Delivery, :count) == 0

    Agent.update(
      WebApp.ChannelsRuntime,
      &update_in(&1[e.turn_id], fn turn -> Map.put(turn, "status", "completed") end)
    )

    Worker.scan()
    Worker.scan()
    assert Repo.get!(Event, e.id).state == "completed"
    assert Repo.get!(Event, e.id).turn_id == e.turn_id
    assert Repo.aggregate(Delivery, :count) == 1
    assert Repo.aggregate(Attempt, :count) == 1
  end

  test "blocked sends do not block ingress, acknowledgements or disconnect" do
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      if String.ends_with?(conn.request_path, "answerCallbackQuery") do
        Req.Test.json(conn, %{ok: true, result: true})
      else
        send(owner, {:sending, self()})

        receive do
          :release -> Req.Test.json(conn, %{ok: true, result: %{message_id: 42}})
        after
          5_000 -> raise "test sender was not terminated"
        end
      end
    end)

    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())
    Worker.run(fn -> Channels.update(e, %{state: "rejected"}) end)

    {:ok, d} =
      Channels.enqueue_delivery(%{key: "blocked", purpose: "test"}, e.binding_id, "Output")

    :ok = Worker.scan_async()
    assert_receive {:sending, sender}
    assert Repo.one!(Attempt).state == "sending"
    interaction = %{event("callback") | kind: "interaction", text: "/status"}
    assert {:ok, _} = Channels.receive_event(c.id, c.epoch, interaction)
    route = Map.merge(interaction, %{connection_id: c.id, connection_epoch: c.epoch})
    assert {:ok, %{answered: true}} = Channels.answer_interaction("token", route, "Ready")
    ref = Process.monitor(sender)
    assert :ok = Channels.disconnect(c.id)
    assert_receive {:DOWN, ^ref, :process, ^sender, _}
    Worker.flush()
    assert Channels.delivery_status(d.id).state == "uncertain"
    assert Repo.one!(Attempt).state == "uncertain"
  end

  test "sender process death records uncertainty instead of retrying" do
    owner = self()

    Req.Test.stub(__MODULE__, fn _conn ->
      send(owner, {:sending, self()})

      receive do
        :never -> raise "unreachable"
      end
    end)

    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, event())
    Worker.run(fn -> Channels.update(e, %{state: "rejected"}) end)

    {:ok, d} =
      Channels.enqueue_delivery(%{key: "killed", purpose: "test"}, e.binding_id, "Output")

    Worker.scan_async()
    assert_receive {:sending, sender}
    Process.exit(sender, :kill)
    Worker.flush()
    Worker.scan()
    assert Channels.delivery_status(d.id).state == "uncertain"
    assert Repo.aggregate(Attempt, :count) == 1
  end

  test "informational messages do not enqueue runtime turns" do
    c = online()
    {:ok, e} = Channels.receive_event(c.id, c.epoch, %{event() | text: "/help"})
    Worker.scan()
    assert Repo.get!(Event, e.id).state == "completed"
    assert Agent.get(WebApp.ChannelsRuntime, &map_size/1) == 0
    assert Repo.aggregate(Delivery, :count) == 1
  end
end
