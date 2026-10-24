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

      tables =
        Repo.query!("SELECT name FROM sqlite_master WHERE type = 'table'").rows |> List.flatten()

      assert "settings" in tables

      assert %WebApp.Settings.Configuration{thinking_level: "off", model: nil} =
               WebApp.Settings.get()

      assert_raise Exqlite.Error, fn -> Repo.query!("INSERT INTO settings (id) VALUES (2)") end

      for table <- ~w(settings agents) do
        columns = Repo.query!("PRAGMA table_info(#{table})").rows |> Enum.map(&Enum.at(&1, 1))
        refute "provider" in columns
        assert "model" in columns
        assert "thinking_level" in columns
      end

      assert "agents" in tables
      assert "automations" in tables
      assert "remote_sessions" in tables
      for table <- ~w(bots messages tasks runs channel_settings), do: refute(table in tables)

      assert [[_, _, "agents", "agent_id", "id", _, "RESTRICT", _]] =
               Repo.query!("PRAGMA foreign_key_list(automations)").rows

      columns =
        Repo.query!("PRAGMA table_info(remote_sessions)").rows |> Enum.map(&Enum.at(&1, 1))

      refute "project_path" in columns
      refute "relative_project" in columns
      refute :project_path in WebApp.Sessions.Session.__schema__(:fields)
      refute :relative_project in WebApp.Sessions.Session.__schema__(:fields)

      seeds = Application.app_dir(:web_app, "priv/repo/seeds.exs")
      Code.eval_file(seeds)
      assert [specialist, support] = Agents.list()
      assert specialist.key == "specialist"
      assert support.key == "support"
      assert is_nil(support.model)
      {:ok, support} = Agents.update(support, %{name: "Operator edit", instructions: "Keep this"})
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
