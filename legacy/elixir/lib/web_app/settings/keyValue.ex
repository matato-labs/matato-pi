defmodule WebApp.Settings.KeyValue do
  use Ecto.Schema

  @primary_key {:key, :string, autogenerate: false}
  schema "configuration" do
    field(:value, :map)
    timestamps(type: :utc_datetime_usec)
  end
end
