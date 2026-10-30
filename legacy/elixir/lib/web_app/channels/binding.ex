defmodule WebApp.Channels.Binding do
  use Ecto.Schema

  schema "channel_bindings" do
    field(:connection_id, :integer)
    field(:channel_key, :string)
    field(:guild_key, :string, default: "")
    field(:thread_key, :string, default: "")
    field(:scope_key, :string)
    field(:session_id, :string)
    field(:state, :string, default: "active")
    field(:epoch, :integer, default: 1)
    timestamps(type: :utc_datetime_usec)
  end
end
