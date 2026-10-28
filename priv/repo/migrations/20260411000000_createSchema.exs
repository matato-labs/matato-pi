defmodule WebApp.Repo.Migrations.CreateSchema do
  use Ecto.Migration

  def change do
    create_settings_and_accounts()
    create_persistence()
    create_session_turns()
    create_connections()
    create_channels()
  end

  defp create_settings_and_accounts do
    create table(:settings, primary_key: false) do
      add(:id, :integer, primary_key: true, check: %{name: "settings_singleton", expr: "id = 1"})
      add(:model, :string)
      add(:thinking_level, :string, null: false, default: "off")
      timestamps(type: :utc_datetime_usec)
    end

    create table(:configuration, primary_key: false) do
      add(:key, :string, primary_key: true)
      add(:value, :map, null: false)
      timestamps(type: :utc_datetime_usec)
    end

    create table(:secrets, primary_key: false) do
      add(:key, :string, primary_key: true)
      add(:ciphertext, :binary, null: false)
      timestamps(type: :utc_datetime_usec)
    end

    create table(:administrators, primary_key: false) do
      add(:id, :integer, primary_key: true)
      add(:email, :string, null: false)
      add(:password_hash, :binary, null: false)
      add(:password_salt, :binary, null: false)
      timestamps(type: :utc_datetime)
    end

    create table(:account_tokens) do
      add(:administrator_id, references(:administrators, on_delete: :delete_all), null: false)
      add(:token_hash, :binary, null: false)
      add(:kind, :string, null: false)
      add(:name, :string)
      add(:expires_at, :utc_datetime)
      timestamps(type: :utc_datetime, updated_at: false)
    end

    create(unique_index(:account_tokens, [:token_hash]))
    create(index(:account_tokens, [:administrator_id]))
  end

  defp create_persistence do
    create table(:agents) do
      add(:name, :string, null: false)
      add(:avatar_ref, :string)
      add(:instructions, :text, null: false, default: "")
      add(:model, :string)
      add(:thinking_level, :string)
      add(:archived_at, :utc_datetime_usec)

      timestamps(type: :utc_datetime_usec)
    end

    create(unique_index(:agents, [:name]))
    create(index(:agents, [:archived_at, :name, :id]))

    create table(:remote_sessions, primary_key: false) do
      add(:id, :string, primary_key: true)
      add(:name, :string, null: false)
      add(:session_file, :string)
      add(:pi_session_id, :string)
      add(:agent_id, references(:agents, on_delete: :restrict))
      add(:pinned_at, :utc_datetime_usec)
      add(:archived_at, :utc_datetime_usec)
      add(:last_activity_at, :utc_datetime_usec)
      add(:source, :string, null: false, default: "web")
      add(:status, :string, null: false)
      timestamps(type: :utc_datetime)
    end

    create(index(:remote_sessions, [:updated_at]))
    create(index(:remote_sessions, [:status]))
    create(unique_index(:remote_sessions, [:session_file]))
    create(index(:remote_sessions, [:agent_id, :archived_at, :pinned_at, :last_activity_at, :id]))

    create table(:automations) do
      add(:agent_id, references(:agents, on_delete: :restrict))
      add(:job_name, :string, null: false)
      add(:enabled, :boolean, null: false, default: true)
      add(:schedule, :string, null: false)
      add(:user_prompt, :text, null: false)
      add(:use_skill, :boolean, null: false, default: false)
      add(:can_overlap, :boolean, null: false, default: false)
      add(:monitor, :boolean, null: false, default: false)
      add(:model, :string)
      add(:thinking_level, :string)
      timestamps(type: :utc_datetime)
    end

    create(unique_index(:automations, [:job_name]))
    create(index(:automations, [:agent_id]))

    create table(:bot_messages, primary_key: false) do
      add(:id, :string, primary_key: true)
      add(:parent_id, :string)
      add(:source_session_id, :string, null: false)
      add(:recipient_id, :integer, null: false)
      add(:session_id, :string)
      add(:generation, :string, null: false)
      add(:message, :text, null: false)
      add(:thread_mode, :string, null: false, default: "standing")
      add(:status, :string, null: false)
      add(:result, :text)
      add(:started, :boolean, null: false, default: false)
      add(:delivery_status, :string, null: false, default: "disabled")
      timestamps(type: :utc_datetime_usec)
    end

    create(index(:bot_messages, [:source_session_id, :generation]))
    create(index(:bot_messages, [:session_id, :status]))
    create(index(:bot_messages, [:source_session_id, :recipient_id, :thread_mode]))
    create(index(:bot_messages, [:parent_id]))
    create(index(:bot_messages, [:delivery_status, :status]))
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
