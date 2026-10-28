defmodule WebApp.FreshSchemaTest do
  use ExUnit.Case, async: false

  alias WebApp.Data.Repo
  alias WebApp.Settings

  test "one reversible migration creates the final schema without inserting data" do
    root = Path.join(System.tmp_dir!(), "schema#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)

    repo =
      start_supervised!(
        {Repo, name: nil, database: Path.join(root, "fresh.sqlite3"), pool_size: 1}
      )

    previous = Repo.put_dynamic_repo(repo)
    on_exit(fn -> Repo.put_dynamic_repo(previous) end)
    path = Application.app_dir(:web_app, "priv/repo/migrations")
    assert [_migration] = Path.wildcard(Path.join(path, "*.exs"))

    assert [20_260_411_000_000] =
             Ecto.Migrator.run(Repo, path, :up, all: true, dynamic_repo: repo, log: false)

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

    columns = Repo.query!("PRAGMA table_info(account_tokens)").rows |> Enum.map(&Enum.at(&1, 1))
    refute "scopes" in columns
    assert [] = Repo.query!("PRAGMA foreign_key_check").rows

    assert %{model: nil, thinking_level: "off"} = Settings.get()
    assert {:ok, updated} = Settings.update(%{model: "saved-model", thinking_level: "high"})
    assert Settings.get() == updated
    assert [[1]] = Repo.query!("SELECT COUNT(*) FROM settings").rows

    assert [20_260_411_000_000] =
             Ecto.Migrator.run(Repo, path, :down, all: true, dynamic_repo: repo, log: false)

    remaining =
      Repo.query!("SELECT name FROM sqlite_master WHERE type = 'table'").rows |> List.flatten()

    assert remaining -- ~w(schema_migrations sqlite_sequence) == []
  end
end
