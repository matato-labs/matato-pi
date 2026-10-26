defmodule WebApp.Channels.Part do
  use Ecto.Schema

  schema "channel_parts" do
    field(:delivery_id, :integer)
    field(:position, :integer)
    field(:text, :string)
    field(:payload, :map, default: %{})
    field(:state, :string, default: "pending")
    field(:message_key, :string)
    field(:attempts, :integer, default: 0)
    timestamps(type: :utc_datetime_usec)
  end
end
