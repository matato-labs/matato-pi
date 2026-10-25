defmodule WebApp.Coordination.Message do
  use Ecto.Schema

  @primary_key {:id, :string, autogenerate: false}
  schema "bot_messages" do
    field(:parent_id, :string)
    field(:source_session_id, :string)
    field(:recipient_id, :integer)
    field(:session_id, :string)
    field(:generation, :string)
    field(:message, :string)
    field(:thread_mode, :string, default: "standing")
    field(:status, :string)
    field(:result, :string)
    field(:started, :boolean, default: false)
    field(:delivery_status, :string, default: "pending")
    timestamps(type: :utc_datetime_usec)
  end
end
