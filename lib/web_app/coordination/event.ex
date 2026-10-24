defmodule WebApp.Coordination.Event do
  use Ecto.Schema

  schema "coordination_events" do
    field(:assignment_id, :string)
    field(:kind, :string)
    field(:data, :map)
    timestamps(type: :utc_datetime_usec)
  end
end
