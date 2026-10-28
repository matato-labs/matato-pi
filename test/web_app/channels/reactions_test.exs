defmodule WebApp.Channels.ReactionsTest do
  use ExUnit.Case, async: false
  alias WebApp.Channels
  alias WebApp.Channels.{Attempt, Binding, Connection, Delivery, Event, Worker}
  alias WebApp.Data.Repo

  setup do
    clear()
    start_supervised!(WebApp.ChannelsRuntime)
    Application.put_env(:web_app, :channels_runtime, WebApp.ChannelsRuntime)

    for key <- [:discord_req_options, :telegram_req_options],
        do: Application.put_env(:web_app, key, plug: {Req.Test, __MODULE__})

    Req.Test.set_req_test_to_shared()
    stub(204)
    WebApp.Settings.put_secret(%{"key" => "reactions.test", "value" => "private"})

    on_exit(fn ->
      for c <- Channels.list_connections(), do: Channels.disconnect(c.id)
      Worker.flush()
      clear()

      for key <- [:channels_runtime, :discord_req_options, :telegram_req_options],
          do: Application.delete_env(:web_app, key)

      WebApp.Settings.delete_secret("reactions.test")
    end)

    :ok
  end

  defp clear do
    Worker.run(fn ->
      for schema <- [Delivery, Event, Binding, Connection],
          do: Repo.delete_all(schema)
    end)
  end

  defp stub(status) do
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      body = if body == "", do: %{}, else: Jason.decode!(body)
      send(owner, {:effect, conn.method, URI.decode(conn.request_path), body})

      reaction =
        String.contains?(conn.request_path, "/reactions/") or
          Path.basename(conn.request_path) == "setMessageReaction"

      cond do
        reaction and status != 204 ->
          reaction_error(conn, status)

        String.contains?(conn.request_path, "/reactions/") ->
          Plug.Conn.send_resp(conn, 204, "")

        Path.basename(conn.request_path) == "setMessageReaction" ->
          Req.Test.json(conn, %{ok: true, result: true})

        true ->
          Req.Test.json(conn, %{id: "42", ok: true, result: %{message_id: 42}})
      end
    end)
  end

  defp reaction_error(conn, :timeout), do: Req.Test.transport_error(conn, :timeout)

  defp reaction_error(conn, status),
    do:
      conn
      |> Plug.Conn.put_status(status)
      |> Req.Test.json(%{retry_after: 60, parameters: %{retry_after: 60}})

  defp online(provider) do
    {:ok, c} =
      Channels.configure_connection(%{
        "provider" => provider,
        "label" => "Reactions",
        "secret_ref" => "reactions.test",
        "mode" => if(provider == "discord", do: "gateway", else: "polling"),
        "allowed_sender_ids" => ["7"],
        "allowed_destination_ids" => ["9"]
      })

    {:ok, c} =
      Worker.run(fn ->
        Channels.update(c, %{
          enabled: true,
          state: "connected",
          bot_id: "reactionBot#{c.id}",
          credential_fingerprint: WebApp.Channels.Credentials.fingerprint("private")
        })
      end)

    c
  end

  defp input(key \\ "123") do
    %{
      event_key: key,
      kind: "message",
      actor_key: "7",
      channel_key: "9",
      guild_key: "",
      thread_key: "",
      external_message_key: key,
      text: "Hello",
      metadata: %{}
    }
  end

  defp queued(c) do
    {:ok, event} = Channels.receive_event(c.id, c.epoch, input())
    id = "channel:#{event.id}"
    Agent.update(WebApp.ChannelsRuntime, &Map.put(&1, id, %{"id" => id, "status" => "queued"}))
    Worker.scan()
    Repo.get!(Event, event.id)
  end

  defp turn(event, status, started \\ true) do
    Agent.update(WebApp.ChannelsRuntime, fn turns ->
      Map.put(turns, event.turn_id, %{
        "id" => event.turn_id,
        "status" => status,
        "started_at" => if(started, do: "2026-07-17T00:00:00Z"),
        "result" => "Reply"
      })
    end)
  end

  defp drain do
    for _ <- 1..6, do: Worker.scan()
  end

  defp effects do
    receive do
      {:effect, method, path, body} -> [{method, path, body} | effects()]
    after
      0 -> []
    end
  end

  defp reactions(effects) do
    Enum.flat_map(effects, fn {method, path, body} ->
      cond do
        String.contains?(path, "/reactions/") ->
          [
            {method,
             path
             |> String.split("/reactions/")
             |> List.last()
             |> String.replace_suffix("/@me", "")}
          ]

        Path.basename(path) == "setMessageReaction" ->
          assert body["chat_id"] == "9"
          assert body["message_id"] == "123"
          [%{"emoji" => emoji, "type" => "emoji"}] = body["reaction"]
          [{method, emoji}]

        true ->
          []
      end
    end)
  end

  for provider <- ["discord", "telegram"] do
    for outcome <- ["completed", "failed", "cancelled"] do
      test "#{provider} reacts only on execution start then #{outcome}" do
        provider = unquote(provider)
        outcome = unquote(outcome)
        c = online(provider)
        event = queued(c)
        drain()
        assert effects() == []
        assert Repo.aggregate(Delivery, :count) == 0

        turn(event, "running")
        drain()

        method = if provider == "telegram", do: "POST", else: "PUT"
        assert reactions(effects()) == [{method, "👀"}]

        turn(event, outcome)
        drain()
        terminal = reactions(effects())
        expected = if outcome == "completed", do: "success", else: "failure"

        expected_reactions =
          case {provider, expected} do
            {"discord", "success"} -> [{"DELETE", "👀"}, {"PUT", "👍"}]
            {"discord", "failure"} -> [{"DELETE", "👀"}, {"PUT", "👎"}]
            {"telegram", "success"} -> [{"POST", "👍"}]
            {"telegram", "failure"} -> [{"POST", "👎"}]
          end

        assert terminal == expected_reactions

        drain()
        assert effects() == []
        assert Repo.get!(Event, event.id).state == outcome

        if outcome == "completed",
          do:
            assert(Enum.any?(Repo.all(Delivery), &(&1.purpose == "reply" and &1.state == "sent")))
      end
    end

    test "#{provider} hanging reactions reserve capacity for replies" do
      events = for _ <- 1..8, do: online(unquote(provider)) |> queued()
      owner = self()

      Req.Test.stub(__MODULE__, fn conn ->
        reaction =
          String.contains?(conn.request_path, "/reactions/") or
            Path.basename(conn.request_path) == "setMessageReaction"

        if reaction do
          send(owner, {:reaction_held, self()})

          receive do
            :release -> :ok
          end

          if Path.basename(conn.request_path) == "setMessageReaction",
            do: Req.Test.json(conn, %{ok: true, result: true}),
            else: Plug.Conn.send_resp(conn, 204, "")
        else
          send(owner, :reply_dispatched)
          Req.Test.json(conn, %{id: "42", ok: true, result: %{message_id: 42}})
        end
      end)

      Worker.run(fn ->
        for event <- events, do: Channels.persist_reaction(event, "start")

        Channels.persist_delivery(
          %{key: "reserved-reply", purpose: "reply"},
          hd(events).binding_id,
          "Reply"
        )
      end)

      Worker.scan_async()
      assert_receive {:reaction_held, first}, 1_000
      assert_receive {:reaction_held, second}, 1_000
      assert_receive :reply_dispatched, 1_000

      state = :sys.get_state(Worker)

      assert Enum.count(state.tasks, fn {_ref, task} -> task.delivery.purpose == "lifecycle" end) ==
               2

      refute_received {:reaction_held, _}

      monitors = for pid <- [first, second], do: {pid, Process.monitor(pid)}
      for {pid, _ref} <- monitors, do: send(pid, :release)
      Worker.flush()

      for {pid, ref} <- monitors,
          do: assert_receive({:DOWN, ^ref, :process, ^pid, :normal}, 1_000)

      reply = Repo.get_by!(Delivery, source_key: "reserved-reply")
      assert hd(Repo.get!(Delivery, reply.id).parts).state == "sent"
      for event <- events, do: Channels.disconnect(event.connection_id)
    end

    test "#{provider} never replays ambiguous reactions or blocks replies" do
      c = online(unquote(provider))
      event = queued(c)
      stub(502)
      turn(event, "running")
      drain()
      assert length(reactions(effects())) == 1
      [start] = Repo.all(Delivery)
      assert start.state == "uncertain"
      Worker.run(&Worker.recover/0)
      stub(204)
      turn(event, "completed")
      drain()

      expected =
        if unquote(provider) == "discord",
          do: [{"DELETE", "👀"}, {"PUT", "👍"}],
          else: [{"POST", "👍"}]

      assert reactions(effects()) == expected

      assert Enum.any?(Repo.all(Delivery), &(&1.purpose == "reply" and &1.state == "sent"))
      assert Repo.get!(Delivery, start.id).state == "uncertain"
      assert hd(Repo.get!(Delivery, start.id).parts).attempts == 1
      drain()
      assert effects() == []
    end

    for status <- [403, 429, :timeout] do
      test "#{provider} reaction HTTP #{status} cannot stall a fast turn or reply" do
        c = online(unquote(provider))
        event = queued(c)
        stub(unquote(status))
        turn(event, "completed")
        drain()
        assert Repo.get!(Event, event.id).state == "completed"
        assert Enum.any?(Repo.all(Delivery), &(&1.purpose == "reply" and &1.state == "sent"))

        assert Enum.all?(
                 Enum.filter(Repo.all(Delivery), &(&1.purpose == "lifecycle")),
                 &(&1.state == if(unquote(status) == :timeout, do: "uncertain", else: "rejected"))
               )

        assert Channels.status(c.id).next_attempt_at == nil
        count = length(reactions(effects()))
        assert count == if(unquote(provider) == "discord", do: 3, else: 2)
        drain()
        assert effects() == []
      end
    end

    test "#{provider} restart preserves ambiguity and uncertain turns have no false outcome" do
      c = online(unquote(provider))
      event = queued(c)

      Worker.run(fn ->
        Channels.persist_reaction(event, "start")
        delivery = Repo.one!(Delivery)
        [part] = delivery.parts

        Channels.update(delivery, %{
          parts: [%{part | state: "sending", attempts: 1, history: [%Attempt{state: "sending"}]}]
        })

        Worker.recover()
      end)

      turn(event, "uncertain")
      drain()
      assert effects() == []
      assert Repo.one!(Delivery).state == "uncertain"
      assert [%{history: [%{state: "uncertain"}]}] = Repo.one!(Delivery).parts
      turn(event, "completed")
      drain()

      expected =
        if unquote(provider) == "discord",
          do: [{"DELETE", "👀"}, {"PUT", "👍"}],
          else: [{"POST", "👍"}]

      assert reactions(effects()) == expected
      assert Enum.any?(Repo.all(Delivery), &(&1.purpose == "reply" and &1.state == "sent"))
    end

    test "#{provider} a turn rejected before execution gets no reaction" do
      c = online(unquote(provider))
      event = queued(c)
      turn(event, "failed", false)
      drain()
      assert effects() == []
      assert Repo.aggregate(Delivery, :count) == 0
    end

    for field <- [:allowed_sender_ids, :allowed_destination_ids] do
      test "#{provider} changing #{field} does not suppress admitted replies or reactions" do
        c = online(unquote(provider))
        event = queued(c)
        Worker.run(fn -> Channels.persist_reaction(event, "start") end)
        Worker.run(fn -> Channels.update(c, %{unquote(field) => []}) end)

        assert {:error, :forbidden_or_stale} =
                 Channels.receive_event(c.id, c.epoch, input("later"))

        turn(event, "completed")
        drain()
        assert reactions(effects()) != []
        assert Repo.get!(Event, event.id).state == "completed"
        assert Enum.any?(Repo.all(Delivery), &(&1.purpose == "reply" and &1.state == "sent"))
        assert Enum.all?(Repo.all(Delivery), &(&1.state == "sent"))
      end
    end

    for revoke <- [:disabled, :rotated, :reset] do
      test "#{provider} #{revoke} authority suppresses queued and future reactions" do
        c = online(unquote(provider))
        event = queued(c)
        Worker.run(fn -> Channels.persist_reaction(event, "start") end)

        case unquote(revoke) do
          :disabled ->
            Worker.run(fn -> Channels.update(c, %{enabled: false}) end)

          :rotated ->
            WebApp.Settings.put_secret(%{"key" => "reactions.test", "value" => "rotated"})

          :reset ->
            Channels.reset_binding(event.binding_id, event.binding_epoch)
        end

        turn(event, "completed")
        drain()
        assert effects() == []
        assert Enum.all?(Repo.all(Delivery), &(&1.state == "cancelled"))
      end
    end

    test "#{provider} rejected and unauthorized inputs have no reaction effects" do
      c = online(unquote(provider))

      assert {:error, :forbidden_or_stale} =
               Channels.receive_event(c.id, c.epoch, %{input() | actor_key: "666"})

      assert {:error, :forbidden_or_stale} = Channels.receive_event(c.id, c.epoch + 1, input())

      for event <- [%{input("1") | text: ""}, %{input("2") | kind: "reaction"}] do
        assert {:ok, _} = Channels.receive_event(c.id, c.epoch, event)
      end

      drain()
      assert effects() == []
      assert Repo.aggregate(Delivery, :count) == 0
    end
  end
end
