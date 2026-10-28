defmodule WebApp.Repo.Migrations.CreateChannelIntegration do
  use Ecto.Migration

  def change do
    create_session_turns()
    create_connections()
    create_channels()
  end

  defp create_connections do
    create table(:channel_connections) do
      add(:provider, :string, null: false)
      add(:label, :string, null: false)
      add(:secret_ref, :string, null: false)
      add(:bot_id, :string)
      add(:credential_fingerprint, :string)
      add(:enabled, :boolean, null: false, default: false)
      add(:mode, :string, null: false)
      add(:state, :string, null: false, default: "disconnected")
      add(:last_error, :text)
      add(:epoch, :integer, null: false, default: 1)
      add(:cursor, :string)
      add(:next_attempt_at, :utc_datetime_usec)
      add(:agent_id, references(:agents))
      add(:allowed_sender_ids, :map, null: false, default: "[]")
      add(:allowed_destination_ids, :map, null: false, default: "[]")
      add(:config, :map, null: false, default: "{}")
      timestamps(type: :utc_datetime_usec)
    end

    create(
      unique_index(:channel_connections, [:provider, :bot_id],
        name: :channel_connections_provider_bot_id_index,
        where: "state = 'connected'"
      )
    )
  end

  defp create_channels do
    create table(:channel_bindings) do
      add(:connection_id, references(:channel_connections), null: false)
      add(:channel_key, :string, null: false)
      add(:guild_key, :string, null: false, default: "")
      add(:thread_key, :string, null: false, default: "")
      add(:scope_key, :string, null: false)
      add(:session_id, :string)
      add(:state, :string, null: false, default: "active")
      add(:epoch, :integer, null: false, default: 1)
      timestamps(type: :utc_datetime_usec)
    end

    create(
      unique_index(
        :channel_bindings,
        [:connection_id, :channel_key, :guild_key, :thread_key, :scope_key],
        name: :channel_route,
        where: "state = 'active'"
      )
    )

    create(unique_index(:channel_bindings, [:session_id]))

    create table(:channel_events) do
      add(:connection_id, references(:channel_connections), null: false)
      add(:binding_id, references(:channel_bindings))
      add(:event_key, :string, null: false)
      add(:connection_epoch, :integer, null: false)
      add(:binding_epoch, :integer)
      add(:payload, :map, null: false)
      add(:prepared_input, :map)
      add(:media_artifacts, :map, default: %{}, null: false)
      add(:state, :string, null: false, default: "pending")
      add(:turn_id, :string)
      add(:admission_session_id, :string)
      add(:interaction_ack_state, :string)
      add(:error, :text)
      timestamps(type: :utc_datetime_usec)
    end

    create(unique_index(:channel_events, [:connection_id, :event_key]))

    create table(:channel_deliveries) do
      add(:connection_id, references(:channel_connections), null: false)
      add(:binding_id, references(:channel_bindings))
      add(:source_key, :string, null: false)
      add(:purpose, :string, null: false)
      add(:connection_epoch, :integer, null: false)
      add(:binding_epoch, :integer)
      add(:destination, :map, null: false)
      add(:state, :string, null: false, default: "pending")
      add(:operation, :string, null: false, default: "send")
      add(:error, :text)
      add(:parts, :map, null: false, default: "[]")
      add(:current_part, :integer, null: false, default: 0)
      timestamps(type: :utc_datetime_usec)
    end

    create(unique_index(:channel_deliveries, [:source_key, :binding_id]))

    create(
      unique_index(:channel_deliveries, [:source_key],
        name: :channel_explicit_source,
        where: "binding_id IS NULL"
      )
    )
  end

  defp create_session_turns do
    create table(:session_turns, primary_key: false) do
      add(:id, :string, primary_key: true)

      add(:session_id, references(:remote_sessions, type: :string, on_delete: :delete_all),
        null: false
      )

      add(:source_key, :string, null: false)
      add(:source_kind, :string, null: false)
      add(:input, :map, null: false)
      add(:status, :string, null: false)
      add(:result, :map)
      add(:response, :map)
      add(:error, :text)
      add(:started_at, :utc_datetime_usec)
      timestamps(type: :utc_datetime_usec)
    end

    create(unique_index(:session_turns, [:source_key]))
    create(index(:session_turns, [:status, :inserted_at]))

    create(
      unique_index(:session_turns, [:session_id],
        name: :session_turns_admitted,
        where: "status IN ('dispatching', 'running', 'waiting', 'uncertain')"
      )
    )
  end
end
