defmodule WebApp.Channels.Part do
  use Ecto.Schema

  @primary_key false
  embedded_schema do
    field(:position, :integer)
    field(:text, :string)
    field(:payload, :map, default: %{})
    field(:state, :string, default: "pending")
    field(:message_key, :string)
    field(:attempts, :integer, default: 0)
    embeds_many(:history, WebApp.Channels.Attempt, on_replace: :delete)
    timestamps(type: :utc_datetime_usec)
  end
end
