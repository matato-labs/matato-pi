defmodule WebApp.AutomationFixtures do
  alias WebApp.Automations

  def clear_automations do
    WebApp.Data.Repo.delete_all(Automations.Record)
    Phoenix.PubSub.broadcast(WebApp.PubSub, "automations", :changed)
    :ok
  end

  def automation_fixture(attributes \\ %{}) do
    {:ok, automation} =
      Automations.create(
        Map.merge(
          %{
            job_name: "automation-#{System.unique_integer([:positive])}",
            enabled: true,
            schedule: "* * * * *",
            user_prompt: "Run it",
            can_overlap: false,
            model: "model",
            thinking_level: "off",
            use_skill: true
          },
          attributes
        )
      )

    automation
  end
end
