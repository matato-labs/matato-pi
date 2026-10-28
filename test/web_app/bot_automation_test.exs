defmodule WebApp.BotAutomationTest do
  use ExUnit.Case, async: false

  import ExUnit.CaptureLog

  alias WebApp.{Agents, Automations, Sessions}
  alias WebApp.Automations.Runner
  alias WebApp.Data.Repo

  setup do
    :sys.replace_state(WebApp.Sessions.Registry, &%{&1 | creation_times: []})

    {:ok, bot} =
      Agents.create(%{
        name: "Automation bot",
        instructions: "Use bot instructions",
        model: "bot-provider/bot-model"
      })

    on_exit(fn ->
      for run <- Sessions.list(), run["agent_id"] == bot.id, do: Sessions.delete(run["id"])

      for automation <- Automations.list(),
          automation.agent_id == bot.id,
          do: Automations.delete(automation.id)

      Repo.delete!(Agents.get(bot.id))
    end)

    %{bot: bot}
  end

  test "persists, validates, and removes optional bot ownership", %{bot: bot} do
    {:ok, automation} = Automations.create(attributes(%{agent_id: bot.id}))
    assert Automations.get(automation.id).agent_id == bot.id
    assert [%{agent_id: id}] = Sessions.automation_groups([], [automation])
    assert id == bot.id

    assert {:error, changeset} = Automations.update(automation.id, %{agent_id: -1})
    assert changeset.errors[:agent_id]
    assert Automations.get(automation.id).agent_id == bot.id

    assert {:ok, free} = Automations.update(automation.id, %{agent_id: nil})
    assert is_nil(free.agent_id)
    Automations.delete(free.id)
  end

  test "scheduled bot work preserves explicit messaging instructions in a fresh profile session",
       %{bot: bot} do
    root = Path.join(System.tmp_dir!(), "bot-automation-#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    command_path = Path.join(root, "prompt.json")
    args_path = Path.join(root, "args.json")
    executable = Path.join(root, "pi")

    File.write!(executable, """
    #!/usr/bin/env python3
    import json, os, sys
    with open(#{inspect(Path.join(root, "context.json"))}, "w") as output:
      json.dump({"profile": os.environ.get("PI_BOT_AGENT_ID")}, output)
    with open(#{inspect(args_path)}, "w") as output:
      json.dump(sys.argv, output)
    session = sys.argv[sys.argv.index("--session") + 1]
    with open(session) as history:
      session_id = json.loads(history.readline())["id"]
    for line in sys.stdin:
      command = json.loads(line)
      if command.get("message") == "Reject this prompt":
        print(json.dumps({"id": command["id"], "type": "response", "success": False, "error": "Bot rejected prompt"}), flush=True)
        continue
      data = {"model": None, "isStreaming": False, "isCompacting": False, "sessionFile": session, "sessionId": session_id} if command["type"] == "get_state" else {"messages": []} if command["type"] == "get_messages" else {"commands": []}
      print(json.dumps({"id": command["id"], "type": "response", "success": True, "data": data}), flush=True)
      if command["type"] == "prompt":
        with open(#{inspect(command_path)}, "w") as output:
          json.dump(command, output)
        print(json.dumps({"type": "agent_start"}), flush=True)
        print(json.dumps({"type": "message_end", "message": {"role": "assistant", "stopReason": "stop", "content": [{"type": "text", "text": "Reviewed open work."}]}}), flush=True)
        print(json.dumps({"type": "agent_settled"}), flush=True)
    """)

    File.chmod!(executable, 0o755)
    old_path = System.fetch_env!("PATH")
    System.put_env("PATH", "#{root}:#{old_path}")

    on_exit(fn ->
      System.put_env("PATH", old_path)
      File.rm_rf!(root)
    end)

    instructions =
      ~s(Find technology news and call messageSend with destination {"connection_id":1,"channel_key":"123","thread_key":"456"}.)

    {:ok, automation} =
      Automations.create(
        attributes(%{agent_id: bot.id, use_skill: true, user_prompt: instructions})
      )

    Runner.run(automation)
    _ = :sys.get_state(WebApp.Sessions.Registry)

    assert %{"type" => "prompt", "message" => ^instructions} =
             command_path |> File.read!() |> Jason.decode!()

    args = args_path |> File.read!() |> Jason.decode!()
    refute "--provider" in args
    assert ["--model", "bot-provider/bot-model"] in Enum.chunk_every(args, 2, 1, :discard)
    refute "automation-model" in args
    assert "Agent Automation bot:\nUse bot instructions" in args
    assert ["--extension", Path.expand("pi-package")] in Enum.chunk_every(args, 2, 1, :discard)
    context = Path.join(root, "context.json") |> File.read!() |> Jason.decode!()
    assert context["profile"] == to_string(bot.id)

    assert [run] = Sessions.automation_runs(Sessions.list(), automation.job_name)
    assert run["agent_id"] == bot.id
    assert run["status"] == "settled"
    assert ["--session", run["session_file"]] in Enum.chunk_every(args, 2, 1, :discard)

    assert %{"type" => "session", "id" => pi_id} =
             run["session_file"] |> File.read!() |> String.trim() |> Jason.decode!()

    assert pi_id == run["pi_session_id"]

    {:ok, rejected} =
      Automations.update(automation.id, %{user_prompt: "Reject this prompt"})

    assert capture_log(fn -> Runner.run(rejected) end) =~ "Bot rejected prompt"
    _ = :sys.get_state(WebApp.Sessions.Registry)

    failed =
      Sessions.list()
      |> Enum.find(&(&1["name"] == automation.job_name and &1["id"] != run["id"]))

    assert failed["status"] == "failed"
    assert failed["id"] != run["id"]
    failed_args = args_path |> File.read!() |> Jason.decode!()
    assert ["--session", failed["session_file"]] in Enum.chunk_every(failed_args, 2, 1, :discard)
    assert failed["session_file"] != run["session_file"]
  end

  test "does not run archived bots as free automations", %{bot: bot} do
    {:ok, automation} = Automations.create(attributes(%{agent_id: bot.id}))
    {:ok, _bot} = Agents.archive(bot)

    assert capture_log(fn -> Runner.run(automation) end) =~ "archived"
    assert Sessions.automation_runs(Sessions.list(), automation.job_name) == []
  end

  defp attributes(overrides) do
    Map.merge(
      %{
        job_name: "bot-job-#{System.unique_integer([:positive])}",
        schedule: "0 9 * * *",
        user_prompt: "Review open work.",
        model: "automation-model",
        thinking_level: "low"
      },
      overrides
    )
  end
end
