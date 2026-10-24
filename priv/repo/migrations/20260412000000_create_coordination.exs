defmodule WebApp.Data.Repo.Migrations.CreateCoordination do
  use Ecto.Migration

  def change do
    create table(:coordination_assignments, primary_key: false) do
      add(:id, :string, primary_key: true)
      add(:root_id, :string, null: false)
      add(:parent_id, :string)
      add(:source_session_id, :string, null: false)
      add(:source_agent_id, :integer, null: false)
      add(:generation, :string, null: false)
      add(:recipient_id, :integer, null: false)
      add(:session_id, :string)
      add(:brief, :text, null: false)
      add(:options, :map, null: false, default: %{})
      add(:status, :string, null: false)
      add(:result, :text)
      add(:depth, :integer, null: false, default: 0)
      add(:attempts, :integer, null: false, default: 0)
      add(:wakes, :integer, null: false, default: 0)
      add(:started, :boolean, null: false, default: false)
      add(:message_offset, :integer, null: false, default: 0)
      timestamps(type: :utc_datetime_usec)
    end

    create(index(:coordination_assignments, [:source_session_id, :generation]))
    create(index(:coordination_assignments, [:session_id, :status]))
    create(index(:coordination_assignments, [:root_id]))

    create table(:coordination_threads) do
      add(:source_session_id, :string, null: false)
      add(:recipient_id, :integer, null: false)
      add(:session_id, :string, null: false)
      timestamps(type: :utc_datetime_usec)
    end

    create(unique_index(:coordination_threads, [:source_session_id, :recipient_id]))

    create table(:coordination_events) do
      add(:assignment_id, :string, null: false)
      add(:kind, :string, null: false)
      add(:data, :map, null: false, default: %{})
      timestamps(type: :utc_datetime_usec)
    end

    create table(:coordination_inbox) do
      add(:assignment_id, :string, null: false)
      add(:source_session_id, :string, null: false)
      add(:payload, :map, null: false)
      add(:status, :string, null: false, default: "pending")
      timestamps(type: :utc_datetime_usec)
    end

    create(unique_index(:coordination_inbox, [:assignment_id]))
  end
end
