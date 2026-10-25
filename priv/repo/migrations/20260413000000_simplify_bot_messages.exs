defmodule WebApp.Data.Repo.Migrations.SimplifyBotMessages do
  use Ecto.Migration

  def up do
    rename(table(:coordination_assignments), to: table(:bot_messages))
    rename(table(:bot_messages), :brief, to: :message)

    alter table(:bot_messages) do
      remove(:message_offset)
    end
  end

  def down do
    alter table(:bot_messages) do
      # Discarded offsets cannot be recovered.
      add(:message_offset, :integer, null: false, default: 0)
    end

    rename(table(:bot_messages), :message, to: :brief)
    rename(table(:bot_messages), to: table(:coordination_assignments))
  end
end
