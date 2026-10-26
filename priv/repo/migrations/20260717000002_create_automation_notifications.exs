defmodule WebApp.Data.Repo.Migrations.CreateAutomationNotifications do
  use Ecto.Migration

  def change do
    alter table(:automations) do
      add(:notification_binding_id, references(:channel_bindings, on_delete: :restrict))
    end

    create table(:automation_notifications) do
      add(:source_key, :string, null: false)
      add(:binding_id, references(:channel_bindings, on_delete: :restrict), null: false)
      add(:binding_epoch, :integer, null: false)
      add(:profile, :boolean, null: false)
      add(:state, :string, null: false, default: "executing")
      add(:result, :map)
      add(:error, :text)
      timestamps(type: :utc_datetime_usec)
    end

    create(unique_index(:automation_notifications, [:source_key]))
  end
end
