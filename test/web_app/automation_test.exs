defmodule WebApp.AutomationsTest do
  use ExUnit.Case, async: false

  import ExUnit.CaptureLog
  import WebApp.AutomationFixtures

  alias WebApp.Automations
  alias WebApp.Automations.{Record, Runner, Scheduler}
  alias WebApp.Sessions.{Catalog, Registry, Store}

  setup do
    :ok = clear_automations()
    sync_subscription()
    :ok
  end

  test "returns records from persistence APIs" do
    automation = automation_fixture(%{job_name: "stored", can_overlap: true})

    assert %Record{job_name: "stored", can_overlap: true} = automation
    assert [^automation] = Automations.list()
    assert Automations.get(automation.id) == automation

    assert {:ok, %Record{enabled: false} = updated} =
             Automations.update(automation.id, %{enabled: false})

    assert Automations.get(automation.id) == updated
    assert {:ok, %Record{id: id, enabled: false}} = Automations.delete(automation.id)
    assert id == automation.id
    assert Automations.get(automation.id) == nil
    assert {:error, :not_found} = Automations.update(automation.id, %{enabled: true})
    assert {:error, :not_found} = Automations.delete(automation.id)
  end

  test "rejects duplicate job names without changing existing automations" do
    existing = automation_fixture(%{job_name: "duplicate"})
    other = automation_fixture(%{job_name: "other"})

    assert {:error, changeset} =
             Automations.create(%{
               job_name: "duplicate",
               schedule: "*/5 * * * *",
               user_prompt: "Run"
             })

    assert {"has already been taken", _} = changeset.errors[:job_name]

    assert {:error, changeset} =
             Automations.update(other.id, %{job_name: "duplicate", user_prompt: "Changed"})

    assert {"has already been taken", _} = changeset.errors[:job_name]
    assert Automations.list() == [existing, other]
  end

  test "rejects invalid schedules even when disabled without persisting partial changes" do
    existing = automation_fixture()

    assert {:error, changeset} =
             Automations.create(%{
               job_name: "invalid",
               enabled: false,
               schedule: "invalid",
               user_prompt: "Run"
             })

    assert {"is invalid", _} = changeset.errors[:schedule]

    assert {:error, changeset} =
             Automations.update(existing.id, %{
               enabled: false,
               schedule: "invalid",
               user_prompt: "Changed"
             })

    assert {"is invalid", _} = changeset.errors[:schedule]
    assert Automations.list() == [existing]
  end

  test "passes explicit messaging instructions to a standalone automation without a binding" do
    job_name = "automation-#{System.unique_integer([:positive])}"
    pi_dir = Path.join(System.tmp_dir!(), "pi-#{System.unique_integer([:positive])}")
    pi_path = Path.join(pi_dir, "pi")
    prompt_path = temp_path()
    mix_env_path = temp_path()
    args_path = temp_path()
    File.mkdir_p!(pi_dir)

    File.write!(
      pi_path,
      "#!/bin/sh\nprintf '%s\\n' \"$@\" > #{args_path}\nIFS= read -r line\nprintf '%s' \"$line\" > #{prompt_path}\nprintf '%s' \"${MIX_ENV-unset}\" > #{mix_env_path}\nprintf '{\"type\":\"agent_settled\"}\\n'\n"
    )

    File.chmod!(pi_path, 0o755)
    original_path = System.get_env("PATH")
    original_mix_env = System.fetch_env("MIX_ENV")
    System.put_env(%{"PATH" => "#{pi_dir}:#{original_path}", "MIX_ENV" => "prod"})

    on_exit(fn ->
      System.put_env("PATH", original_path)
      restore_mix_env(original_mix_env)
      File.rm(prompt_path)
      File.rm(mix_env_path)
      File.rm(args_path)
      File.rm_rf!(pi_dir)
    end)

    instructions =
      ~s(Find technology news and call messageSend with destination {"connection_id":1,"channel_key":"-100123","thread_key":"7"}.)

    Runner.run(%{
      automation(job_name, "* * * * *")
      | use_skill: false,
        user_prompt: instructions
    })

    prompt = File.read!(prompt_path) |> Jason.decode!()
    assert File.read!(mix_env_path) == "unset"
    assert prompt["message"] == instructions
    refute prompt["message"] =~ "/skill:"
    args = args_path |> File.read!() |> String.split("\n", trim: true)

    for flag <- ~w(--session --session-id --no-extensions --no-tools) do
      refute flag in args
    end
  end

  test "registers monitored automation work while it is running" do
    job_name = "automation-#{System.unique_integer([:positive])}"
    pi_dir = Path.join(System.tmp_dir!(), "pi-#{System.unique_integer([:positive])}")
    pi_path = Path.join(pi_dir, "pi")
    gate_path = temp_path()
    args_path = temp_path()
    File.mkdir_p!(pi_dir)

    File.write!(
      pi_path,
      "#!/bin/sh\nprintf '%s\\n' \"$@\" > #{args_path}\nwhile [ ! -e #{gate_path} ]; do sleep 0.01; done\nprintf '{\"type\":\"agent_settled\"}\\n'\n"
    )

    File.chmod!(pi_path, 0o755)
    original_path = System.get_env("PATH")
    System.put_env("PATH", "#{pi_dir}:#{original_path}")
    Registry.subscribe()

    on_exit(fn ->
      File.write!(gate_path, "")
      System.put_env("PATH", original_path)
      File.rm(gate_path)
      File.rm(args_path)
      File.rm_rf!(pi_dir)

      Store.list()
      |> Enum.filter(&(&1["name"] == job_name and &1["source"] == "automation"))
      |> Enum.each(&Store.delete(&1["id"]))
    end)

    task =
      Task.async(fn ->
        Runner.run(%{
          automation(job_name, "* * * * *")
          | use_skill: false,
            monitor: true
        })
      end)

    assert_receive :changed

    assert [%{sessions: [%{id: id, status: "working", title: ^job_name}]}] =
             Catalog.automation_groups(Registry.list(), [
               %{id: 1, job_name: job_name, enabled: true, monitor: true}
             ])

    assert %{"pi_session_id" => ^id, "session_file" => session_file} = metadata = Store.get(id)
    refute Map.has_key?(metadata, "project")
    refute Map.has_key?(metadata, "relative_project")
    working_directory = Store.config_root!()
    assert String.ends_with?(session_file, "/sessions/automations/#{id}.jsonl")

    assert %{"id" => ^id, "type" => "session", "cwd" => ^working_directory} =
             session_file |> File.read!() |> Jason.decode!()

    File.write!(gate_path, "")
    Task.await(task)
    assert File.read!(args_path) =~ "--session\n#{session_file}\n"
    _ = :sys.get_state(Registry)
    assert_receive :changed
    assert %{"status" => "settled"} = Store.get(id)
  end

  test "marks monitored automations as failed when Pi returns an error" do
    job_name = "automation-#{System.unique_integer([:positive])}"
    pi_dir = Path.join(System.tmp_dir!(), "pi-#{System.unique_integer([:positive])}")
    pi_path = Path.join(pi_dir, "pi")
    File.mkdir_p!(pi_dir)

    File.write!(
      pi_path,
      "#!/bin/sh\nIFS= read -r line\nprintf '{\"type\":\"response\",\"success\":false,\"error\":\"failed\"}\\n'\n"
    )

    File.chmod!(pi_path, 0o755)
    original_path = System.get_env("PATH")
    System.put_env("PATH", "#{pi_dir}:#{original_path}")

    on_exit(fn ->
      System.put_env("PATH", original_path)
      File.rm_rf!(pi_dir)

      Store.list()
      |> Enum.filter(&(&1["name"] == job_name and &1["source"] == "automation"))
      |> Enum.each(&Store.delete(&1["id"]))
    end)

    Runner.run(%{automation(job_name, "* * * * *") | use_skill: false, monitor: true})
    _ = :sys.get_state(Registry)

    assert %{"status" => "failed"} =
             Store.list()
             |> Enum.find(&(&1["name"] == job_name and &1["source"] == "automation"))
  end

  test "does not persist monitored failures before Pi starts" do
    job_name = "missing-#{System.unique_integer([:positive])}"

    Runner.run(%{automation(job_name, "* * * * *") | monitor: true})
    _ = :sys.get_state(Registry)

    refute Enum.any?(Store.list(), &(&1["name"] == job_name and &1["source"] == "automation"))
  end

  test "logs the failed automation and reason" do
    job_name = "missing-#{System.unique_integer([:positive])}"

    log = capture_log(fn -> Runner.run(automation(job_name, "* * * * *")) end)

    assert log =~ "Automation failed: #{job_name}. Reason: Skill not found: #{job_name}"
  end

  test "validates every schedule before atomically replacing enabled jobs" do
    previous = automation_fixture(%{job_name: "previous", schedule: "*/5 * * * * *"})
    invalid_disabled = %{automation("disabled", "not a cron expression") | enabled: false}

    sync_subscription()
    assert Automations.get(previous.id) == previous

    assert {:error, "Invalid schedule for disabled: " <> _reason} =
             Scheduler.replace([automation("next", "* * * * * *"), invalid_disabled])

    assert [{_, job}] = Scheduler.jobs()
    assert {Runner, :run, [%{job_name: "previous"}]} = job.task
  end

  test "replaces schedules with enabled automations only" do
    disabled = %{automation("disabled", "* * * * *") | enabled: false}

    assert :ok = Scheduler.replace([automation("enabled", "* * * * *"), disabled])

    assert [{_, %{task: {Runner, :run, [%{job_name: "enabled"}]}}}] =
             Scheduler.jobs()
  end

  test "uses the seconds parser and overlap setting" do
    automation = %{automation("seconds", "*/5 * * * * *") | can_overlap: true}
    assert :ok = Scheduler.replace([automation])

    assert [{_, job}] = Scheduler.jobs()
    assert inspect(job.schedule) == "~e[*/5 * * * * * *]e"
    assert job.overlap
  end

  test "empty pre-script output skips Pi and post-script" do
    job_name = "automation-#{System.unique_integer([:positive])}"
    skill_path = Path.join([System.user_home!(), ".pi", "agent", "skills", job_name])
    pi_marker = temp_path()
    post_marker = temp_path()
    pi_dir = Path.join(System.tmp_dir!(), "pi-#{System.unique_integer([:positive])}")
    pi_path = Path.join(pi_dir, "pi")
    File.mkdir_p!(Path.join(skill_path, "scripts"))
    File.mkdir_p!(pi_dir)
    File.write!(Path.join(skill_path, "scripts/preScript.ts"), "console.log()")

    File.write!(
      Path.join(skill_path, "scripts/postScript.ts"),
      "await Bun.write(#{inspect(post_marker)}, \"post\")"
    )

    File.write!(
      pi_path,
      "#!/bin/sh\nIFS= read -r line\ntouch #{pi_marker}\nprintf '{\"type\":\"agent_settled\"}\\n'\n"
    )

    File.chmod!(pi_path, 0o755)
    original_path = System.get_env("PATH")
    System.put_env("PATH", "#{pi_dir}:#{original_path}")

    on_exit(fn ->
      System.put_env("PATH", original_path)
      File.rm_rf!(skill_path)
      File.rm(pi_marker)
      File.rm(post_marker)
      File.rm_rf!(pi_dir)
    end)

    Runner.run(%{automation(job_name, "* * * * *") | monitor: true})
    refute Enum.any?(Store.list(), &(&1["name"] == job_name and &1["source"] == "automation"))
    refute File.exists?(pi_marker)
    refute File.exists?(post_marker)
  end

  test "removes MIX_ENV from skill scripts" do
    job_name = "automation-#{System.unique_integer([:positive])}"
    skill_path = Path.join([System.user_home!(), ".pi", "agent", "skills", job_name])
    pi_dir = Path.join(System.tmp_dir!(), "pi-#{System.unique_integer([:positive])}")
    pi_path = Path.join(pi_dir, "pi")
    pre_mix_env_path = temp_path()
    post_mix_env_path = temp_path()
    File.mkdir_p!(Path.join(skill_path, "scripts"))
    File.mkdir_p!(pi_dir)

    File.write!(
      Path.join(skill_path, "scripts/preScript.ts"),
      "await Bun.write(#{inspect(pre_mix_env_path)}, Bun.env.MIX_ENV ?? \"unset\")\nconsole.log(\"work\")"
    )

    File.write!(
      Path.join(skill_path, "scripts/postScript.ts"),
      "await Bun.write(#{inspect(post_mix_env_path)}, Bun.env.MIX_ENV ?? \"unset\")"
    )

    File.write!(
      pi_path,
      "#!/bin/sh\nIFS= read -r line\nprintf '{\"type\":\"agent_settled\"}\\n'\n"
    )

    File.chmod!(pi_path, 0o755)
    original_path = System.get_env("PATH")
    original_mix_env = System.fetch_env("MIX_ENV")
    System.put_env(%{"PATH" => "#{pi_dir}:#{original_path}", "MIX_ENV" => "prod"})

    on_exit(fn ->
      System.put_env("PATH", original_path)
      restore_mix_env(original_mix_env)
      File.rm_rf!(skill_path)
      File.rm(pre_mix_env_path)
      File.rm(post_mix_env_path)
      File.rm_rf!(pi_dir)
    end)

    Runner.run(automation(job_name, "* * * * *"))

    assert File.read!(pre_mix_env_path) == "unset"
    assert File.read!(post_mix_env_path) == "unset"
  end

  test "runs an agent when the pre-script returns work" do
    job_name = "automation-#{System.unique_integer([:positive])}"
    skill_path = Path.join([System.user_home!(), ".pi", "agent", "skills", job_name])
    pi_dir = Path.join(System.tmp_dir!(), "pi-#{System.unique_integer([:positive])}")
    pi_path = Path.join(pi_dir, "pi")
    pi_marker = temp_path()
    File.mkdir_p!(Path.join(skill_path, "scripts"))
    File.mkdir_p!(pi_dir)
    File.write!(Path.join(skill_path, "scripts/preScript.ts"), "console.log(\"work\")")

    File.write!(
      pi_path,
      "#!/bin/sh\nIFS= read -r line\ntouch #{pi_marker}\nprintf '%s\\n' '{\"type\":\"tool_execution_start\",\"toolName\":\"bash\"}' '{\"type\":\"tool_execution_end\",\"toolName\":\"bash\",\"isError\":false}' '{\"type\":\"agent_settled\"}'\n"
    )

    File.chmod!(pi_path, 0o755)
    original_path = System.get_env("PATH")
    System.put_env("PATH", "#{pi_dir}:#{original_path}")

    on_exit(fn ->
      System.put_env("PATH", original_path)
      File.rm_rf!(skill_path)
      File.rm(pi_marker)
      File.rm_rf!(pi_dir)
    end)

    Runner.run(automation(job_name, "* * * * *"))
    assert File.exists?(pi_marker)
  end

  defp sync_subscription do
    {WebApp.Automations.Subscription, pid, _, _} =
      Enum.find(Supervisor.which_children(WebApp.Supervisor), fn {id, _, _, _} ->
        id == WebApp.Automations.Subscription
      end)

    _ = :sys.get_state(pid)
  end

  defp automation(job_name, schedule) do
    %Record{
      job_name: job_name,
      enabled: true,
      schedule: schedule,
      user_prompt: "Run it",
      can_overlap: false,
      model: "model",
      thinking_level: "off",
      use_skill: true
    }
  end

  defp restore_mix_env({:ok, value}), do: System.put_env("MIX_ENV", value)
  defp restore_mix_env(:error), do: System.delete_env("MIX_ENV")

  defp temp_path do
    suffix = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)
    Path.join(System.tmp_dir!(), "automations-#{suffix}.json")
  end
end
