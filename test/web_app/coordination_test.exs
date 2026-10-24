defmodule WebApp.CoordinationTest do
  use ExUnit.Case, async: false
  import Ecto.Query
  alias WebApp.{Agents, Coordination, Sessions}
  alias WebApp.Coordination.{Assignment, Event, Inbox, Thread, Worker}
  alias WebApp.Data.Repo

  setup do
    :sys.replace_state(WebApp.Sessions.Registry, &%{&1 | creation_times: []})
    root = Path.join(System.tmp_dir!(), "coordination#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    executable = Path.join(root, "pi")

    File.write!(executable, """
    #!/usr/bin/env python3
    import json, os, sys
    session = sys.argv[sys.argv.index('--session') + 1] if '--session' in sys.argv else None
    for line in sys.stdin:
      c = json.loads(line)
      with open(#{inspect(Path.join(root, "commands"))}, 'a') as log:
        log.write(json.dumps(c) + '\\n')
      kind = c['type']
      if 'Harness coordination result' in c.get('message', '') and os.path.exists(#{inspect(Path.join(root, "rejectResult"))}):
        os.remove(#{inspect(Path.join(root, "rejectResult"))})
        print(json.dumps({'id': c['id'], 'type': 'response', 'command': kind, 'success': False, 'error': 'Prompt rate limit exceeded'}), flush=True)
        continue
      data = {'model': None, 'isStreaming': False, 'isCompacting': False, 'sessionFile': session, 'sessionId': 'fake'} if kind == 'get_state' else {'messages': []} if kind == 'get_messages' else {'commands': []}
      data = {'disposition': 'handled'} if 'HANDLED' in c.get('message', '') else data
      print(json.dumps({'id': c['id'], 'type': 'response', 'command': kind, 'success': True, 'data': data}), flush=True)
      if kind in ['prompt', 'follow_up'] and 'HANDLED' not in c.get('message', ''):
        print(json.dumps({'type': 'agent_start'}), flush=True)
        if c.get('message') != 'hold' and 'KEEP_RUNNING' not in c.get('message', ''):
          if 'NO_OUTPUT' not in c.get('message', ''):
            print(json.dumps({'type': 'message_end', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'specialist answer'}], 'stopReason': 'error' if 'PROVIDER_ERROR' in c.get('message', '') else 'stop'}}), flush=True)
          print(json.dumps({'type': 'agent_end'}), flush=True)
          print(json.dumps({'type': 'agent_settled'}), flush=True)
    """)

    File.chmod!(executable, 0o755)
    old_path = System.fetch_env!("PATH")
    old_storage = Application.fetch_env!(:web_app, :automation_storage_path)
    old_sessions = Application.fetch_env!(:web_app, :session_dir)
    System.put_env("PATH", "#{root}:#{old_path}")
    Application.put_env(:web_app, :automation_storage_path, root)
    Application.put_env(:web_app, :session_dir, root)
    {:ok, sender} = Agents.create(%{name: "Sender#{System.unique_integer([:positive])}"})
    {:ok, recipient} = Agents.create(%{name: "Recipient#{System.unique_integer([:positive])}"})
    {:ok, source} = Sessions.create_general(%{agent_id: sender.id})
    Sessions.subscribe_agent(source)
    Sessions.command(source, %{"type" => "prompt", "message" => "hold"})
    assert_receive {:agent_update, ^source, _, {:event, %{"type" => "agent_start"}}}

    on_exit(fn ->
      for a <- Repo.all(Assignment), a.source_agent_id in [sender.id, recipient.id] do
        Repo.delete_all(from(i in Inbox, where: i.assignment_id == ^a.id))
        Repo.delete_all(from(e in Event, where: e.assignment_id == ^a.id))
        Repo.delete!(a)
      end

      Repo.delete_all(from(t in Thread, where: t.recipient_id in ^[sender.id, recipient.id]))

      for bot <- [sender, recipient] do
        for session <- Sessions.list_for_agent(bot.id) do
          Sessions.stop(session["id"])
          Sessions.delete(session["id"])
        end

        Repo.delete!(bot)
      end

      System.put_env("PATH", old_path)
      Application.put_env(:web_app, :automation_storage_path, old_storage)
      Application.put_env(:web_app, :session_dir, old_sessions)
      File.rm_rf!(root)
    end)

    %{source: source, sender: sender, recipient: recipient, root: root}
  end

  test "validates unsupported host features and never admits partial invalid batches", c do
    assert {:error, _} =
             Coordination.coordinate(c.source, %{
               "bot_ids" => [to_string(c.recipient.id)],
               "message" => "x",
               "group_id" => 1
             })

    assert {:error, _} =
             Coordination.coordinate(c.source, %{
               "bot_ids" => [to_string(c.sender.id)],
               "message" => "x"
             })

    assert {:error, _} =
             Coordination.coordinate(c.source, %{
               "bot_ids" => [to_string(c.recipient.id), "missing"],
               "message" => "x"
             })

    refute Repo.exists?(from(a in Assignment, where: a.source_session_id == ^c.source))
  end

  test "executes recipient, persists receipt/events/inbox and automatically follows up running parent",
       c do
    params = %{
      "bot_ids" => [to_string(c.recipient.id)],
      "message" => "Answer a question",
      "consult" => true
    }

    assert {:ok, %{"assignments" => [%{"requestId" => id, "outcome" => "queued"}]}} =
             Coordination.coordinate(c.source, params)

    assert {:ok, %{"assignments" => [%{"requestId" => ^id}]}} =
             Coordination.coordinate(c.source, params)

    assert_receive {:agent_update, _, _, {:event, %{"type" => "message_end"}}}, 6000
    :sys.get_state(Worker)
    a = Repo.get!(Assignment, id)
    assert a.status == "completed"
    assert a.attempts == 1
    assert a.result =~ "specialist answer"
    assert Repo.exists?(from(e in Event, where: e.assignment_id == ^id and e.kind == "dispatch"))

    assert Repo.exists?(
             from(i in Inbox, where: i.assignment_id == ^id and i.status == "consumed")
           )

    assert {:ok, %{"assignments" => [%{"outcome" => "completed"}]}} =
             Coordination.status(c.source, %{"id" => id})

    assert {:ok, %{"threads" => threads}} = Coordination.list_threads(c.source)
    assert Enum.any?(threads, &(&1["id"] == a.session_id))
  end

  test "reply none executes but does not create a result wake", c do
    assert {:ok, %{"assignments" => [%{"requestId" => id}]}} =
             Coordination.coordinate(c.source, %{
               "bot_ids" => [to_string(c.recipient.id)],
               "message" => "One way",
               "reply" => "none"
             })

    await_completed(id)
    refute Repo.exists?(from(i in Inbox, where: i.assignment_id == ^id))
  end

  test "standing mapping is reused for rework and new requests get independent histories", c do
    base = %{
      "bot_ids" => [to_string(c.recipient.id)],
      "message" => "First pass",
      "reply" => "none"
    }

    {:ok, %{"assignments" => [%{"requestId" => first}]}} = Coordination.coordinate(c.source, base)
    await_completed(first)
    first_session = Repo.get!(Assignment, first).session_id
    assert {:error, _} = Coordination.coordinate(c.source, %{base | "message" => "Another pass"})

    {:ok, %{"assignments" => [%{"requestId" => second}]}} =
      Coordination.coordinate(c.source, Map.put(base, "rework", true))

    await_completed(second)
    assert Repo.get!(Assignment, second).session_id == first_session

    {:ok, %{"assignments" => [%{"requestId" => third}]}} =
      Coordination.coordinate(c.source, Map.merge(base, %{"rework" => true, "thread" => "new"}))

    await_completed(third)
    refute Repo.get!(Assignment, third).session_id == first_session
  end

  test "nested parent is the dispatched assignment and cannot target its ancestor", c do
    {:ok, %{"assignments" => [%{"requestId" => id}]}} =
      Coordination.coordinate(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    session = Repo.get!(Assignment, id).session_id

    assert {:error, reason} =
             Coordination.coordinate(session, %{
               "bot_ids" => [to_string(c.sender.id)],
               "message" => "Do not cycle"
             })

    assert reason =~ "ancestor"
    {:ok, third} = Agents.create(%{name: "Third#{System.unique_integer([:positive])}"})

    on_exit(fn ->
      for s <- Sessions.list_for_agent(third.id) do
        Sessions.stop(s["id"])
        Sessions.delete(s["id"])
      end

      Repo.delete!(third)
    end)

    {:ok, %{"assignments" => [%{"requestId" => child}]}} =
      Coordination.coordinate(session, %{
        "bot_ids" => [to_string(third.id)],
        "message" => "Nested answer"
      })

    assert Repo.get!(Assignment, child).parent_id == id
    assert Repo.get!(Assignment, child).depth == 2
    await_completed(child)
    await_completed(id)
  end

  test "standing work cannot reuse an earlier answer when a new turn has no assistant output",
       c do
    base = %{
      "bot_ids" => [to_string(c.recipient.id)],
      "message" => "First answer",
      "reply" => "none"
    }

    {:ok, %{"assignments" => [%{"requestId" => first}]}} = Coordination.coordinate(c.source, base)
    await_completed(first)

    {:ok, %{"assignments" => [%{"requestId" => second}]}} =
      Coordination.coordinate(
        c.source,
        Map.merge(base, %{"message" => "NO_OUTPUT", "rework" => true})
      )

    await_status(second, "failed")
    assert Repo.get!(Assignment, second).session_id == Repo.get!(Assignment, first).session_id

    assert Repo.get!(Assignment, second).result ==
             "Recipient ended its turn without assistant output"
  end

  test "streamed runtime activity refreshes the tree watchdog without completing work", c do
    {:ok, %{"assignments" => [%{"requestId" => id}]}} =
      Coordination.coordinate(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    assignment = Repo.get!(Assignment, id)
    old = DateTime.add(DateTime.utc_now(), -300, :second)

    :sys.replace_state(Worker, fn state ->
      Repo.update_all(from(a in Assignment, where: a.root_id == ^assignment.root_id),
        set: [updated_at: old]
      )

      {:noreply, updated} =
        Worker.handle_info(
          {:agent_update, assignment.session_id, 1000,
           {:event, %{"type" => "tool_execution_update"}}},
          state
        )

      updated
    end)

    assert DateTime.diff(Repo.get!(Assignment, id).updated_at, old) >= 299
    send(Worker, :tick)
    :sys.get_state(Worker)
    assert Repo.get!(Assignment, id).status == "running"
  end

  test "provider errors and extension-handled prompts are explicit failures", c do
    for brief <- ["HANDLED", "PROVIDER_ERROR"] do
      {:ok, %{"assignments" => [%{"requestId" => id}]}} =
        Coordination.coordinate(c.source, %{
          "bot_ids" => [to_string(c.recipient.id)],
          "message" => brief,
          "reply" => "none"
        })

      await_status(id, "failed")
      refute Repo.exists?(from(i in Inbox, where: i.assignment_id == ^id))
    end
  end

  test "owed child reports prevent early parent settlement and resume only after consumption",
       c do
    {:ok, %{"assignments" => [%{"requestId" => id}]}} =
      Coordination.coordinate(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    parent = Repo.get!(Assignment, id)

    child =
      Repo.insert!(%Assignment{
        id: Ecto.UUID.generate(),
        root_id: parent.root_id,
        parent_id: id,
        source_session_id: parent.session_id,
        source_agent_id: c.recipient.id,
        recipient_id: c.sender.id,
        generation: "fixture",
        brief: "Already completed child",
        status: "completed",
        depth: 2,
        options: %{"reply" => "resume"},
        result: "Child answer"
      })

    Repo.insert!(%Inbox{
      assignment_id: child.id,
      source_session_id: parent.session_id,
      payload: Coordination.receipt(child),
      status: "pending"
    })

    send(Worker, {:agent_update, parent.session_id, 1000, {:event, %{"type" => "agent_settled"}}})
    :sys.get_state(Worker)
    assert Repo.get!(Assignment, id).status == "waiting"
    await_completed(id)

    events =
      Repo.all(from(e in Event, where: e.assignment_id == ^id, order_by: e.id, select: e.kind))

    assert Enum.find_index(events, &(&1 == "waiting_for_children")) <
             Enum.find_index(events, &(&1 == "resumed"))

    assert Enum.find_index(events, &(&1 == "resumed")) <
             Enum.find_index(events, &(&1 == "completed"))
  end

  test "a teammate result never reopens an explicitly stopped sender", c do
    {:ok, %{"assignments" => [%{"requestId" => id}]}} =
      Coordination.coordinate(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING"
      })

    await_running(id)
    session = Repo.get!(Assignment, id).session_id
    :ok = Sessions.stop(c.source)

    Sessions.command(session, %{
      "type" => "prompt",
      "message" => "Complete the held turn",
      "streamingBehavior" => "followUp"
    })

    await_completed(id)
    await_inbox(id, "cancelled")
    assert Sessions.get(c.source)["status"] == "stopped"
    assert {:error, _} = Sessions.peer_context(c.source)
  end

  defp await_inbox(id, status, attempts \\ 100)
  defp await_inbox(_, _, 0), do: flunk("inbox did not reach expected status")

  defp await_inbox(id, status, attempts) do
    inbox = Repo.one(from(i in Inbox, where: i.assignment_id == ^id))

    if inbox && inbox.status == status do
      :ok
    else
      receive do
      after
        50 -> await_inbox(id, status, attempts - 1)
      end
    end
  end

  test "definitely rejected result prompt retries without spending two wakes", c do
    File.write!(Path.join(c.root, "rejectResult"), "reject once")

    {:ok, %{"assignments" => [%{"requestId" => id}]}} =
      Coordination.coordinate(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "Answer"
      })

    await_completed(id)
    await_inbox(id, "consumed")
    root = Repo.get!(Assignment, Repo.get!(Assignment, id).root_id)
    assert root.wakes == 1

    assert Repo.aggregate(
             from(e in Event, where: e.assignment_id == ^root.id and e.kind == "result_wake"),
             :count
           ) == 1

    commands =
      File.read!(Path.join(c.root, "commands"))
      |> String.split("\n", trim: true)
      |> Enum.map(&Jason.decode!/1)

    assert Enum.count(
             commands,
             &String.contains?(Map.get(&1, "message", ""), "Harness coordination result")
           ) == 2
  end

  test "interrupted continuation with consumed child reports fails rather than waiting forever",
       c do
    :ok = Supervisor.terminate_child(WebApp.Supervisor, Worker)
    root_id = Ecto.UUID.generate()

    Repo.insert!(%Assignment{
      id: root_id,
      root_id: root_id,
      source_session_id: c.source,
      source_agent_id: c.sender.id,
      recipient_id: c.sender.id,
      generation: "recovery",
      brief: "",
      status: "running",
      depth: 0
    })

    parent = recovery_leaf(c, root_id, 1)

    child =
      recovery_leaf(c, root_id, 1)
      |> Ecto.Changeset.change(parent_id: parent.id, status: "completed", depth: 2)
      |> Repo.update!()

    Repo.insert!(%Inbox{
      assignment_id: child.id,
      source_session_id: c.source,
      payload: Coordination.receipt(child),
      status: "consumed"
    })

    {:ok, _} = Supervisor.restart_child(WebApp.Supervisor, Worker)
    await_status(parent.id, "failed")
    assert Repo.get!(Assignment, parent.id).attempts == 1
    assert Repo.get!(Assignment, parent.id).result =~ "refusing to resend completed children"
    assert Repo.get!(Assignment, child.id).status == "completed"
  end

  test "worker-only restart reconnects to live recipient without replaying its prompt", c do
    {:ok, %{"assignments" => [%{"requestId" => id}]}} =
      Coordination.coordinate(c.source, %{
        "bot_ids" => [to_string(c.recipient.id)],
        "message" => "KEEP_RUNNING",
        "reply" => "none"
      })

    await_running(id)
    session = Repo.get!(Assignment, id).session_id
    :ok = Supervisor.terminate_child(WebApp.Supervisor, Worker)
    {:ok, _} = Supervisor.restart_child(WebApp.Supervisor, Worker)
    :sys.get_state(Worker)
    assert Repo.get!(Assignment, id).status == "running"
    assert Repo.get!(Assignment, id).attempts == 1

    Sessions.command(session, %{
      "type" => "prompt",
      "message" => "Complete the held turn",
      "streamingBehavior" => "followUp"
    })

    await_completed(id)
    assert Repo.get!(Assignment, id).attempts == 1

    prompts =
      File.read!(Path.join(c.root, "commands"))
      |> String.split("\n", trim: true)
      |> Enum.map(&Jason.decode!/1)

    assert Enum.count(
             prompts,
             &String.contains?(
               Map.get(&1, "message", ""),
               "Harness coordination assignment #{id}"
             )
           ) == 1
  end

  test "restart reruns an interrupted leaf once and fails a twice-interrupted leaf", c do
    :ok = Supervisor.terminate_child(WebApp.Supervisor, Worker)

    on_exit(fn ->
      unless Process.whereis(Worker), do: Supervisor.restart_child(WebApp.Supervisor, Worker)
    end)

    root_id = Ecto.UUID.generate()

    Repo.insert!(%Assignment{
      id: root_id,
      root_id: root_id,
      source_session_id: c.source,
      source_agent_id: c.sender.id,
      recipient_id: c.sender.id,
      generation: "recovery",
      brief: "",
      status: "running",
      depth: 0
    })

    first = recovery_leaf(c, root_id, 1)
    second = recovery_leaf(c, root_id, 2)
    {:ok, _} = Supervisor.restart_child(WebApp.Supervisor, Worker)
    await_completed(first.id)
    await_status(second.id, "failed")
    assert Repo.get!(Assignment, first.id).attempts == 2
    assert Repo.get!(Assignment, second.id).result =~ "Interrupted twice"
  end

  defp recovery_leaf(c, root_id, attempts) do
    Repo.insert!(%Assignment{
      id: Ecto.UUID.generate(),
      root_id: root_id,
      parent_id: root_id,
      source_session_id: c.source,
      source_agent_id: c.sender.id,
      recipient_id: c.recipient.id,
      generation: "recovery",
      brief: "Recovered leaf",
      status: "running",
      depth: 1,
      attempts: attempts,
      options: %{"reply" => "none", "thread" => "standing"}
    })
  end

  defp await_status(id, status, attempts \\ 100)
  defp await_status(_, _, 0), do: flunk("assignment did not reach expected status")

  defp await_status(id, status, attempts) do
    if Repo.get!(Assignment, id).status == status do
      :ok
    else
      receive do
      after
        50 -> await_status(id, status, attempts - 1)
      end
    end
  end

  defp await_running(id, attempts \\ 100)
  defp await_running(_, 0), do: flunk("assignment did not run")

  defp await_running(id, attempts) do
    if Repo.get!(Assignment, id).started do
      :ok
    else
      receive do
      after
        50 -> await_running(id, attempts - 1)
      end
    end
  end

  defp await_completed(id, attempts \\ 100)
  defp await_completed(_, 0), do: flunk("assignment did not finish")

  defp await_completed(id, attempts) do
    if Repo.get!(Assignment, id).status == "completed" do
      :ok
    else
      receive do
      after
        50 -> await_completed(id, attempts - 1)
      end
    end
  end
end
