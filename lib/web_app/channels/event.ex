defmodule WebApp.Channels.Event do
  use Ecto.Schema

  schema "channel_events" do
    field(:connection_id, :integer)
    field(:binding_id, :integer)
    field(:event_key, :string)
    field(:connection_epoch, :integer)
    field(:binding_epoch, :integer)
    field(:payload, :map)
    field(:prepared_input, :map)
    field(:media_artifacts, :map, default: %{})
    field(:state, :string, default: "pending")
    field(:turn_id, :string)
    field(:admission_session_id, :string)
    field(:interaction_ack_state, :string)
    field(:error, :string)
    timestamps(type: :utc_datetime_usec)
  end
end
