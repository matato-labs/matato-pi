defmodule WebApp.Sessions.CatalogTest do
  use ExUnit.Case, async: true

  alias WebApp.Sessions.Catalog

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
      %{"id" => "untitled", "source" => "automation", "created_at" => "created"},
      %{"id" => "named", "source" => "automation", "name" => "Named", "updated_at" => "updated"},
      %{
        "id" => "empty",
        "source" => "automation",
        "name" => "",
        "status" => "",
        "updated_at" => ""
      }
    ]

    groups =
      Catalog.automation_groups(records, [
        %{id: 1, job_name: "Named", enabled: true, monitor: true},
        %{id: 2, job_name: "Untitled session", enabled: true, monitor: true},
        %{id: 3, job_name: "", enabled: true, monitor: true}
      ])

    assert [%{sessions: [named]}, %{sessions: [untitled]}, %{sessions: [empty]}] = groups
    assert named.title == "Named"
    assert untitled.title == "Untitled session"
    assert untitled.status == "interrupted"
    assert untitled.last_activity == "created"
    assert empty.title == "" and empty.status == ""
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
