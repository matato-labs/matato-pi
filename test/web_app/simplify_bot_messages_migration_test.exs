defmodule WebApp.SimplifyBotMessagesMigrationTest do
  use ExUnit.Case, async: true

  alias WebApp.MigrationRepo, as: Repo

  @initial_version 20_260_412_000_000
  @version 20_260_413_000_000

  setup do
    root = Path.join(System.tmp_dir!(), "bot-migration-#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)
    start_supervised!({Repo, database: Path.join(root, "isolated.sqlite3"), pool_size: 1})

    for {file, module} <- [
          {"20260412000000_create_coordination.exs",
           WebApp.Data.Repo.Migrations.CreateCoordination},
          {"20260413000000_simplify_bot_messages.exs",
           WebApp.Data.Repo.Migrations.SimplifyBotMessages}
        ],
        not Code.ensure_loaded?(module) do
      Code.require_file(Application.app_dir(:web_app, "priv/repo/migrations/#{file}"))
    end

    Ecto.Migrator.up(Repo, @initial_version, WebApp.Data.Repo.Migrations.CreateCoordination,
      log: false
    )

    :ok
  end

  test "up preserves rows, fields and indexes; down restores offsets as zero" do
    Repo.query!("""
    INSERT INTO coordination_assignments
      (id, root_id, parent_id, source_session_id, source_agent_id, generation, recipient_id,
       session_id, brief, options, status, result, depth, attempts, wakes, started,
       message_offset, inserted_at, updated_at)
    VALUES
      ('existing', 'root', 'parent', 'source', 7, 'generation', 8, 'session', 'Keep this',
       '{"model":"test"}', 'completed', 'Result', 2, 3, 4, 1, 42,
       '2026-04-12 01:02:03.123456', '2026-04-12 04:05:06.654321')
    """)

    Repo.query!("""
    INSERT INTO coordination_assignments
      (id, root_id, source_session_id, source_agent_id, generation, recipient_id,
       brief, status, inserted_at, updated_at)
    VALUES ('defaults', 'root', 'source', 7, 'generation', 8, '', 'pending',
            CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    """)

    original_rows = rows("coordination_assignments")
    original_columns = columns("coordination_assignments")
    original_indexes = indexes("coordination_assignments")
    assert map_size(original_indexes) == 3

    assert :ok =
             Ecto.Migrator.up(Repo, @version, WebApp.Data.Repo.Migrations.SimplifyBotMessages,
               log: false
             )

    refute table?("coordination_assignments")
    assert table?("bot_messages")

    assert rows("bot_messages") ==
             Enum.map(original_rows, fn row ->
               row
               |> Map.delete("message_offset")
               |> Map.delete("brief")
               |> Map.put("message", row["brief"])
             end)

    assert columns("bot_messages") ==
             original_columns
             |> Map.delete("message_offset")
             |> Map.delete("brief")
             |> Map.put("message", original_columns["brief"])

    assert indexes("bot_messages") == original_indexes

    assert :ok =
             Ecto.Migrator.down(Repo, @version, WebApp.Data.Repo.Migrations.SimplifyBotMessages,
               log: false
             )

    refute table?("bot_messages")
    assert table?("coordination_assignments")
    assert columns("coordination_assignments") == original_columns
    assert indexes("coordination_assignments") == original_indexes

    assert rows("coordination_assignments") ==
             Enum.map(original_rows, &Map.put(&1, "message_offset", 0))
  end

  defp rows(table) do
    result = Repo.query!("SELECT * FROM #{table} ORDER BY id")
    Enum.map(result.rows, &Map.new(Enum.zip(result.columns, &1)))
  end

  defp columns(table) do
    Map.new(Repo.query!("PRAGMA table_info(#{table})").rows, fn [_id, name | metadata] ->
      {name, metadata}
    end)
  end

  defp indexes(table) do
    for [_, name, unique, "c", partial] <- Repo.query!("PRAGMA index_list(#{table})").rows,
        into: %{} do
      {name, {unique, partial, Repo.query!("PRAGMA index_info(#{name})").rows}}
    end
  end

  defp table?(name) do
    Repo.query!("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [name]).rows !=
      []
  end
end
