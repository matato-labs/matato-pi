defmodule WebApp.SettingsTest do
  use ExUnit.Case, async: false

  alias WebApp.{Agents, Automations, Execution, Sessions, Settings}
  alias WebApp.Data.Repo

  setup do
    previous = Settings.get() |> Map.take([:model, :thinking_level])
    on_exit(fn -> Settings.update(previous) end)
    :ok
  end

  test "persists and normalizes model-only configuration and validates thinking levels" do
    assert {:ok, configuration} =
             Settings.update(%{model: " example/model ", thinking_level: "high"})

    assert configuration.model == "example/model"

    assert [
             ["execution.model", "{\"value\":\"example/model\"}"],
             ["execution.thinkingLevel", "{\"value\":\"high\"}"]
           ] =
             Repo.query!("SELECT key, value FROM configuration ORDER BY key").rows

    assert Settings.get().model == "example/model"
    assert Settings.get().thinking_level == "high"

    assert {:error, changeset} = Settings.update(%{thinking_level: "invalid"})
    assert changeset.errors[:thinking_level]
    assert Settings.get().thinking_level == "high"

    assert {:error, changeset} = Settings.update(%{model: String.duplicate("x", 241)})
    assert changeset.errors[:model]
    assert Settings.get().model == "example/model"

    assert {:ok, cleared} = Settings.update(%{model: "  "})
    assert is_nil(cleared.model)
  end

  test "resolves defaults without overriding explicit values" do
    Settings.update(%{
      model: "default-model",
      thinking_level: "high"
    })

    assert Settings.resolve() == %{model: "default-model", thinking_level: "high"}

    assert Settings.resolve(%{model: "other-model", thinking_level: "off"}) ==
             %{model: "other-model", thinking_level: "off"}

    assert Settings.resolve(%{model: "provider/automation-model"}) ==
             %{model: "provider/automation-model", thinking_level: "high"}

    assert Settings.resolve(%{model: nil, thinking_level: nil}) ==
             %{model: "default-model", thinking_level: "high"}
  end

  test "new bot sessions, general sessions, and free automations use project defaults" do
    registry = WebApp.Sessions.Registry
    previous_times = :sys.get_state(registry).creation_times
    :sys.replace_state(registry, &%{&1 | creation_times: []})
    on_exit(fn -> :sys.replace_state(registry, &%{&1 | creation_times: previous_times}) end)

    root = Path.join(System.tmp_dir!(), "settings-runtime-#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    args_path = Path.join(root, "args.json")
    executable = Path.join(root, "pi")

    File.write!(executable, """
    #!/usr/bin/env python3
    import json, sys
    with open(#{inspect(args_path)}, "w") as output:
      json.dump(sys.argv, output)
    for line in sys.stdin:
      command = json.loads(line)
      data = {"model": None, "isStreaming": False, "isCompacting": False} if command["type"] == "get_state" else {"messages": []} if command["type"] == "get_messages" else {"commands": []}
      print(json.dumps({"id": command["id"], "type": "response", "success": True, "data": data}), flush=True)
      if command["type"] == "prompt":
        print(json.dumps({"type": "agent_settled"}), flush=True)
    """)

    File.chmod!(executable, 0o755)
    old_path = System.fetch_env!("PATH")
    System.put_env("PATH", "#{root}:#{old_path}")
    before_ids = MapSet.new(Sessions.list(), & &1["id"])
    {:ok, bot} = Agents.create(%{name: "Defaults bot"})

    {:ok, automation} =
      Automations.create(%{
        job_name: "defaults-job",
        schedule: "0 0 1 1 *",
        user_prompt: "Review"
      })

    on_exit(fn ->
      Sessions.list()
      |> Enum.reject(&MapSet.member?(before_ids, &1["id"]))
      |> Enum.each(&Sessions.delete(&1["id"]))

      Automations.delete(automation.id)
      Repo.delete!(bot)
      System.put_env("PATH", old_path)
      File.rm_rf!(root)
    end)

    assert is_nil(bot.thinking_level)
    assert is_nil(automation.model)
    assert is_nil(automation.thinking_level)
    Settings.update(%{model: "global-model", thinking_level: "high"})

    assert {:ok, _id} = Sessions.create_general()
    assert_defaults(args_path, "global-model")
    assert {:ok, _id} = Sessions.create_general(%{agent_id: bot.id})
    assert_defaults(args_path, "global-model")
    assert {:ok, _response} = Execution.run(%{name: "defaults-job", prompt: "Review"}, {nil, nil})
    assert_defaults(args_path, "global-model")

    assert {:ok, _response} =
             Execution.run(
               %{name: "defaults-job", prompt: "Review", model: "provider/automation-model"},
               {nil, nil}
             )

    assert_defaults(args_path, "provider/automation-model")
    assert Settings.get().model == "global-model"

    Settings.update(%{model: "updated-model"})
    assert {:ok, _id} = Sessions.create_general(%{agent_id: bot.id})
    assert_defaults(args_path, "updated-model")
  end

  defp assert_defaults(path, model) do
    args = path |> File.read!() |> Jason.decode!()
    refute "--provider" in args
    assert ["--model", model] in Enum.chunk_every(args, 2, 1, :discard)
    assert ["--thinking", "high"] in Enum.chunk_every(args, 2, 1, :discard)
  end
end
