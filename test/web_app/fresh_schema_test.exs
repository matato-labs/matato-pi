defmodule WebApp.FreshSchemaTest do
  use ExUnit.Case, async: false

  alias WebApp.Data.Repo
  alias WebApp.Agents
  alias WebApp.Sessions.Store

  test "fresh migrations have only supported tables and restrictive agent references" do
    root = Path.join(System.tmp_dir!(), "migration#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)

    repo =
      start_supervised!(
        {Repo, name: nil, database: Path.join(root, "fresh.sqlite3"), pool_size: 1}
      )

    previous = Repo.put_dynamic_repo(repo)

    try do
      migrations = [
        {20_260_411_000_000, WebApp.Repo.Migrations.CreatePersistenceTables}
      ]

      assert [_initial] =
               Ecto.Migrator.run(Repo, migrations, :up, all: true, dynamic_repo: repo, log: false)

      Repo.query!("UPDATE settings SET model = 'preserved-model', thinking_level = 'high'")

      assert [20_260_412_000_000] =
               Ecto.Migrator.run(
                 Repo,
                 [{20_260_412_000_000, WebApp.Repo.Migrations.CreateSettingsAndAccounts}],
                 :up,
                 all: true,
                 dynamic_repo: repo,
                 log: false
               )

      tables =
        Repo.query!("SELECT name FROM sqlite_master WHERE type = 'table'").rows |> List.flatten()

      assert "configuration" in tables
      assert "secrets" in tables
      assert "administrators" in tables
      assert "account_tokens" in tables
      assert "settings" in tables
      assert [] = Repo.query!("SELECT * FROM configuration").rows

      secret_columns =
        Repo.query!("PRAGMA table_info(secrets)").rows |> Enum.map(&Enum.at(&1, 1))

      refute "key_version" in secret_columns

      assert [[_, _, "administrators", "administrator_id", "id", _, "CASCADE", _]] =
               Repo.query!("PRAGMA foreign_key_list(account_tokens)").rows

      assert %WebApp.Settings.Configuration{thinking_level: "high", model: "preserved-model"} =
               WebApp.Settings.get()

      [[inserted_at]] = Repo.query!("SELECT inserted_at FROM settings WHERE id = 1").rows

      assert {:ok, _updated} = WebApp.Settings.update(%{model: "audit-model"})

      assert [[^inserted_at]] =
               Repo.query!("SELECT inserted_at FROM settings WHERE id = 1").rows

      assert [] = Repo.query!("SELECT * FROM configuration").rows

      Repo.query!("""
      INSERT INTO configuration (key, value, inserted_at, updated_at)
      VALUES ('service.host', '{"value":"https://example.com"}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      """)

      assert {:ok, _updated} = WebApp.Settings.update(%{model: "updated-model"})
      assert WebApp.Settings.get().model == "updated-model"

      assert [["service.host", "{\"value\":\"https://example.com\"}"]] =
               Repo.query!("SELECT key, value FROM configuration").rows

      assert_raise Exqlite.Error, fn ->
        Repo.query!(
          "INSERT INTO configuration (key, value, inserted_at, updated_at) VALUES ('service.host', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
        )
      end

      for table <-
            ~w(settings configuration secrets administrators agents remote_sessions automations) do
        columns = Repo.query!("PRAGMA table_info(#{table})").rows

        for field <- ~w(inserted_at updated_at) do
          assert Enum.any?(columns, fn column ->
                   Enum.at(column, 1) == field and Enum.at(column, 3) == 1
                 end)
        end
      end

      configuration_columns =
        Repo.query!("PRAGMA table_info(configuration)").rows |> Enum.map(&Enum.at(&1, 1))

      assert "key" in configuration_columns
      assert "value" in configuration_columns
      refute "model" in configuration_columns
      refute "thinking_level" in configuration_columns

      agent_columns =
        Repo.query!("PRAGMA table_info(agents)").rows |> Enum.map(&Enum.at(&1, 1))

      refute "key" in agent_columns
      refute "enabled" in agent_columns
      assert "avatar_ref" in agent_columns
      assert "archived_at" in agent_columns

      assert "agents" in tables
      assert "automations" in tables
      assert "remote_sessions" in tables
      for table <- ~w(bots messages tasks runs channel_settings), do: refute(table in tables)

      automation_columns =
        Repo.query!("PRAGMA table_info(automations)").rows |> Enum.map(&Enum.at(&1, 1))

      for field <- [:daily_session, :can_launch_sub_agents] do
        refute Atom.to_string(field) in automation_columns
        refute field in WebApp.Automations.Record.__schema__(:fields)
        refute Map.has_key?(WebApp.Automations.__struct__(), field)
      end

      assert [[_, _, "agents", "agent_id", "id", _, "RESTRICT", _]] =
               Repo.query!("PRAGMA foreign_key_list(automations)").rows

      columns =
        Repo.query!("PRAGMA table_info(remote_sessions)").rows |> Enum.map(&Enum.at(&1, 1))

      refute "project_path" in columns
      refute "relative_project" in columns
      refute "last_read_at" in columns
      refute :last_read_at in WebApp.Sessions.Session.__schema__(:fields)
      refute :project_path in WebApp.Sessions.Session.__schema__(:fields)
      refute :relative_project in WebApp.Sessions.Session.__schema__(:fields)

      seeds = Application.app_dir(:web_app, "priv/repo/seeds.exs")
      Code.eval_file(seeds)
      assert [specialist, support] = Agents.list()
      assert specialist.name == "Specialist"
      assert support.name == "Support"
      assert is_nil(support.model)
      {:ok, support} = Agents.update(support, %{instructions: "Keep this"})
      Code.eval_file(seeds)
      assert Agents.get(support.id).instructions == "Keep this"
      assert length(Agents.list()) == 2

      {:ok, _session} =
        Store.create(%{
          id: "foreignKey12",
          name: "History",
          status: "stopped",
          agent_id: support.id
        })

      assert_raise Ecto.ConstraintError, fn -> Repo.delete!(support) end
      assert [] == Repo.query!("PRAGMA foreign_key_check").rows
    after
      Repo.put_dynamic_repo(previous)
    end
  end
end
