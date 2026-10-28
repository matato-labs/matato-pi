defmodule WebApp.Sessions.TurnsTest do
  use ExUnit.Case, async: false

  alias WebApp.{Agents, Sessions}
  alias WebApp.Data.Repo
  alias WebApp.Sessions.{Agent, Registry, Store, Turn, Turns, TurnScanner}

  setup do
    :sys.suspend(TurnScanner)
    root = Path.join(System.tmp_dir!(), "turns#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    pi = Path.join(root, "pi")

    File.write!(pi, """
    #!/usr/bin/env python3
    import json, sys
    for line in sys.stdin:
      c = json.loads(line)
      kind = c['type']
      if kind == 'prompt':
        with open(#{inspect(Path.join(root, "prompts.jsonl"))}, 'a') as output:
          output.write(json.dumps(c) + '\\n')
      data = {'isStreaming': False, 'isCompacting': False} if kind == 'get_state' else {'messages': []} if kind == 'get_messages' else {'commands': []}
      if c.get('message') == 'handled': data = {'disposition': 'handled'}
      if c.get('message') == 'ack_only': data = {'disposition': 'queued'}
      if c.get('message') != 'no_ack':
        print(json.dumps({'type': 'response', 'id': c['id'], 'success': True, 'data': data}), flush=True)
      if kind == 'prompt' and c.get('message') not in ['handled', 'ack_only']:
        print(json.dumps({'type': 'agent_start'}), flush=True)
      if kind == 'end_only':
        print(json.dumps({'type': 'agent_end'}), flush=True)
      if kind == 'finish' or c.get('message') == 'automation_result':
        print(json.dumps({'type': 'message_end', 'message': {'role': 'assistant', 'content': [{'type': 'text', 'text': 'x' * 50000}], 'stopReason': c.get('stopReason', 'stop')}}), flush=True)
        print(json.dumps({'type': 'agent_end'}), flush=True)
        print(json.dumps({'type': 'agent_settled'}), flush=True)
    """)

    File.chmod!(pi, 0o755)
    old_path = System.fetch_env!("PATH")
    old_storage = Application.fetch_env!(:web_app, :automation_storage_path)
    System.put_env("PATH", "#{root}:#{old_path}")
    Application.put_env(:web_app, :automation_storage_path, root)
    :sys.replace_state(WebApp.Sessions.Registry, &%{&1 | creation_times: []})
    {:ok, id} = Sessions.create_general()
    Sessions.subscribe_agent(id)

    on_exit(fn ->
      Sessions.stop(id)
      Store.delete(id)
      :sys.resume(TurnScanner)
      System.put_env("PATH", old_path)
      Application.put_env(:web_app, :automation_storage_path, old_storage)
      File.rm_rf!(root)
    end)

    %{session: id, root: root}
  end

  defp enqueue(session, key, message \\ "work") do
    {:ok, turn} =
      Sessions.enqueue_turn(session, %{"message" => message}, %{key: key, kind: "test"})

    turn
  end

  test "deduplicates persisted sources and rejects conflicting reuse", %{session: session} do
    first = enqueue(session, "dedupe")
    assert enqueue(session, "dedupe") == first

    assert {:error, _} =
             Sessions.enqueue_turn(session, %{"message" => "different"}, %{
               key: "dedupe",
               kind: "test"
             })

    assert Sessions.turn_status(first["id"])["status"] == "queued"
    assert Sessions.turn_status(first["id"])["started_at"] == nil

    assert {:ok, _} =
             Sessions.enqueue_turn(session, %{"message" => "x", "images" => []}, %{
               key: "image",
               kind: "test"
             })
  end

  test "persists images and forwards documented ImageContent to Pi", %{
    session: session,
    root: root
  } do
    image = %{"data" => Base.encode64("image bytes"), "mimeType" => "image/png"}
    input = %{"message" => "", "images" => [image, Map.put(image, "type", "image")]}
    source = %{key: "image-content", kind: "test"}
    assert {:ok, turn} = Sessions.enqueue_turn(session, input, source)
    assert {:ok, ^turn} = Sessions.enqueue_turn(session, input, source)

    for changed <- [
          put_in(input, ["images", Access.at(0), "data"], Base.encode64("different")),
          put_in(input, ["images", Access.at(0), "mimeType"], "image/jpeg")
        ] do
      assert {:error, _} = Sessions.enqueue_turn(session, changed, source)
    end

    TurnScanner.scan()
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_start"}}}

    assert %{"images" => [forwarded, typed]} =
             Path.join(root, "prompts.jsonl") |> File.read!() |> String.trim() |> Jason.decode!()

    assert forwarded == Map.put(image, "type", "image")
    assert typed == forwarded
    assert Repo.get!(Turn, turn["id"]).input == input
    assert %DateTime{} = Repo.get!(Turn, turn["id"]).started_at
    assert is_binary(Sessions.turn_status(turn["id"])["started_at"])
  end

  test "rejects invalid images, extra input fields and payloads at admission", %{session: session} do
    image = %{"type" => "image", "data" => Base.encode64("image"), "mimeType" => "image/png"}

    invalid = [
      %{"message" => "x", "extra" => "invented"},
      %{"message" => "x", "images" => nil},
      %{"message" => "x", "images" => Enum.map(1..5, fn _ -> image end)},
      %{"message" => "x", "images" => [Map.put(image, "data", "not base64")]},
      %{"message" => "x", "images" => [Map.put(image, "data", "")]},
      %{"message" => "x", "images" => [Map.put(image, "data", 1)]},
      %{"message" => "x", "images" => [Map.put(image, "mimeType", "application/pdf")]},
      %{"message" => "x", "images" => [Map.put(image, "type", "file")]},
      %{"message" => "x", "images" => [Map.put(image, "url", "https://example.test")]},
      %{
        "message" => "x",
        "images" => [Map.put(image, "data", String.duplicate("A", 14_000_004))]
      },
      %{
        "message" => "x",
        "images" => List.duplicate(Map.put(image, "data", String.duplicate("A", 7_000_004)), 2)
      },
      %{"message" => String.duplicate("x", 100_001), "images" => [image]}
    ]

    for {input, index} <- Enum.with_index(invalid) do
      key = "invalid-image:#{index}"
      assert {:error, _} = Sessions.enqueue_turn(session, input, %{key: key, kind: "test"})
      assert Sessions.turn_by_source(key) == nil
    end
  end

  for reason <- ~w(error aborted length deferred stop) do
    test "settled outcome preserves full assistant result for #{reason}", %{session: session} do
      reason = unquote(reason)
      turn = enqueue(session, "outcome:#{reason}")
      TurnScanner.scan()
      assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_start"}}}
      Agent.command(session, %{"type" => "finish", "stopReason" => reason})
      assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_settled"}}}
      status = Sessions.turn_status(turn["id"])
      assert status["result"]["stopReason"] == reason
      assert status["status"] == if(reason == "stop", do: "completed", else: "failed")
      assert status["error"] == if(reason == "stop", do: nil, else: reason)
    end
  end

  test "automation result reentry reuses a durable turn and full result", %{root: root} do
    {:ok, bot} = Agents.create(%{name: "Durable automation"})

    on_exit(fn ->
      for session <- Sessions.list_for_agent(bot.id), do: Sessions.delete(session["id"])
      Repo.delete!(bot)
    end)

    task =
      Task.async(fn ->
        Sessions.run_automation_result(
          bot.id,
          "Result job",
          "automation_result",
          "automation-result"
        )
      end)

    # The scanner is suspended in this fixture; preparing through the serialized registry
    # also synchronizes source creation without timing sleeps.
    assert {:ok, turn} =
             Registry.automation_turn(
               bot.id,
               "Result job",
               "automation_result",
               "automation-result"
             )

    TurnScanner.scan()
    assert {:ok, result} = Task.await(task)
    assert result.turn_id == turn["id"]
    assert result.session_id == turn["session_id"]
    assert result.result == Sessions.turn_status(turn["id"])["result"]
    assert byte_size(hd(result.result["content"])["text"]) == 50_000

    assert {:ok, ^result} =
             Sessions.run_automation_result(
               bot.id,
               "Result job",
               "automation_result",
               "automation-result"
             )

    assert {:error, _} =
             Sessions.run_automation_result(
               bot.id,
               "Result job",
               "different",
               "automation-result"
             )

    assert {:error, _} =
             Sessions.run_automation_result(
               nil,
               "Result job",
               "automation_result",
               "automation-result"
             )

    assert {:error, _} =
             Sessions.run_automation_result(bot.id, "Invalid", "", "invalid-automation")

    assert Sessions.turn_by_source("invalid-automation") == nil
    assert Sessions.turn_by_source("automation-result")["source_kind"] == "automation"
    assert length(Sessions.list_for_agent(bot.id)) == 1

    assert length(
             Path.join(root, "prompts.jsonl")
             |> File.read!()
             |> String.split("\n", trim: true)
           ) == 1
  end

  test "failed automation sources return their durable failure without another execution", %{
    root: root
  } do
    assert {:ok, turn} =
             Registry.automation_turn(nil, "Deferred job", "work", "automation-deferred")

    session = turn["session_id"]
    on_exit(fn -> Sessions.delete(session) end)
    Sessions.subscribe_agent(session)
    TurnScanner.scan()
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_start"}}}
    Agent.command(session, %{"type" => "finish", "stopReason" => "deferred"})
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_settled"}}}

    assert {:error, "deferred"} =
             Sessions.run_automation_result(nil, "Deferred job", "work", "automation-deferred")

    assert Sessions.turn_by_source("automation-deferred")["id"] == turn["id"]
    assert Sessions.turn_status(turn["id"])["result"]["stopReason"] == "deferred"

    assert length(
             Path.join(root, "prompts.jsonl")
             |> File.read!()
             |> String.split("\n", trim: true)
           ) == 1
  end

  test "admits one turn, persists full output before capped fanout, then releases queue", %{
    session: session
  } do
    first = enqueue(session, "first")
    second = enqueue(session, "second")
    TurnScanner.scan()
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_start"}}}
    assert Sessions.turn_status(first["id"])["status"] == "running"
    TurnScanner.scan()
    assert Sessions.turn_status(second["id"])["status"] == "queued"
    Agent.command(session, %{"type" => "finish"})
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_settled"}}}

    assert %{"status" => "completed", "result" => %{"content" => [%{"text" => full}]}} =
             Sessions.turn_status(first["id"])

    assert byte_size(full) == 50_000

    assert byte_size(
             List.last(Sessions.snapshot(session).messages)["content"]
             |> hd()
             |> Map.fetch!("text")
           ) < byte_size(full)

    TurnScanner.scan()
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_start"}}}
    assert Sessions.turn_status(second["id"])["status"] == "running"
  end

  test "acceptance and agent_end are not completion; handled is explicit failure", %{
    session: session
  } do
    handled = enqueue(session, "handled", "handled")
    TurnScanner.scan()
    Agent.command(session, %{"type" => "get_state"})

    assert %{"status" => "failed", "response" => %{"data" => %{"disposition" => "handled"}}} =
             Sessions.turn_status(handled["id"])

    turn = enqueue(session, "ordinary")
    TurnScanner.scan()
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_start"}}}
    assert Sessions.turn_status(turn["id"])["result"] == nil
    assert Sessions.turn_status(turn["id"])["status"] == "running"
  end

  test "a queued protocol response and agent_end never masquerade as completed execution", %{
    session: session
  } do
    turn = enqueue(session, "ack-only", "ack_only")
    TurnScanner.scan()
    Agent.command(session, %{"type" => "get_state"})
    assert %{"status" => "waiting", "result" => nil} = Sessions.turn_status(turn["id"])
    Agent.command(session, %{"type" => "end_only"})
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_end"}}}
    assert %{"status" => "waiting", "result" => nil} = Sessions.turn_status(turn["id"])
  end

  test "dispatch timeout is uncertain and reserves admission until explicitly cancelled", %{
    session: session
  } do
    turn = enqueue(session, "timeout", "no_ack")
    next = enqueue(session, "after-timeout")
    TurnScanner.scan()
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_start"}}}
    pid = Agent.whereis(session)

    {request_id, _} =
      Enum.find(:sys.get_state(pid).pending, fn {_, request} -> request.kind == :turn end)

    send(pid, {:command_timeout, request_id})
    Agent.snapshot(session)
    assert %{"status" => "uncertain"} = Sessions.turn_status(turn["id"])
    TurnScanner.scan()
    assert Sessions.turn_status(next["id"])["status"] == "queued"
    assert :ok = Sessions.cancel_turn(turn["id"])
    assert Sessions.turn_status(turn["id"])["status"] == "cancelled"
    assert Agent.whereis(session) == nil
    assert Sessions.turn_status(next["id"])["status"] == "queued"
  end

  test "lost runtime is uncertain, never replayed; cancellation preserves later queued turns", %{
    session: session
  } do
    first = enqueue(session, "lost")
    next = enqueue(session, "after-lost")
    TurnScanner.scan()
    assert_receive {:agent_update, ^session, _, {:event, %{"type" => "agent_start"}}}
    pid = Agent.whereis(session)
    ref = Process.monitor(pid)
    Process.exit(pid, :kill)
    assert_receive {:DOWN, ^ref, :process, ^pid, :killed}
    TurnScanner.scan()
    assert %{"status" => "uncertain"} = Sessions.turn_status(first["id"])
    assert Sessions.turn_status(next["id"])["status"] == "queued"
    assert Agent.whereis(session) == nil
    assert :ok = Sessions.cancel_turn(first["id"])
    assert Sessions.turn_status(first["id"])["status"] == "cancelled"
    assert Sessions.turn_status(next["id"])["status"] == "queued"
    assert :ok = Sessions.cancel_turn(next["id"])
    assert Sessions.turn_status(next["id"])["status"] == "cancelled"
    assert :ok = Turns.recover()
  end
end
