defmodule WebApp.Automations.Record do
  use Ecto.Schema
  import Ecto.Changeset

  schema "automations" do
    field(:agent_id, :id)
    field(:job_name, :string)
    field(:enabled, :boolean, default: true)
    field(:schedule, :string)
    field(:user_prompt, :string)
    field(:can_overlap, :boolean, default: false)
    field(:session_id, :string)
    timestamps(type: :utc_datetime)
  end

  def changeset(record, attributes) do
    record
    |> cast(attributes, [
      :agent_id,
      :job_name,
      :enabled,
      :schedule,
      :user_prompt,
      :can_overlap
    ])
    |> validate_required([
      :agent_id,
      :session_id,
      :job_name,
      :enabled,
      :schedule,
      :user_prompt,
      :can_overlap
    ])
    |> validate_schedule()
    |> validate_agent()
    |> unique_constraint(:job_name)
    |> foreign_key_constraint(:agent_id)
  end

  defp validate_agent(changeset) do
    case get_field(changeset, :agent_id) do
      nil ->
        changeset

      id ->
        if WebApp.Agents.get(id),
          do: changeset,
          else: add_error(changeset, :agent_id, "does not exist")
    end
  end

  defp validate_schedule(changeset) do
    validate_change(changeset, :schedule, fn :schedule, schedule ->
      case Crontab.CronExpression.Parser.parse(schedule, String.split(schedule) |> length() == 6) do
        {:ok, _schedule} -> []
        {:error, _reason} -> [schedule: "is invalid"]
      end
    end)
  end
end
