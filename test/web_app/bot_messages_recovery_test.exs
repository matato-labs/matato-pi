defmodule WebApp.BotMessagesRecoveryTest do
  use WebApp.BotMessagesCase, async: false

  test "definitely rejected result retries and consumes only one delivery", c do
    File.write!(Path.join(c.root, "rejectResult"), "reject once")

    {:ok, %{"messages" => [%{"messageId" => id}]}} =
      BotMessages.send_message(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "Answer"
      })

    await_completed(id)
    await_delivery(id, "consumed")
    settle_runtime(c.source)
    WebApp.Sessions.TurnScanner.scan()
    Sessions.command(c.source, %{"type" => "get_state"})
    Delivery.deliver()
    WebApp.Sessions.TurnScanner.scan()
    source = c.source
    assert_receive {:agent_update, ^source, _, {:event, %{"type" => "agent_settled"}}}
    root_id = Repo.get!(Message, id).parent_id

    assert Repo.aggregate(
             from(m in Message,
               where: m.parent_id == ^root_id and m.delivery_status in ["consumed", "uncertain"]
             ),
             :count
           ) == 1

    assert length(result_prompts(c)) == 2
    accepted = File.read!(Path.join(c.root, "accepted_results")) |> String.split("\n", trim: true)
    assert length(accepted) == 1
  end

  test "pending delivery survives recovery and is sent once", c do
    :sys.suspend(Worker)

    try do
      root = recovery_root(c)

      message =
        recovery_leaf(c, root.id,
          status: "completed",
          result: "Recovered answer",
          delivery_status: "pending"
        )

      Delivery.recover_sends()
      assert Repo.get!(Message, message.id).delivery_status == "pending"
      Delivery.deliver()
      assert Repo.get!(Message, message.id).delivery_status == "consumed"
      Delivery.deliver()
      assert result_prompts(c) == []
      settle_runtime(c.source)
      WebApp.Sessions.TurnScanner.scan()
      source = c.source
      assert_receive {:agent_update, ^source, _, {:event, %{"type" => "agent_settled"}}}
      assert length(result_prompts(c)) == 1
    after
      :sys.resume(Worker)
    end
  end

  test "sending delivery becomes uncertain on recovery and is never resent", c do
    :sys.suspend(Worker)

    try do
      root = recovery_root(c)

      message =
        recovery_leaf(c, root.id,
          status: "completed",
          result: "Possibly sent answer",
          delivery_status: "sending"
        )

      before = result_prompts(c)
      Delivery.recover_sends()
      assert Repo.get!(Message, message.id).delivery_status == "uncertain"
      Delivery.deliver()
      Delivery.recover_sends()
      assert Repo.get!(Message, message.id).delivery_status == "uncertain"
      assert result_prompts(c) == before

      assert Repo.aggregate(
               from(m in Message,
                 where: m.parent_id == ^root.id and m.delivery_status in ["consumed", "uncertain"]
               ),
               :count
             ) == 1
    after
      :sys.resume(Worker)
    end
  end

  test "wake limit counts consumed and uncertain reports across the whole tree", c do
    :sys.suspend(Worker)

    try do
      root = recovery_root(c)
      parent = recovery_leaf(c, root.id, status: "waiting")

      for number <- 1..48 do
        recovery_leaf(c, parent.id,
          status: "completed",
          delivery_status: if(rem(number, 2) == 0, do: "consumed", else: "uncertain")
        )
      end

      message =
        recovery_leaf(c, root.id,
          status: "completed",
          result: "Over limit",
          delivery_status: "pending"
        )

      before = result_prompts(c)
      Delivery.deliver()
      assert Repo.get!(Message, message.id).delivery_status == "disabled"
      assert result_prompts(c) == before
    after
      :sys.resume(Worker)
    end
  end

  test "queued and completed work cannot deliver after its source session is deleted", c do
    :sys.suspend(Worker)

    queued_id =
      try do
        root = recovery_root(c)
        queued = recovery_leaf(c, root.id, status: "queued", delivery_status: "pending")

        completed =
          recovery_leaf(c, root.id,
            status: "completed",
            result: "Answer",
            delivery_status: "pending"
          )

        :ok = Sessions.stop(c.source)
        Sessions.delete(c.source)
        assert is_nil(Sessions.get(c.source))
        Delivery.deliver()
        assert Repo.get!(Message, queued.id).delivery_status == "pending"
        assert Repo.get!(Message, completed.id).delivery_status == "disabled"
        assert result_prompts(c) == []
        queued.id
      after
        :sys.resume(Worker)
      end

    send(Worker, :tick)
    await_status(queued_id, "failed")
  end

  test "interrupted continuation with consumed child reports fails rather than waiting forever",
       c do
    :ok = Supervisor.terminate_child(WebApp.Supervisor, Worker)
    root = recovery_root(c)
    parent = recovery_leaf(c, root.id)
    child = recovery_leaf(c, parent.id, status: "completed", delivery_status: "consumed")
    before = commands(c)
    {:ok, _} = Supervisor.restart_child(WebApp.Supervisor, Worker)
    await_status(parent.id, "failed")
    assert Repo.get!(Message, parent.id).result =~ "refusing to resend completed children"
    assert Repo.get!(Message, child.id).status == "completed"
    assert is_nil(Repo.get!(Message, parent.id).session_id)
    assert commands(c) == before
  end

  test "worker-only restart reconnects to live recipient without replaying its prompt", c do
    {:ok, %{"messages" => [%{"messageId" => id}]}} =
      BotMessages.send_message(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    session = Repo.get!(Message, id).session_id
    :ok = Supervisor.terminate_child(WebApp.Supervisor, Worker)
    {:ok, _} = Supervisor.restart_child(WebApp.Supervisor, Worker)
    :sys.get_state(Worker)
    assert Repo.get!(Message, id).status == "running"
    assert Repo.get!(Message, id).session_id == session

    Sessions.command(session, %{
      "type" => "prompt",
      "message" => "Complete the held turn",
      "streamingBehavior" => "followUp"
    })

    await_completed(id)

    assert Enum.count(
             commands(c),
             &String.contains?(
               Map.get(&1, "message", ""),
               "Harness bot message #{id}"
             )
           ) == 1
  end

  test "worker recovery preserves a reply captured before settlement", c do
    {:ok, %{"messages" => [%{"messageId" => id}]}} =
      BotMessages.send_message(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    session = Repo.get!(Message, id).session_id
    Sessions.command(session, %{"type" => "reply", "message" => "Persisted answer"})
    Sessions.command(session, %{"type" => "get_state"})
    :sys.get_state(Worker)
    captured = Repo.get!(Message, id).result
    assert captured =~ "Persisted answer"
    :ok = Supervisor.terminate_child(WebApp.Supervisor, Worker)
    {:ok, _} = Supervisor.restart_child(WebApp.Supervisor, Worker)
    :sys.get_state(Worker)
    assert Repo.get!(Message, id).result == captured
    Sessions.command(session, %{"type" => "settle"})
    await_completed(id)
    assert Repo.get!(Message, id).result == captured
  end

  test "queued standing work replaces a deleted cached destination", c do
    {:ok, deleted} = Sessions.create_general(%{agent_id: c.recipient.id})
    :ok = Sessions.stop(deleted)
    Sessions.delete(deleted)
    :sys.suspend(Worker)

    message =
      try do
        root = recovery_root(c)
        recovery_leaf(c, root.id, status: "queued", session_id: deleted)
      after
        :sys.resume(Worker)
      end

    send(Worker, :tick)
    await_completed(message.id)
    replacement = Repo.get!(Message, message.id).session_id
    refute replacement == deleted
    assert Sessions.get(replacement)
  end

  test "restart fails interrupted and stopped messages without replaying them", c do
    {:ok, stopped} = Sessions.create_general(%{agent_id: c.recipient.id})
    Sessions.subscribe_agent(stopped)
    Sessions.command(stopped, %{"type" => "prompt", "message" => "hold"})
    assert_receive {:agent_update, ^stopped, _, {:event, %{"type" => "agent_start"}}}
    :sys.get_state(WebApp.Sessions.Registry)
    :ok = Sessions.stop(stopped)
    :ok = Supervisor.terminate_child(WebApp.Supervisor, Worker)
    root = recovery_root(c)
    first = recovery_leaf(c, root.id, session_id: stopped, started: true)
    second = recovery_leaf(c, root.id)
    before = commands(c)
    {:ok, _} = Supervisor.restart_child(WebApp.Supervisor, Worker)
    await_status(first.id, "failed")
    await_status(second.id, "failed")

    for message <- [first, second] do
      failed = Repo.get!(Message, message.id)
      assert failed.session_id == message.session_id
      assert failed.result =~ "automatic replay is disabled"
    end

    assert commands(c) == before
    assert {:error, _} = Sessions.peer_context(stopped)
    assert Sessions.get(stopped)["status"] == "stopped"
  end

  defp settle_runtime(session) do
    Sessions.unsubscribe_agent(session)
    Sessions.subscribe_agent(session)
    Sessions.command(session, %{"type" => "settle"})
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_settled"}}}
  end
end
