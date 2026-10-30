defmodule WebApp.Channels.Attempt do
  use Ecto.Schema

  @primary_key false
  embedded_schema do
    field(:state, :string)
    field(:error, :string)
    timestamps(type: :utc_datetime_usec)
  end
end
