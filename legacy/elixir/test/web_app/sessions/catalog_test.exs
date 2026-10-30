defmodule WebApp.Sessions.CatalogTest do
  use ExUnit.Case, async: true

  alias WebApp.Sessions.Catalog

  test "automation navigation uses dedicated session IDs, including disabled jobs" do
    assert [
             %{id: 7, agent_id: 1, session_id: "dedicated", label: "Daily"},
             %{id: 8, agent_id: 2, session_id: "disabled", label: "Paused"}
           ] =
             Catalog.automation_groups([], [
               %{id: 7, agent_id: 1, session_id: "dedicated", job_name: "Daily", enabled: true},
               %{id: 8, agent_id: 2, session_id: "disabled", job_name: "Paused", enabled: false}
             ])
  end
end
