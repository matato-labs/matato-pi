defmodule WebApp.Repo.Migrations.AddTurnStart do
  use Ecto.Migration

  def change do
    alter table(:session_turns) do
      add(:started_at, :utc_datetime_usec)
    end
  end
end
