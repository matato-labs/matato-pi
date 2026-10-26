defmodule WebApp.Automations.TestRuntime do
  alias WebApp.Automations.Notification
  alias WebApp.Data.Repo

  def turn_by_source(key), do: Agent.get(__MODULE__, &Map.get(&1, key))

  def run_automation_result(_id, _name, _prompt, key) do
    %Notification{state: "executing", source_key: ^key} =
      Repo.get_by!(Notification, source_key: key)

    Agent.update(__MODULE__, &Map.put(&1, :executed, key))

    if Agent.get(__MODULE__, &Map.get(&1, :timeout, false)) do
      {:error, :timeout}
    else
      {:ok, %{turn_id: key, session_id: "fake", result: %{"text" => "Complete output"}}}
    end
  end
end
