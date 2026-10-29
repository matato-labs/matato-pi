defmodule WebApp.AutomationFixtures do
  alias WebApp.{Agents, Automations, Sessions}
  alias WebApp.Data.Repo

  def clear_automations do
    WebApp.Data.Repo.delete_all(Automations.Record)
    Phoenix.PubSub.broadcast(WebApp.PubSub, "automations", :changed)
    :ok
  end

  def automation_fixture(attributes \\ %{}) do
    attributes =
      if Map.has_key?(attributes, :agent_id) do
        attributes
      else
        {:ok, agent} =
          Agents.create(%{name: "Automation fixture #{System.unique_integer([:positive])}"})

        ExUnit.Callbacks.on_exit(fn -> cleanup_agent(agent) end)

        Map.put(attributes, :agent_id, agent.id)
      end

    {:ok, automation} =
      Automations.create(
        Map.merge(
          %{
            job_name: "automation-#{System.unique_integer([:positive])}",
            enabled: true,
            schedule: "* * * * *",
            user_prompt: "Run it",
            can_overlap: false
          },
          attributes
        )
      )

    automation
  end

  defp cleanup_agent(agent) do
    for automation <- Automations.list(),
        automation.agent_id == agent.id,
        do: Automations.delete(automation.id)

    for session <- Sessions.list_for_agent(agent.id), do: Sessions.delete(session["id"])
    Repo.delete!(agent)
  end
end
