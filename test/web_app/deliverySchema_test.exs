defmodule WebApp.DeliverySchemaTest do
  use ExUnit.Case, async: false

  alias WebApp.Channels.{Delivery, Worker}
  alias WebApp.Data.Repo

  @version 20_260_717_000_004

  test "migration preserves multipart receipts and attempt history through rollback and recovery" do
    root = Path.join(System.tmp_dir!(), "deliveryMigration#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)

    repo =
      start_supervised!({Repo, name: nil, database: Path.join(root, "test.db"), pool_size: 1})

    previous = Repo.put_dynamic_repo(repo)

    migrations = [
      {20_260_411_000_000, WebApp.Repo.Migrations.CreatePersistenceTables},
      {20_260_412_000_000, WebApp.Repo.Migrations.CreateSettingsAndAccounts},
      {20_260_413_000_000, WebApp.Repo.Migrations.RemoveApiTokenScopes},
      {20_260_717_000_000, WebApp.Repo.Migrations.CreateSessionTurns},
      {20_260_717_000_001, WebApp.Repo.Migrations.CreateChannels},
      {20_260_717_000_002, WebApp.Data.Repo.Migrations.CreateAutomationNotifications},
      {20_260_717_000_003, WebApp.Repo.Migrations.AddTurnStart}
    ]

    migration = [{@version, WebApp.Repo.Migrations.EmbedDeliveryRecords}]

    try do
      Ecto.Migrator.run(Repo, migrations, :up, all: true, dynamic_repo: repo, log: false)
      seed_legacy()
      parts = legacy_parts()
      attempts = legacy_attempts()

      assert [@version] =
               Ecto.Migrator.run(Repo, migration, :up, all: true, dynamic_repo: repo, log: false)

      tables = Repo.query!("SELECT name FROM sqlite_master WHERE type = 'table'").rows
      refute ["channel_parts"] in tables
      refute ["channel_attempts"] in tables

      delivery = Repo.get!(Delivery, 1)
      assert delivery.current_part == 1
      assert [sent, sending, pending] = delivery.parts
      assert sent.text == "First 👋"
      assert sent.payload == %{"text" => "First 👋"}
      assert sent.message_key == "receipt1"
      assert sent.attempts == 2
      assert Enum.map(sent.history, & &1.state) == ["rate_limited", "sent"]
      assert hd(sent.history).error == "retry later"
      assert sent.inserted_at == ~U[2026-07-17 00:00:00.123456Z]
      assert hd(sent.history).updated_at == ~U[2026-07-17 00:00:00.123456Z]
      assert sending.state == "sending"
      assert pending.history == []
      assert Repo.get!(Delivery, 2).current_part == 1
      assert Repo.get!(Delivery, 3).parts == []
      assert Repo.get!(Delivery, 3).current_part == 0

      assert [@version] =
               Ecto.Migrator.run(Repo, migration, :down,
                 to: @version,
                 dynamic_repo: repo,
                 log: false
               )

      assert legacy_parts() == parts
      assert legacy_attempts() == attempts

      assert [@version] =
               Ecto.Migrator.run(Repo, migration, :up, all: true, dynamic_repo: repo, log: false)

      Worker.recover()
      recovered = Repo.get!(Delivery, 1)
      assert recovered.state == "uncertain"
      assert recovered.current_part == 1
      assert [^sent, interrupted, ^pending] = recovered.parts
      assert interrupted.state == "uncertain"
      assert hd(interrupted.history).state == "uncertain"
      assert interrupted.inserted_at == sending.inserted_at
      assert DateTime.compare(interrupted.updated_at, sending.updated_at) == :gt
      assert hd(interrupted.history).inserted_at == hd(sending.history).inserted_at

      assert DateTime.compare(hd(interrupted.history).updated_at, hd(sending.history).updated_at) ==
               :gt

      Worker.recover()
      assert Repo.get!(Delivery, 1).parts == recovered.parts
      assert Repo.get!(Delivery, 2).state == "sent"
      assert Repo.query!("PRAGMA foreign_key_check").rows == []
    after
      Repo.put_dynamic_repo(previous)
    end
  end

  defp seed_legacy do
    Repo.query!("""
    INSERT INTO channel_connections
      (id, provider, label, secret_ref, enabled, mode, state, epoch, inserted_at, updated_at)
    VALUES (1, 'telegram', 'Migration', 'test', 0, 'polling', 'disconnected', 1,
      '2026-07-17T00:00:00.123456Z', '2026-07-17T00:00:00.123456Z')
    """)

    Repo.query!("""
    INSERT INTO channel_bindings
      (id, connection_id, channel_key, scope_key, inserted_at, updated_at)
    VALUES (1, 1, 'chat', 'actor', '2026-07-17T00:00:00.123456Z', '2026-07-17T00:00:00.123456Z')
    """)

    for {id, state} <- [{1, "pending"}, {2, "sent"}, {3, "pending"}] do
      Repo.query!(
        """
        INSERT INTO channel_deliveries
          (id, connection_id, binding_id, source_key, purpose, connection_epoch, binding_epoch,
           destination, state, inserted_at, updated_at)
        VALUES (?, 1, 1, ?, 'reply', 1, 1, '{"channel_key":"chat"}', ?,
          '2026-07-17T00:00:00.123456Z', '2026-07-17T00:00:00.123456Z')
        """,
        [id, "source#{id}", state]
      )
    end

    for {id, delivery, position, text, state, receipt, attempts} <- [
          {10, 1, 0, "First 👋", "sent", "receipt1", 2},
          {20, 1, 1, "Second", "sending", nil, 1},
          {30, 1, 2, "Third", "pending", nil, 0},
          {40, 2, 0, "Finished", "sent", "receipt2", 1}
        ] do
      Repo.query!(
        """
        INSERT INTO channel_parts
          (id, delivery_id, position, text, payload, state, message_key, attempts, inserted_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-07-17T00:00:00.123456Z', '2026-07-17T00:00:00.123456Z')
        """,
        [id, delivery, position, text, Jason.encode!(%{text: text}), state, receipt, attempts]
      )
    end

    for {part, state, error} <- [
          {10, "rate_limited", "retry later"},
          {10, "sent", nil},
          {20, "sending", nil},
          {40, "sent", nil}
        ] do
      Repo.query!(
        """
        INSERT INTO channel_attempts (part_id, state, error, inserted_at, updated_at)
        VALUES (?, ?, ?, '2026-07-17T00:00:00.123456Z', '2026-07-17T00:00:00.123456Z')
        """,
        [part, state, error]
      )
    end
  end

  defp legacy_parts do
    Repo.query!("""
    SELECT delivery_id, position, text, payload, state, message_key, attempts, inserted_at, updated_at
    FROM channel_parts ORDER BY delivery_id, position
    """).rows
  end

  defp legacy_attempts do
    Repo.query!("""
    SELECT part.delivery_id, part.position, attempt.state, attempt.error,
      attempt.inserted_at, attempt.updated_at
    FROM channel_attempts AS attempt JOIN channel_parts AS part ON part.id = attempt.part_id
    ORDER BY part.delivery_id, part.position, attempt.id
    """).rows
  end
end
