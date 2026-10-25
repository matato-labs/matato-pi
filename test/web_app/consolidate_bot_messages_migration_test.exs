defmodule WebApp.ConsolidateBotMessagesMigrationTest do
  use ExUnit.Case, async: false

  alias WebApp.Data.Repo.Migrations.ConsolidateBotMessages
  alias WebApp.MigrationRepo, as: Repo

  @version 20_260_414_000_000
  @execute "Execute this assignment with your own tools and permissions."
  @consult "Consultation only: answer from existing knowledge; take no actions. This is guidance, not a sandbox."

  setup do
    root = Path.join(System.tmp_dir!(), "consolidation-#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)
    start_supervised!({Repo, database: Path.join(root, "isolated.sqlite3"), pool_size: 1})

    for {version, file, module} <- [
          {20_260_412_000_000, "20260412000000_create_coordination.exs",
           WebApp.Data.Repo.Migrations.CreateCoordination},
          {20_260_413_000_000, "20260413000000_simplify_bot_messages.exs",
           WebApp.Data.Repo.Migrations.SimplifyBotMessages},
          {@version, "20260414000000_consolidate_bot_messages.exs", ConsolidateBotMessages}
        ] do
      unless Code.ensure_loaded?(module),
        do: Code.require_file(Application.app_dir(:web_app, "priv/repo/migrations/#{file}"))

      if version < @version, do: Ecto.Migrator.up(Repo, version, module, log: false)
    end

    insert_message("root", %{"message" => "Root stays unchanged 雪"})
    :ok
  end

  test "normalizes assignments, preserves root groups, and removes coordination tables and columns" do
    insert_message("queued", child(%{"message" => "Build 雪 🐈"}))

    insert_message(
      "oneway",
      child(%{
        "message" => "Ask café",
        "options" => %{"reply" => "none", "consult" => true, "done_when" => "回答済み"}
      })
    )

    insert_message("root2", %{"source_session_id" => "other", "generation" => "second"})
    insert_message("child2", child(%{"parent_id" => "root2", "root_id" => "root2"}))

    Repo.query!("""
    INSERT INTO coordination_events (assignment_id, kind, data, inserted_at, updated_at)
    VALUES ('queued', 'created', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
    """)

    assert :ok = migrate()
    assert message("root")["message"] == "Root stays unchanged 雪"
    assert message("root")["delivery_status"] == "disabled"
    assert message("root2")["parent_id"] == nil
    assert message("child2")["parent_id"] == "root2"
    assert message("queued")["message"] == @execute <> "\nMessage:\nBuild 雪 🐈\nDone when: \n"
    assert message("queued")["delivery_status"] == "pending"
    assert message("queued")["thread_mode"] == "standing"
    assert message("oneway")["delivery_status"] == "disabled"

    assert message("oneway")["message"] ==
             @consult <> "\nMessage:\nAsk café\nDone when: 回答済み\n"

    assert Repo.query!("SELECT count(*) FROM bot_messages").rows == [[5]]

    assert Repo.query!(
             "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'coordination_%'"
           ).rows == []

    assert Repo.query!("PRAGMA table_info(bot_messages)").rows
           |> Enum.map(&Enum.at(&1, 1))
           |> Enum.sort() ==
             Enum.sort(
               ~w(id parent_id source_session_id recipient_id session_id generation message
                          thread_mode status result started delivery_status inserted_at updated_at)
             )

    indexes = Repo.query!("PRAGMA index_list(bot_messages)").rows |> Enum.map(&Enum.at(&1, 1))
    assert "bot_messages_source_session_id_recipient_id_thread_mode_index" in indexes
    assert "bot_messages_parent_id_index" in indexes
    assert "bot_messages_delivery_status_status_index" in indexes

    assert_raise RuntimeError, ~r/irreversible/, fn ->
      Ecto.Migrator.down(Repo, @version, ConsolidateBotMessages, log: false)
    end
  end

  test "preserves delivery states and never replays settled messages without an inbox" do
    for state <-
          ~w(pending sending consumed uncertain parent_terminal undeliverable wake_limit cancelled) do
      insert_message(state, child(%{"status" => "completed", "result" => "Result #{state}"}))
      insert_inbox(state, state)
    end

    insert_message("settled", child(%{"status" => "completed"}))
    insert_message("failed", child(%{"status" => "failed"}))
    insert_message("oneway", child(%{"status" => "completed", "options" => %{"reply" => "none"}}))
    insert_inbox("oneway", "pending")
    assert :ok = migrate()

    for state <- ~w(pending sending consumed uncertain) do
      assert message(state)["delivery_status"] == state
      assert message(state)["result"] == "Result #{state}"
    end

    for id <- ~w(parent_terminal undeliverable wake_limit cancelled settled failed oneway) do
      assert message(id)["delivery_status"] == "disabled"
    end
  end

  test "retains explicit standing mapping over newer valid sessions and backfills queued rows" do
    insert_message("old", child(%{"session_id" => "mapped", "status" => "completed"}))
    insert_message("obsolete", child(%{"session_id" => "obsolete", "status" => "completed"}))
    insert_message("new", child(%{"session_id" => "newest", "options" => %{"thread" => "new"}}))
    insert_message("queued", child(%{}))
    Repo.query!("UPDATE bot_messages SET inserted_at = '2026-04-10 00:00:00' WHERE id = 'old'")
    insert_thread("mapped")
    assert :ok = migrate()
    assert message("queued")["session_id"] == "mapped"
    assert message("obsolete")["thread_mode"] == "new"
    assert message("new")["thread_mode"] == "new"

    assert Repo.query!("""
           SELECT session_id FROM bot_messages
           WHERE source_session_id = 'source' AND recipient_id = 8
             AND thread_mode = 'standing' AND session_id IS NOT NULL AND parent_id IS NOT NULL
           ORDER BY inserted_at DESC, id DESC LIMIT 1
           """).rows == [["mapped"]]
  end

  test "rejects differing inbox receipt snapshots and destinations atomically" do
    insert_message("child", child(%{"status" => "completed", "session_id" => "session"}))
    insert_inbox("child", "pending")
    original = message("child")

    for {field, value} <- [
          {"result", "original result"},
          {"outcome", "failed"},
          {"threadId", "original session"}
        ] do
      payload = receipt(original) |> Map.put(field, value) |> Jason.encode!()
      Repo.query!("UPDATE coordination_inbox SET payload = ?", [payload])
      assert_failed_atomically(~r/inbox snapshot differs/)
      assert message("child") == original
    end

    Repo.query!("UPDATE coordination_inbox SET payload = ?, source_session_id = 'other'", [
      Jason.encode!(receipt(original))
    ])

    assert_failed_atomically(~r/inbox snapshot differs/)
  end

  test "rejects orphan inbox atomically" do
    insert_message("child", child(%{"status" => "completed"}))
    insert_inbox("child", "pending")
    Repo.query!("UPDATE coordination_inbox SET assignment_id = 'missing'")
    assert_failed_atomically(~r/orphan inbox/)
  end

  test "rejects orphan standing mapping atomically after normalization" do
    insert_message("child", child(%{"options" => %{"thread" => "new"}}))
    insert_thread("unrepresented")
    original = message("child")
    assert_failed_atomically(~r/orphan standing thread/)
    assert message("child") == original
  end

  test "rejects standing backfill that would change an existing receipt snapshot" do
    insert_message("child", child(%{}))
    insert_inbox("child", "pending")
    insert_thread("mapped")
    assert_failed_atomically(~r/inbox snapshot differs/)
    assert message("child")["session_id"] == nil
  end

  test "rejects orphan parent and inconsistent root or depth" do
    insert_message("child", child(%{}))

    for {column, value, error} <- [
          {"parent_id", "missing", ~r/orphan parent/},
          {"root_id", "missing", ~r/invalid tree/},
          {"depth", 7, ~r/invalid tree/}
        ] do
      Repo.query!("UPDATE bot_messages SET #{column} = ? WHERE id = 'child'", [value])
      assert_failed_atomically(error)

      Repo.query!(
        "UPDATE bot_messages SET parent_id = 'root', root_id = 'root', depth = 1 WHERE id = 'child'"
      )
    end
  end

  defp migrate, do: Ecto.Migrator.up(Repo, @version, ConsolidateBotMessages, log: false)

  defp assert_failed_atomically(error) do
    assert_raise RuntimeError, error, &migrate/0
    columns = Repo.query!("PRAGMA table_info(bot_messages)").rows |> Enum.map(&Enum.at(&1, 1))
    assert "options" in columns
    refute "thread_mode" in columns

    assert Repo.query!(
             "SELECT count(*) FROM sqlite_master WHERE name IN ('coordination_inbox', 'coordination_threads', 'coordination_events')"
           ).rows == [[3]]

    assert Repo.query!("SELECT version FROM schema_migrations WHERE version = ?", [@version]).rows ==
             []
  end

  defp child(attrs),
    do: Map.merge(%{"parent_id" => "root", "root_id" => "root", "depth" => 1}, attrs)

  defp insert_message(id, attrs) do
    row =
      Map.merge(
        %{
          "id" => id,
          "root_id" => id,
          "parent_id" => nil,
          "source_session_id" => "source",
          "source_agent_id" => 7,
          "generation" => "generation",
          "recipient_id" => 8,
          "session_id" => nil,
          "message" => "Assignment",
          "options" => %{},
          "status" => "queued",
          "result" => nil,
          "depth" => 0,
          "started" => 0
        },
        attrs
      )

    keys = Map.keys(row)

    values =
      Enum.map(keys, fn key ->
        if key == "options", do: Jason.encode!(row[key]), else: row[key]
      end)

    placeholders = Enum.map_join(keys, ", ", fn _ -> "?" end)

    Repo.query!(
      """
      INSERT INTO bot_messages (#{Enum.join(keys, ", ")}, inserted_at, updated_at)
      VALUES (#{placeholders}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      """,
      values
    )
  end

  defp message(id) do
    result = Repo.query!("SELECT * FROM bot_messages WHERE id = ?", [id])
    Map.new(Enum.zip(result.columns, hd(result.rows)))
  end

  defp receipt(row) do
    %{
      "requestId" => row["id"],
      "outcome" => row["status"],
      "threadId" => row["session_id"],
      "botId" => to_string(row["recipient_id"]),
      "parentId" => row["parent_id"],
      "result" => row["result"]
    }
  end

  defp insert_inbox(id, status) do
    row = message(id)

    Repo.query!(
      """
      INSERT INTO coordination_inbox (assignment_id, source_session_id, payload, status, inserted_at, updated_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      """,
      [id, row["source_session_id"], Jason.encode!(receipt(row)), status]
    )
  end

  defp insert_thread(session) do
    Repo.query!(
      """
      INSERT INTO coordination_threads (source_session_id, recipient_id, session_id, inserted_at, updated_at)
      VALUES ('source', 8, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      """,
      [session]
    )
  end
end
