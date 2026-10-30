defmodule WebApp.Sessions.Catalog do
  def automation_groups(_records, automations) do
    automations
    |> Enum.filter(&(not is_nil(&1.agent_id)))
    |> Enum.map(fn automation ->
      %{
        id: automation.id,
        agent_id: automation.agent_id,
        session_id: automation.session_id,
        label: automation.job_name
      }
    end)
  end
end
