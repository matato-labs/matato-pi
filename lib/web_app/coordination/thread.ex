defmodule WebApp.Coordination.Thread do
  use Ecto.Schema

  schema "coordination_threads" do
    field(:source_session_id, :string)
    field(:recipient_id, :integer)
    field(:session_id, :string)
    timestamps(type: :utc_datetime_usec)
  end
end
