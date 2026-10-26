defmodule WebApp.Channels.Delivery do
  use Ecto.Schema

  schema "channel_deliveries" do
    field(:connection_id, :integer)
    field(:binding_id, :integer)
    field(:source_key, :string)
    field(:purpose, :string)
    field(:connection_epoch, :integer)
    field(:binding_epoch, :integer)
    field(:destination, :map)
    field(:state, :string, default: "pending")
    field(:operation, :string, default: "send")
    field(:error, :string)
    timestamps(type: :utc_datetime_usec)
  end
end
