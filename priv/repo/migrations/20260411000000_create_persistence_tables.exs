defmodule WebApp.Repo.Migrations.CreatePersistenceTables do
  use Ecto.Migration

  def change do
    create table(:settings, primary_key: false) do
      add(:id, :integer, primary_key: true, check: %{name: "settings_singleton", expr: "id = 1"})
      add(:provider, :string)
      add(:model, :string)
      add(:thinking_level, :string, null: false, default: "off")
    end

    execute("INSERT INTO settings (id) VALUES (1)", "DELETE FROM settings WHERE id = 1")

    create table(:agents) do
      add(:key, :string, null: false)
      add(:name, :string, null: false)
      add(:avatar_ref, :string)
      add(:instructions, :text, null: false, default: "")
      add(:provider, :string)
      add(:model, :string)
      add(:thinking_level, :string)
      add(:enabled, :boolean, null: false, default: true)

      add(:archived_at, :utc_datetime_usec,
        check: %{name: "agents_archived_disabled", expr: "archived_at IS NULL OR enabled = 0"}
      )

      timestamps(type: :utc_datetime_usec)
    end

    create(unique_index(:agents, [:key]))
    create(index(:agents, [:archived_at, :enabled, :name, :id]))

    create table(:remote_sessions, primary_key: false) do
      add(:id, :string, primary_key: true)
      add(:name, :string, null: false)
      add(:session_file, :string)
      add(:pi_session_id, :string)
      add(:agent_id, references(:agents, on_delete: :restrict))
      add(:pinned_at, :utc_datetime_usec)
      add(:archived_at, :utc_datetime_usec)
      add(:last_read_at, :utc_datetime_usec)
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
      add(:daily_session, :boolean, null: false, default: false)
      add(:model, :string)
      add(:thinking_level, :string)
      add(:can_launch_sub_agents, :boolean, null: false, default: false)
      timestamps(type: :utc_datetime)
    end

    create(unique_index(:automations, [:job_name]))
    create(index(:automations, [:agent_id]))
  end
end
