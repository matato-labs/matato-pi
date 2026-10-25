defmodule WebApp.Repo.Migrations.CreatePersistenceTables do
  use Ecto.Migration

  def change do
    create table(:settings, primary_key: false) do
      add(:id, :integer, primary_key: true, check: %{name: "settings_singleton", expr: "id = 1"})
      add(:model, :string)
      add(:thinking_level, :string, null: false, default: "off")
      timestamps(type: :utc_datetime_usec)
    end

    execute(
      "INSERT INTO settings (id, inserted_at, updated_at) VALUES (1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      "DELETE FROM settings WHERE id = 1"
    )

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
end
