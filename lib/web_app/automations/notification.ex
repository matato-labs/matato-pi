defmodule WebApp.Automations.Notification do
  use Ecto.Schema

  schema "automation_notifications" do
    field(:source_key, :string)
    field(:binding_id, :integer)
    field(:binding_epoch, :integer)
    field(:profile, :boolean)
    field(:state, :string, default: "executing")
    field(:result, :map)
    field(:error, :string)
    timestamps(type: :utc_datetime_usec)
  end
end
