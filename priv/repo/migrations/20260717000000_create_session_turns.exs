defmodule WebApp.Repo.Migrations.CreateSessionTurns do
  use Ecto.Migration

  def change do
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
