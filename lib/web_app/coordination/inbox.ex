defmodule WebApp.Coordination.Inbox do
  use Ecto.Schema

  schema "coordination_inbox" do
    field(:assignment_id, :string)
    field(:source_session_id, :string)
    field(:payload, :map)
    field(:status, :string)
    timestamps(type: :utc_datetime_usec)
  end
end
