defmodule WebApp.BotMessagesTest do
  use WebApp.BotMessagesCase, async: false

  test "validates unsupported host features and never admits partial invalid batches", c do
    for extra <- [
          %{"group_id" => 1},
          %{"bot_ids" => [to_string(c.sender.id)]},
          %{"bot_ids" => [to_string(c.recipient.id), "missing"]}
        ] do
      assert {:error, _} =
               BotMessages.send_message(
                 c.source,
                 Map.merge(%{"bot_ids" => [to_string(c.recipient.id)], "message" => "x"}, extra)
               )
    end

    refute Repo.exists?(from(m in Message, where: m.source_session_id == ^c.source))
  end

  test "executes recipient and persists completion and consumed delivery", c do
    params = %{
      "bot_ids" => [to_string(c.recipient.id)],
      "message" => "Answer a question",
      "consult" => true,
      "done_when" => "The question is answered"
    }

    {:ok, source_context} = Sessions.peer_context(c.source)

    assert {:ok, %{"messages" => [%{"messageId" => id, "outcome" => "queued"}]}} =
             BotMessages.send_message(c.source, params)

    assert {:ok, %{"messages" => [%{"messageId" => ^id}]}} =
             BotMessages.send_message(c.source, params)

    await_completed(id)
    await_delivery(id, "consumed")
    message = Repo.get!(Message, id)
    root = Repo.get!(Message, message.parent_id)
    assert is_nil(root.parent_id)
    assert root.recipient_id == c.sender.id
    assert root.source_session_id == c.source
    assert root.generation == to_string(source_context.generation)
    assert root.message == ""
    assert message.started
    assert message.result =~ "specialist answer"

    assert message.message =~
             "\nMessage:\nAnswer a question\nDone when: The question is answered\n"

    assert message.message =~ "Consultation only:"

    assert {:ok, %{"messages" => [%{"outcome" => "completed"}]}} =
             BotMessages.message_status(c.source, %{"id" => id})

    assert {:ok, %{"threads" => threads}} = BotMessages.list_threads(c.source)
    thread = Enum.find(threads, &(&1["id"] == message.session_id))
    assert [%{"messageId" => ^id}] = thread["messages"]
    assert result_prompts(c) == []
    settle_runtime(c.source)
    WebApp.Sessions.TurnScanner.scan()

    assert_receive {:agent_update, source, _, {:event, %{"type" => "agent_settled"}}}
                   when source == c.source

    assert length(result_prompts(c)) == 1
  end

  test "a full tree returns duplicate receipts but rejects new work", c do
    params = %{
      "bot_ids" => [to_string(c.recipient.id)],
      "message" => "Original",
      "reply" => "none"
    }

    {:ok, %{"messages" => [%{"messageId" => id}]}} = BotMessages.send_message(c.source, params)
    message = Repo.get!(Message, id)
    message |> Ecto.Changeset.change(status: "failed") |> Repo.update!()

    for _ <- 1..63, do: recovery_leaf(c, message.parent_id, status: "failed")

    assert {:ok, %{"messages" => [%{"messageId" => ^id}]}} =
             BotMessages.send_message(c.source, params)

    assert {:error, "Message budget (64)"} =
             BotMessages.send_message(c.source, %{params | "message" => "New work"})

    assert Repo.aggregate(from(m in Message, where: m.parent_id == ^message.parent_id), :count) ==
             64
  end

  test "depth limit follows parent links without a stored depth", c do
    root = recovery_root(c)
    ancestor = recovery_leaf(c, root.id, status: "waiting")
    parent = recovery_leaf(c, ancestor.id, status: "waiting")
    grandchild = recovery_leaf(c, parent.id, status: "waiting")
    leaf = recovery_leaf(c, grandchild.id, session_id: c.source)

    assert {:error, "Message depth limit (4)"} =
             BotMessages.send_message(c.source, %{
               "bot_ids" => [to_string(c.recipient.id)],
               "message" => "Too deep"
             })

    assert Repo.get!(Message, leaf.id).parent_id == grandchild.id
  end

  test "reply none executes but disables result delivery", c do
    assert {:ok, %{"messages" => [%{"messageId" => id}]}} =
             BotMessages.send_message(c.source, %{
               "bot_ids" => [to_string(c.recipient.id)],
               "message" => "One way",
               "reply" => "none"
             })

    await_completed(id)
    assert Repo.get!(Message, id).delivery_status == "disabled"
    assert Repo.get!(Message, id).message =~ "\nMessage:\nOne way\nDone when: \n"
    assert result_prompts(c) == []
  end

  test "standing-new-standing rework preserves the standing history", c do
    base = %{
      "bot_ids" => [to_string(c.recipient.id)],
      "message" => "First pass",
      "reply" => "none"
    }

    {:ok, %{"messages" => [%{"messageId" => first}]}} = BotMessages.send_message(c.source, base)
    await_completed(first)
    first_session = Repo.get!(Message, first).session_id
    assert {:error, _} = BotMessages.send_message(c.source, %{base | "message" => "Another pass"})

    {:ok, %{"messages" => [%{"messageId" => second}]}} =
      BotMessages.send_message(c.source, Map.put(base, "rework", true))

    await_completed(second)
    assert Repo.get!(Message, second).session_id == first_session

    {:ok, %{"messages" => [%{"messageId" => third}]}} =
      BotMessages.send_message(c.source, Map.merge(base, %{"rework" => true, "thread" => "new"}))

    await_completed(third)
    assert Repo.get!(Message, third).thread_mode == "new"
    refute Repo.get!(Message, third).session_id == first_session

    {:ok, %{"messages" => [%{"messageId" => fourth}]}} =
      BotMessages.send_message(c.source, Map.put(base, "rework", true))

    await_completed(fourth)
    assert Repo.get!(Message, fourth).session_id == first_session
    assert Repo.get!(Message, fourth).thread_mode == "standing"
  end

  test "deleted standing sessions are replaced for rework", c do
    params = %{
      "bot_ids" => [to_string(c.recipient.id)],
      "message" => "First pass",
      "reply" => "none"
    }

    {:ok, %{"messages" => [%{"messageId" => first}]}} =
      BotMessages.send_message(c.source, params)

    await_completed(first)
    session = Repo.get!(Message, first).session_id
    :ok = Sessions.stop(session)
    Sessions.delete(session)

    {:ok, %{"messages" => [%{"messageId" => second}]}} =
      BotMessages.send_message(c.source, Map.put(params, "rework", true))

    await_completed(second)
    replacement = Repo.get!(Message, second).session_id
    refute replacement == session
    assert Sessions.get(replacement)
  end

  test "nested parent is the dispatched message and cannot target its ancestor", c do
    {:ok, %{"messages" => [%{"messageId" => id}]}} =
      BotMessages.send_message(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    parent = Repo.get!(Message, id)

    assert {:error, reason} =
             BotMessages.send_message(parent.session_id, %{
               "bot_ids" => [to_string(c.sender.id)],
               "message" => "Do not cycle"
             })

    assert reason =~ "ancestor"
    {:ok, third} = Agents.create(%{name: "Third#{System.unique_integer([:positive])}"})

    on_exit(fn ->
      Repo.delete_all(from(m in Message, where: m.recipient_id == ^third.id))

      for session <- Sessions.list_for_agent(third.id) do
        Sessions.stop(session["id"])
        Sessions.delete(session["id"])
      end

      Repo.delete!(third)
    end)

    {:ok, %{"messages" => [%{"messageId" => child}]}} =
      BotMessages.send_message(parent.session_id, %{
        "bot_ids" => [to_string(third.id)],
        "message" => "Nested answer"
      })

    assert Repo.get!(Message, child).parent_id == id
    assert is_nil(Repo.get!(Message, parent.parent_id).parent_id)
    settle_runtime(parent.session_id)
    await_completed(child)
    await_delivery(child, "consumed")
    await_completed(id)
  end

  test "standing work cannot reuse an earlier answer when a new turn has no assistant output",
       c do
    base = %{
      "bot_ids" => [to_string(c.recipient.id)],
      "message" => "First answer",
      "reply" => "none"
    }

    {:ok, %{"messages" => [%{"messageId" => first}]}} = BotMessages.send_message(c.source, base)
    await_completed(first)

    {:ok, %{"messages" => [%{"messageId" => second}]}} =
      BotMessages.send_message(
        c.source,
        Map.merge(base, %{"message" => "NO_OUTPUT", "rework" => true})
      )

    await_status(second, "failed")
    assert Repo.get!(Message, second).session_id == Repo.get!(Message, first).session_id

    assert Repo.get!(Message, second).result ==
             "Recipient ended its turn without assistant output"
  end

  test "captures the current reply from events instead of conversation history", c do
    {:ok, %{"messages" => [%{"messageId" => id}]}} =
      BotMessages.send_message(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    session = Repo.get!(Message, id).session_id
    reply = %{"role" => "assistant", "content" => "Current answer", "stopReason" => "stop"}

    Sessions.subscribe_agent(session)
    Sessions.command(session, %{"type" => "reply", "message" => "Current answer"})
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "message_end"}}}
    assert Repo.get!(Message, id).status == "running"
    assert Sessions.turn_by_source("bot-message:#{id}")["result"] == reply
    settle_runtime(session)
    await_completed(id)
    assert Jason.decode!(Repo.get!(Message, id).result) == reply
  end

  test "streamed runtime activity refreshes the tree watchdog without completing work", c do
    {:ok, %{"messages" => [%{"messageId" => id}]}} =
      BotMessages.send_message(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    message = Repo.get!(Message, id)
    old = DateTime.add(DateTime.utc_now(), -300, :second)

    :sys.replace_state(Worker, fn state ->
      Repo.update_all(from(m in Message, where: m.id in ^[message.parent_id, id]),
        set: [updated_at: old]
      )

      {:noreply, updated} =
        Worker.handle_info(
          {:agent_update, message.session_id, 1000,
           {:event, %{"type" => "tool_execution_update"}}},
          state
        )

      updated
    end)

    assert DateTime.diff(Repo.get!(Message, id).updated_at, old) >= 299
    send(Worker, :tick)
    :sys.get_state(Worker)
    assert Repo.get!(Message, id).status == "running"
  end

  test "stalled trees fail without replaying recipient work", c do
    {:ok, %{"messages" => [%{"messageId" => id}]}} =
      BotMessages.send_message(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    message = Repo.get!(Message, id)
    old = DateTime.add(DateTime.utc_now(), -3600, :second)

    :sys.replace_state(Worker, fn state ->
      Repo.update_all(from(m in Message, where: m.id in ^[message.parent_id, id]),
        set: [updated_at: old]
      )

      {:noreply, updated} = Worker.handle_info(:tick, state)
      updated
    end)

    await_status(id, "failed")
    assert Repo.get!(Message, id).result =~ "stall"
  end

  test "provider errors and extension-handled prompts are explicit failures", c do
    for message <- ["HANDLED", "PROVIDER_ERROR"] do
      {:ok, %{"messages" => [%{"messageId" => id}]}} =
        BotMessages.send_message(c.source, %{
          "bot_ids" => [to_string(c.recipient.id)],
          "message" => message,
          "reply" => "none"
        })

      await_status(id, "failed")
      assert Repo.get!(Message, id).delivery_status == "disabled"
    end
  end

  test "owed child reports prevent early parent settlement and resume after consumption", c do
    {:ok, %{"messages" => [%{"messageId" => id}]}} =
      BotMessages.send_message(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    parent = Repo.get!(Message, id)

    child =
      recovery_leaf(c, id,
        source_session_id: parent.session_id,
        recipient_id: c.sender.id,
        status: "completed",
        result: "Child answer",
        delivery_status: "pending"
      )

    :sys.replace_state(Worker, fn state ->
      Sessions.command(parent.session_id, %{"type" => "reply", "message" => "Parent waiting"})
      Sessions.command(parent.session_id, %{"type" => "settle"})

      event =
        receive do
          {:agent_update, session, _, {:event, %{"type" => "agent_settled"}}} = event
          when session == parent.session_id ->
            event
        after
          1000 -> flunk("Runtime did not settle")
        end

      {:noreply, updated} = Worker.handle_info(event, state)

      assert Repo.get!(Message, id).status == "waiting"
      assert Repo.get!(Message, child.id).delivery_status == "pending"
      updated
    end)

    await_delivery(child.id, "consumed")
    await_completed(id)
    assert Repo.get!(Message, id).result =~ "specialist answer"
    assert length(result_prompts(c)) == 1
  end

  test "a teammate result never reopens an explicitly stopped sender", c do
    {:ok, %{"messages" => [%{"messageId" => id}]}} =
      BotMessages.send_message(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING"
      })

    await_running(id)
    session = Repo.get!(Message, id).session_id
    :ok = Sessions.stop(c.source)

    Sessions.command(session, %{
      "type" => "prompt",
      "message" => "Complete the held turn",
      "streamingBehavior" => "followUp"
    })

    await_completed(id)
    await_delivery(id, "disabled")
    assert Sessions.get(c.source)["status"] == "stopped"
    assert {:error, _} = Sessions.peer_context(c.source)
    assert result_prompts(c) == []
  end

  defp settle_runtime(session) do
    Sessions.unsubscribe_agent(session)
    Sessions.subscribe_agent(session)
    Sessions.command(session, %{"type" => "settle"})
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_settled"}}}
  end
end
