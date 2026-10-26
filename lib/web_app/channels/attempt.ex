defmodule WebApp.Channels.Attempt do
  use Ecto.Schema

  schema "channel_attempts" do
    field(:part_id, :integer)
    field(:state, :string)
    field(:error, :string)
    timestamps(type: :utc_datetime_usec)
  end
end
