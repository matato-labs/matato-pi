defmodule WebApp.DeliverySchemaTest do
  use ExUnit.Case, async: false

  alias WebApp.Channels.Delivery
  alias WebApp.Data.Repo

  @version 20_260_717_000_000

  test "consolidated migration creates the final schema and rolls back cleanly" do
    root = Path.join(System.tmp_dir!(), "deliveryMigration#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)

    repo =
      start_supervised!({Repo, name: nil, database: Path.join(root, "test.db"), pool_size: 1})

    previous = Repo.put_dynamic_repo(repo)

    migrations = [
      {20_260_411_000_000, WebApp.Repo.Migrations.CreatePersistenceTables},
      {20_260_412_000_000, WebApp.Repo.Migrations.CreateSettingsAndAccounts},
      {20_260_413_000_000, WebApp.Repo.Migrations.RemoveApiTokenScopes}
    ]

    migration = [{@version, WebApp.Repo.Migrations.CreateChannelIntegration}]

    try do
      Ecto.Migrator.run(Repo, migrations, :up, all: true, dynamic_repo: repo, log: false)

      baseline = schema()

      for _ <- 1..2 do
        assert [@version] =
                 Ecto.Migrator.run(Repo, migration, :up,
                   all: true,
                   dynamic_repo: repo,
                   log: false
                 )

        tables = Repo.query!("SELECT name FROM sqlite_master WHERE type = 'table'").rows

        for table <-
              ~w(session_turns channel_connections channel_bindings channel_events channel_deliveries) do
          assert [table] in tables
        end

        refute ["channel_parts"] in tables
        refute ["channel_attempts"] in tables

        columns = Repo.query!("PRAGMA table_info(session_turns)").rows
        assert Enum.any?(columns, fn row -> Enum.at(row, 1) == "started_at" end)

        seed_delivery()
        delivery = Repo.get!(Delivery, 1)
        assert delivery.parts == []
        assert delivery.current_part == 0
        assert delivery.operation == "send"

        assert {:error, %Exqlite.Error{}} =
                 Repo.query("""
                 INSERT INTO channel_deliveries
                   (connection_id, source_key, purpose, connection_epoch, destination, inserted_at, updated_at)
                 SELECT connection_id, source_key, purpose, connection_epoch, destination, inserted_at, updated_at
                 FROM channel_deliveries WHERE id = 1
                 """)

        assert Repo.query!("PRAGMA foreign_key_check").rows == []

        assert [@version] =
                 Ecto.Migrator.run(Repo, migration, :down,
                   to: @version,
                   dynamic_repo: repo,
                   log: false
                 )

        assert schema() == baseline
      end
    after
      Repo.put_dynamic_repo(previous)
    end
  end

  defp seed_delivery do
    Repo.query!("""
    INSERT INTO channel_connections
      (id, provider, label, secret_ref, mode, inserted_at, updated_at)
    VALUES (1, 'telegram', 'Migration', 'test', 'polling',
      '2026-07-17T00:00:00.123456Z', '2026-07-17T00:00:00.123456Z')
    """)

    Repo.query!("""
    INSERT INTO channel_deliveries
      (id, connection_id, source_key, purpose, connection_epoch, destination, inserted_at, updated_at)
    VALUES (1, 1, 'source', 'reply', 1, '{"channel_key":"chat"}',
      '2026-07-17T00:00:00.123456Z', '2026-07-17T00:00:00.123456Z')
    """)
  end

  defp schema do
    Repo.query!("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").rows
  end
end
