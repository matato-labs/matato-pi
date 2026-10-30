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
        name: "Automation bot #{System.unique_integer([:positive])}",
        instructions: "Use bot instructions",
        model: "bot-provider/bot-model"
      })

    on_exit(fn ->
      for automation <- Automations.list(),
          automation.agent_id == bot.id,
          do: Automations.delete(automation.id)

      for run <- Sessions.list(), run["agent_id"] == bot.id, do: Sessions.delete(run["id"])

      Repo.delete!(Agents.get(bot.id))
    end)

    %{bot: bot}
  end

  test "requires bot ownership and preserves the assigned bot and session", %{bot: bot} do
    for overrides <- [%{}, %{agent_id: nil}, %{agent_id: -1}] do
      assert {:error, changeset} = Automations.create(attributes(overrides))
      assert changeset.errors[:agent_id]
    end

    {:ok, automation} = Automations.create(attributes(%{agent_id: bot.id}))
    assert Automations.get(automation.id).agent_id == bot.id
    assert [%{agent_id: id}] = Sessions.automation_groups([], [automation])
    assert id == bot.id

    assert {:error, changeset} = Automations.update(automation.id, %{agent_id: -1})
    assert changeset.errors[:agent_id]
    assert Automations.get(automation.id).agent_id == bot.id

    {:ok, other} = Agents.create(%{name: "Other automation bot"})
    on_exit(fn -> Repo.delete!(other) end)

    for owner <- [nil, other.id] do
      assert {:error, changeset} = Automations.update(automation.id, %{agent_id: owner})
      assert changeset.errors[:agent_id]
    end

    session_id = automation.session_id
    assert is_binary(session_id)

    assert {:ok, updated} =
             Automations.update(automation.id, %{
               session_id: Ecto.UUID.generate(),
               job_name: "Renamed job"
             })

    assert updated.session_id == session_id
    assert updated.agent_id == bot.id
    assert Sessions.get(session_id)["agent_id"] == bot.id

    assert {:error, "Delete the automation before deleting its session"} =
             Sessions.delete(session_id)

    assert Automations.get(automation.id).session_id == session_id
  end

  test "scheduled bot work reuses its session across success, failure and runtime restart",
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
      Automations.create(attributes(%{agent_id: bot.id, user_prompt: instructions}))

    session_id = automation.session_id

    assert %{"status" => "idle", "source" => "automation", "session_file" => nil} =
             Sessions.get(session_id)

    assert WebApp.Sessions.Agent.whereis(session_id) == nil
    refute File.exists?(args_path)

    File.ln_s!(System.find_executable("readlink"), Path.join(root, "readlink"))
    File.rename!(executable, executable <> ".unavailable")
    System.put_env("PATH", root)
    assert {:error, _} = Sessions.open(session_id)
    assert %{"session_file" => nil, "pi_session_id" => nil} = Sessions.get(session_id)
    File.rename!(executable <> ".unavailable", executable)
    System.put_env("PATH", "#{root}:#{old_path}")

    Runner.run(automation)
    _ = :sys.get_state(WebApp.Sessions.Registry)

    assert %{"type" => "prompt", "message" => ^instructions} =
             command_path |> File.read!() |> Jason.decode!()

    args = args_path |> File.read!() |> Jason.decode!()
    refute "--provider" in args
    assert ["--model", "bot-provider/bot-model"] in Enum.chunk_every(args, 2, 1, :discard)
    refute "automation-model" in args
    assert "Agent #{bot.name}:\nUse bot instructions" in args
    assert ["--extension", Path.expand("pi-package")] in Enum.chunk_every(args, 2, 1, :discard)
    context = Path.join(root, "context.json") |> File.read!() |> Jason.decode!()
    assert context["profile"] == to_string(bot.id)

    assert [run] = Sessions.list_for_agent(bot.id)
    assert run["id"] == session_id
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

    assert %{"status" => "failed", "id" => ^session_id} = Sessions.get(session_id)
    assert Sessions.get(session_id)["session_file"] == run["session_file"]

    {:ok, recovered} = Automations.update(automation.id, %{user_prompt: instructions})
    Runner.run(recovered)
    _ = :sys.get_state(WebApp.Sessions.Registry)
    assert Sessions.get(session_id)["status"] == "settled"

    Sessions.stop(session_id)
    assert WebApp.Sessions.Agent.whereis(session_id) == nil
    Runner.run(Automations.get(automation.id))
    _ = :sys.get_state(WebApp.Sessions.Registry)

    assert [%{"id" => ^session_id, "status" => "settled"} = restarted] =
             Sessions.list_for_agent(bot.id)

    assert restarted["session_file"] == run["session_file"]
    assert restarted["pi_session_id"] == pi_id
    restarted_args = args_path |> File.read!() |> Jason.decode!()
    assert ["--session", run["session_file"]] in Enum.chunk_every(restarted_args, 2, 1, :discard)
  end

  test "creates idle metadata for archived bots but does not run them", %{bot: bot} do
    {:ok, _bot} = Agents.archive(bot)
    {:ok, automation} = Automations.create(attributes(%{agent_id: bot.id}))

    assert capture_log(fn -> Runner.run(automation) end) =~ "archived"

    assert [%{"status" => "idle", "session_file" => nil} = session] =
             Sessions.list_for_agent(bot.id)

    assert session["id"] == automation.session_id
    assert session["agent_id"] == bot.id
    assert WebApp.Sessions.Agent.whereis(automation.session_id) == nil
  end

  defp attributes(overrides) do
    Map.merge(
      %{
        job_name: "bot-job-#{System.unique_integer([:positive])}",
        schedule: "0 9 * * *",
        user_prompt: "Review open work."
      },
      overrides
    )
  end
end
