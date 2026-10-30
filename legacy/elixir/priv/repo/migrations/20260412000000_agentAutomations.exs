defmodule WebApp.Repo.Migrations.AgentAutomations do
  use Ecto.Migration

  def up do
    execute(fn ->
      %{rows: [[count]]} = repo().query!("SELECT count(*) FROM automations WHERE agent_id IS NULL")

      if count > 0 do
        raise "Assign an agent to or delete existing standalone automations before migrating"
      end
    end)

    alter table(:automations) do
      add(:session_id, :string)
    end

    execute("UPDATE automations SET session_id = lower(hex(randomblob(6)))")

    execute("""
    INSERT INTO remote_sessions (id, name, agent_id, source, status, inserted_at, updated_at)
    SELECT session_id, job_name, agent_id, 'automation', 'idle', inserted_at, updated_at
    FROM automations
    """)

    rename(table(:automations), to: table(:legacyAutomations))

    create table(:automations) do
      add(:agent_id, references(:agents, on_delete: :restrict), null: false)
      add(:session_id, references(:remote_sessions, type: :string), null: false)
      add(:job_name, :string, null: false)
      add(:enabled, :boolean, null: false, default: true)
      add(:schedule, :string, null: false)
      add(:user_prompt, :text, null: false)
      add(:can_overlap, :boolean, null: false, default: false)
      timestamps(type: :utc_datetime)
    end

    execute("""
    INSERT INTO automations (id, agent_id, session_id, job_name, enabled, schedule,
      user_prompt, can_overlap, inserted_at, updated_at)
    SELECT id, agent_id, session_id, job_name, enabled, schedule,
      user_prompt, can_overlap, inserted_at, updated_at
    FROM legacyAutomations
    """)

    drop(table(:legacyAutomations))
    create(unique_index(:automations, [:job_name]))
    create(index(:automations, [:agent_id]))
    create(unique_index(:automations, [:session_id]))
  end

  def down do
    raise "Agent automation migration cannot restore removed execution settings"
  end
end
