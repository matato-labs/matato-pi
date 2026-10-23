defmodule WebApp.Sessions.Session do
  use Ecto.Schema
  import Ecto.Changeset

  @primary_key {:id, :string, autogenerate: false}
  schema "remote_sessions" do
    field(:name, :string)
    field(:project_path, :string)
    field(:relative_project, :string)
    field(:session_file, :string)
    field(:pi_session_id, :string)
    field(:source, :string, default: "web")
    field(:status, :string)
    field(:agent_id, :integer)
    field(:pinned_at, :utc_datetime_usec)
    field(:archived_at, :utc_datetime_usec)
    field(:last_read_at, :utc_datetime_usec)
    field(:last_activity_at, :utc_datetime_usec)
    timestamps(type: :utc_datetime)
  end

  def changeset(session, attributes) do
    session
    |> cast(attributes, [
      :id,
      :name,
      :project_path,
      :relative_project,
      :session_file,
      :pi_session_id,
      :source,
      :status,
      :agent_id,
      :pinned_at,
      :archived_at,
      :last_read_at,
      :last_activity_at
    ])
    |> validate_required([:id, :name, :project_path, :relative_project, :source, :status])
    |> foreign_key_constraint(:agent_id)
    |> unique_constraint(:session_file)
  end
end
