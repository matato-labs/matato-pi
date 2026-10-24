defmodule WebApp.Coordination.Assignment do
  use Ecto.Schema

  @primary_key {:id, :string, autogenerate: false}
  schema "coordination_assignments" do
    field(:root_id, :string)
    field(:parent_id, :string)
    field(:source_session_id, :string)
    field(:source_agent_id, :integer)
    field(:generation, :string)
    field(:recipient_id, :integer)
    field(:session_id, :string)
    field(:brief, :string)
    field(:options, :map, default: %{})
    field(:status, :string)
    field(:result, :string)
    field(:depth, :integer, default: 0)
    field(:attempts, :integer, default: 0)
    field(:wakes, :integer, default: 0)
    field(:started, :boolean, default: false)
    field(:message_offset, :integer, default: 0)
    timestamps(type: :utc_datetime_usec)
  end
end
