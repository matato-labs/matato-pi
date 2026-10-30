defmodule WebAppWeb.AutomationNavigationLiveTest do
  use WebAppWeb.ConnCase, async: false

  setup :authenticate_administrator

  import Phoenix.LiveViewTest

  alias WebApp.{Agents, Automations}
  alias WebApp.Data.Repo

  setup do
    suffix = System.unique_integer([:positive])
    {:ok, agent} = Agents.create(%{name: "Owner #{suffix}"})
    {:ok, other} = Agents.create(%{name: "Other #{suffix}"})

    on_exit(fn ->
      for owner <- [agent, other] do
        for automation <- Automations.list(),
            automation.agent_id == owner.id,
            do: Automations.delete(automation.id)

        for session <- WebApp.Sessions.list_for_agent(owner.id),
            do: WebApp.Sessions.delete(session["id"])

        Repo.delete!(owner)
      end
    end)

    %{agent: agent, other: other}
  end

  test "links only the selected agent's automations directly to persistent sessions", %{
    conn: conn,
    agent: agent,
    other: other
  } do
    owned = automation(agent.id)
    other_owned = automation(other.id)
    {:ok, view, _} = live(conn, "/?agent=#{agent.id}")

    assert has_element?(
             view,
             "#automation-session-groups #automation-#{owned.id}[href='/sessions/#{owned.session_id}']",
             owned.job_name
           )

    refute has_element?(view, "#automation-#{other_owned.id}")
    refute has_element?(view, "#automation-#{owned.id} span + span")
    refute has_element?(view, "a[href^='/automations/'], a[href^='/automation-runs/']")

    view |> element("#automation-#{owned.id}") |> render_click()
    assert_redirect(view, "/sessions/#{owned.session_id}")
    {:ok, session, _} = live(conn, "/sessions/#{owned.session_id}")

    assert has_element?(session, "#automation-#{owned.id}[aria-current='page']")
    assert has_element?(session, "#select-agent-#{agent.id}[aria-current='page']")
  end

  test "keeps disabled automations accessible under agents, not unassigned conversations", %{
    conn: conn,
    agent: agent
  } do
    owned = automation(agent.id)
    {:ok, _} = Automations.update(owned.id, %{enabled: false})
    {:ok, global, _} = live(conn, "/")
    refute has_element?(global, "#automation-session-groups")

    {:ok, view, _} = live(conn, "/?agent=#{agent.id}")
    assert has_element?(view, "#automation-#{owned.id}[href='/sessions/#{owned.session_id}']")
  end

  test "removes automation detail and run-history routes" do
    for path <- ["/automations/1", "/automation-runs/1"] do
      assert Phoenix.Router.route_info(WebAppWeb.Router, "GET", path, "localhost") == :error
    end
  end

  defp automation(agent_id) do
    {:ok, automation} =
      Automations.create(%{
        job_name: "owned-#{agent_id}-#{System.unique_integer([:positive])}",
        agent_id: agent_id,
        enabled: true,
        schedule: "0 0 1 1 *",
        user_prompt: "Review"
      })

    automation
  end
end
