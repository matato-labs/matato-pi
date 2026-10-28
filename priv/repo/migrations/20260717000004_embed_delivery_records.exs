defmodule WebApp.Repo.Migrations.EmbedDeliveryRecords do
  use Ecto.Migration

  def up do
    alter table(:channel_deliveries) do
      add(:parts, :map, null: false, default: "[]")
      add(:current_part, :integer, null: false, default: 0)
    end

    create(
      unique_index(:channel_deliveries, [:source_key],
        name: :channel_explicit_source,
        where: "binding_id IS NULL"
      )
    )

    execute("""
    UPDATE channel_deliveries AS delivery SET
      parts = (
        SELECT json_group_array(json(part)) FROM (
          SELECT json_object(
            'position', position, 'text', text, 'payload', json(payload),
            'state', state, 'message_key', message_key, 'attempts', attempts,
            'inserted_at', inserted_at, 'updated_at', updated_at,
            'history', json((
              SELECT json_group_array(json(attempt)) FROM (
                SELECT json_object(
                  'state', state, 'error', error,
                  'inserted_at', inserted_at, 'updated_at', updated_at
                ) AS attempt FROM channel_attempts WHERE part_id = channel_parts.id ORDER BY id
              )
            ))
          ) AS part FROM channel_parts WHERE delivery_id = delivery.id ORDER BY position
        )
      ),
      current_part = COALESCE(
        (SELECT MIN(position) FROM channel_parts WHERE delivery_id = delivery.id AND state != 'sent'),
        (SELECT COUNT(*) FROM channel_parts WHERE delivery_id = delivery.id)
      )
    """)

    drop(table(:channel_attempts))
    drop(table(:channel_parts))
  end

  def down do
    drop(index(:channel_deliveries, [:source_key], name: :channel_explicit_source))

    create table(:channel_parts) do
      add(:delivery_id, references(:channel_deliveries), null: false)
      add(:position, :integer, null: false)
      add(:text, :text, null: false)
      add(:payload, :map, null: false, default: "{}")
      add(:state, :string, null: false, default: "pending")
      add(:message_key, :string)
      add(:attempts, :integer, null: false, default: 0)
      timestamps(type: :utc_datetime_usec)
    end

    create(unique_index(:channel_parts, [:delivery_id, :position]))

    create table(:channel_attempts) do
      add(:part_id, references(:channel_parts), null: false)
      add(:state, :string, null: false)
      add(:error, :text)
      timestamps(type: :utc_datetime_usec)
    end

    execute("""
    INSERT INTO channel_parts
      (delivery_id, position, text, payload, state, message_key, attempts, inserted_at, updated_at)
    SELECT delivery.id,
      json_extract(part.value, '$.position'), json_extract(part.value, '$.text'),
      json_extract(part.value, '$.payload'), json_extract(part.value, '$.state'),
      json_extract(part.value, '$.message_key'), json_extract(part.value, '$.attempts'),
      json_extract(part.value, '$.inserted_at'), json_extract(part.value, '$.updated_at')
    FROM channel_deliveries AS delivery, json_each(delivery.parts) AS part
    """)

    execute("""
    INSERT INTO channel_attempts (part_id, state, error, inserted_at, updated_at)
    SELECT stored.id, json_extract(attempt.value, '$.state'), json_extract(attempt.value, '$.error'),
      json_extract(attempt.value, '$.inserted_at'), json_extract(attempt.value, '$.updated_at')
    FROM channel_deliveries AS delivery, json_each(delivery.parts) AS part,
      json_each(part.value, '$.history') AS attempt
    JOIN channel_parts AS stored
      ON stored.delivery_id = delivery.id AND stored.position = json_extract(part.value, '$.position')
    ORDER BY delivery.id, stored.position, CAST(attempt.key AS INTEGER)
    """)

    alter table(:channel_deliveries) do
      remove(:parts)
      remove(:current_part)
    end
  end
end
