defmodule WebApp.FreshSchemaTest do
  use ExUnit.Case, async: false

  alias WebApp.Data.Repo
  alias WebApp.Settings

  setup_all do
    path = Application.app_dir(:web_app, "priv/repo/migrations")

    for {module, file} <- [
          {WebApp.Repo.Migrations.CreateSchema, "20260411000000_createSchema.exs"},
          {WebApp.Repo.Migrations.AgentAutomations, "20260412000000_agentAutomations.exs"}
        ] do
      unless Code.ensure_loaded?(module), do: Code.require_file(Path.join(path, file))
    end

    :ok
  end

  setup do
    root = Path.join(System.tmp_dir!(), "schema#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)

    repo =
      start_supervised!(
        {Repo, name: nil, database: Path.join(root, "fresh.sqlite3"), pool_size: 1}
      )

    previous = Repo.put_dynamic_repo(repo)
    on_exit(fn -> Repo.put_dynamic_repo(previous) end)

    assert :ok =
             Ecto.Migrator.up(Repo, 20_260_411_000_000, WebApp.Repo.Migrations.CreateSchema,
               dynamic_repo: repo,
               log: false
             )

    %{repo: repo}
  end

  test "migrations create the final schema without inserting data", context do
    migrate(context)

    tables =
      ~w(settings configuration secrets administrators account_tokens agents remote_sessions
                automations bot_messages session_turns channel_connections channel_bindings
                channel_events channel_deliveries)

    actual =
      Repo.query!("SELECT name FROM sqlite_master WHERE type = 'table'").rows |> List.flatten()

    assert Enum.sort(actual -- ~w(schema_migrations sqlite_sequence)) == Enum.sort(tables)

    for table <- tables do
      assert [[0]] = Repo.query!("SELECT COUNT(*) FROM #{table}").rows
    end

    columns = Repo.query!("PRAGMA table_info(automations)").rows |> Enum.map(&Enum.at(&1, 1))
    assert "session_id" in columns
    for field <- ~w(use_skill monitor model thinking_level), do: refute(field in columns)
    assert [] = Repo.query!("PRAGMA foreign_key_check").rows

    assert %{model: nil, thinking_level: "off"} = Settings.get()
    assert {:ok, updated} = Settings.update(%{model: "saved-model", thinking_level: "high"})
    assert Settings.get() == updated
  end

  test "existing agent jobs retain their prompt and get a dedicated session", context do
    Repo.query!("""
    INSERT INTO agents (id, name, instructions, inserted_at, updated_at)
    VALUES (1, 'Migration agent', '', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    """)

    insert_job("1")
    migrate(context)

    assert [[1, "Keep this prompt", session_id]] =
             Repo.query!("SELECT agent_id, user_prompt, session_id FROM automations").rows

    assert String.length(session_id) == 12

    assert [[^session_id, 1, "legacy", "automation", "idle"]] =
             Repo.query!("SELECT id, agent_id, name, source, status FROM remote_sessions").rows

    assert [] = Repo.query!("PRAGMA foreign_key_check").rows
  end

  test "standalone jobs block migration without losing their configuration", context do
    insert_job("NULL")

    assert_raise RuntimeError, ~r/Assign an agent/, fn -> migrate(context) end

    assert [[nil, "Keep this prompt", 1]] =
             Repo.query!("SELECT agent_id, user_prompt, use_skill FROM automations").rows

    assert [[0]] = Repo.query!("SELECT count(*) FROM remote_sessions").rows
  end

  defp insert_job(agent_id) do
    Repo.query!("""
    INSERT INTO automations (agent_id, job_name, schedule, user_prompt, use_skill, inserted_at, updated_at)
    VALUES (#{agent_id}, 'legacy', '0 9 * * *', 'Keep this prompt', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    """)
  end

  defp migrate(%{repo: repo}) do
    assert :ok =
             Ecto.Migrator.up(Repo, 20_260_412_000_000, WebApp.Repo.Migrations.AgentAutomations,
               dynamic_repo: repo,
               log: false
             )
  end
end
