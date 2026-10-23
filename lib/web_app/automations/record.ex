defmodule WebApp.Automations.Record do
  use Ecto.Schema
  import Ecto.Changeset

  schema "automations" do
    field(:agent_id, :id)
    field(:job_name, :string)
    field(:enabled, :boolean, default: true)
    field(:schedule, :string)
    field(:user_prompt, :string)
    field(:daily_session, :boolean, default: false)
    field(:can_overlap, :boolean, default: false)
    field(:model, :string)
    field(:thinking_level, :string)
    field(:can_launch_sub_agents, :boolean, default: false)
    field(:monitor, :boolean, default: false)
    field(:use_skill, :boolean, default: false)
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
      :daily_session,
      :can_overlap,
      :model,
      :thinking_level,
      :can_launch_sub_agents,
      :monitor,
      :use_skill
    ])
    |> validate_required([
      :job_name,
      :enabled,
      :schedule,
      :user_prompt,
      :daily_session,
      :can_overlap,
      :can_launch_sub_agents,
      :monitor,
      :use_skill
    ])
    |> validate_inclusion(:thinking_level, ~w(off minimal low medium high xhigh max))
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
