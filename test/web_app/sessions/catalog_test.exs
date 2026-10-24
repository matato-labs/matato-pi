defmodule WebApp.Sessions.CatalogTest do
  use ExUnit.Case, async: true

  alias WebApp.Sessions.Catalog

  test "flattens unassigned nonautomation sessions regardless of provenance" do
    records = [
      session("web", "2026-01-01", "web"),
      session("general", "2026-01-03", "general"),
      session("extension", "2026-01-02", "extension"),
      session("assigned", "2026-01-04", "general") |> Map.put("agent_id", 1),
      session("automation", "2026-01-05", "automation")
    ]

    assert Enum.map(Catalog.general_sessions(records), & &1.id) == ["general", "extension", "web"]

    for record <- Catalog.general_sessions(records) do
      refute Map.has_key?(record, :project_root)
      refute Map.has_key?(record, :project_label)
      refute Map.has_key?(record, :group_key)
    end
  end

  test "retains monitored automation history and status counts" do
    records = [
      session("general", "2026-01-01", "general"),
      session("running", "2026-01-02", "automation")
      |> Map.merge(%{"name" => "daily", "status" => "working"}),
      session("finished", "2026-01-03", "automation") |> Map.put("name", "daily"),
      session("failed", "2026-01-04", "automation")
      |> Map.merge(%{"name" => "daily", "status" => "failed"})
    ]

    assert [
             %{
               label: "daily",
               status_counts: %{working: 1, finished: 1, failed: 1},
               sessions: [%{id: "failed"}, %{id: "finished"}, %{id: "running"}]
             }
           ] =
             Catalog.automation_groups(records, [
               %{id: 7, job_name: "daily", enabled: true, monitor: true},
               %{id: 8, job_name: "unmonitored", enabled: true, monitor: false},
               %{id: 9, job_name: "disabled", enabled: false, monitor: true}
             ])

    assert Enum.map(Catalog.automation_runs(records, "daily"), & &1["id"]) == [
             "failed",
             "finished",
             "running"
           ]
  end

  test "normalizes missing metadata and preserves explicit empty values" do
    records = [
      %{"id" => "untitled", "created_at" => "created"},
      %{"id" => "named", "name" => "Named", "updated_at" => "updated"},
      %{"id" => "empty", "name" => "", "source" => "", "status" => "", "updated_at" => ""}
    ]

    assert [named, untitled, empty] = Catalog.general_sessions(records)
    assert named.title == "Named"
    assert untitled.title == "Untitled session"
    assert untitled.source == "web"
    assert untitled.status == "interrupted"
    assert untitled.last_activity == "created"
    assert empty.title == "" and empty.source == "" and empty.status == ""
    assert empty.last_activity == ""
  end

  defp session(id, created_at, source) do
    %{
      "id" => id,
      "name" => id,
      "created_at" => created_at,
      "source" => source,
      "status" => "settled"
    }
  end
end
