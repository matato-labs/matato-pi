defmodule WebApp.BotMessagesSchemaTest do
  use ExUnit.Case, async: false

  alias WebApp.MigrationRepo, as: Repo

  test "persistence migration creates the bot messaging schema and supports rollback" do
    root = Path.join(System.tmp_dir!(), "bot-schema-#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)
    start_supervised!({Repo, database: Path.join(root, "fresh.sqlite3"), pool_size: 1})
    path = Application.app_dir(:web_app, "priv/repo/migrations")
    file = Path.join(path, "20260411000000_create_persistence_tables.exs")

    unless Code.ensure_loaded?(WebApp.Repo.Migrations.CreatePersistenceTables),
      do: Code.require_file(file)

    migrations = [{20_260_411_000_000, WebApp.Repo.Migrations.CreatePersistenceTables}]

    assert [_version] = Ecto.Migrator.run(Repo, migrations, :up, all: true, log: false)
    assert [] = Ecto.Migrator.run(Repo, migrations, :up, all: true, log: false)

    tables = Repo.query!("SELECT name FROM sqlite_master WHERE type = 'table'").rows

    assert Enum.sort(List.flatten(tables) -- ["schema_migrations", "sqlite_sequence"]) ==
             ~w(agents automations bot_messages remote_sessions settings)

    columns = Repo.query!("PRAGMA table_info(bot_messages)").rows |> Enum.map(&Enum.at(&1, 1))

    assert Enum.sort(columns) ==
             ~w(delivery_status generation id inserted_at message parent_id recipient_id result session_id source_session_id started status thread_mode updated_at)

    Repo.query!("""
    INSERT INTO bot_messages
      (id, source_session_id, recipient_id, generation, message, status, inserted_at, updated_at)
    VALUES ('request', 'source', 1, 'generation', 'Hello', 'queued', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    """)

    assert [["standing", "disabled", 0]] =
             Repo.query!("SELECT thread_mode, delivery_status, started FROM bot_messages").rows

    indexes = Repo.query!("PRAGMA index_list(bot_messages)").rows |> Enum.map(&Enum.at(&1, 1))

    for fields <-
          ~w(source_session_id_generation session_id_status source_session_id_recipient_id_thread_mode parent_id delivery_status_status) do
      assert "bot_messages_#{fields}_index" in indexes
    end

    assert [_version] = Ecto.Migrator.run(Repo, migrations, :down, all: true, log: false)

    assert [[0]] =
             Repo.query!("SELECT count(*) FROM sqlite_master WHERE name = 'bot_messages'").rows

    assert [_version] = Ecto.Migrator.run(Repo, migrations, :up, all: true, log: false)
  end
end
