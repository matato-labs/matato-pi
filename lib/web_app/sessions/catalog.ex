defmodule WebApp.Sessions.Catalog do
  def general_sessions(records) do
    records
    |> Enum.filter(&(is_nil(&1["agent_id"]) and &1["source"] != "automation"))
    |> Enum.map(&normalize/1)
    |> sort_runs()
  end

  def automation_groups(records, automations) do
    runs =
      records
      |> Enum.filter(&(&1["source"] == "automation"))
      |> Enum.map(&normalize/1)
      |> Enum.group_by(& &1.title)

    automations
    |> Enum.filter(&(not is_nil(Map.get(&1, :agent_id)) or (&1.enabled and &1.monitor)))
    |> Enum.map(fn automation ->
      automation_runs = runs |> Map.get(automation.job_name, []) |> sort_runs()

      %{
        key: automation.id,
        id: automation.id,
        agent_id: Map.get(automation, :agent_id),
        label: automation.job_name,
        count: length(automation_runs),
        status_counts: Enum.frequencies_by(automation_runs, &status_group(&1.status)),
        sessions: automation_runs
      }
    end)
  end

  def automation_runs(records, name) do
    records
    |> Enum.filter(&(&1["source"] == "automation" and &1["name"] == name))
    |> Enum.sort_by(&{&1["updated_at"] || &1["created_at"] || "", &1["id"]}, :desc)
  end

  defp status_group(status)
       when status in ["starting", "working", "waiting_for_input", "retrying", "compacting"],
       do: :working

  defp status_group("settled"), do: :finished
  defp status_group(_status), do: :failed

  defp normalize(record) do
    %{
      id: record["id"],
      source: record["source"] || "web",
      status: record["status"] || "interrupted",
      title: record["name"] || "Untitled session",
      last_activity: record["updated_at"] || record["created_at"] || ""
    }
  end

  defp sort_runs(runs), do: Enum.sort_by(runs, &{&1.last_activity, &1.id}, :desc)
end
