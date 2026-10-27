defmodule WebApp.Sessions.Turn do
  @moduledoc false
  use Ecto.Schema

  @primary_key {:id, :string, autogenerate: false}
  schema "session_turns" do
    field(:session_id, :string)
    field(:source_key, :string)
    field(:source_kind, :string)
    field(:input, :map)
    field(:status, :string)
    field(:started_at, :utc_datetime_usec)
    field(:result, :map)
    field(:response, :map)
    field(:error, :string)
    timestamps(type: :utc_datetime_usec)
  end
end
