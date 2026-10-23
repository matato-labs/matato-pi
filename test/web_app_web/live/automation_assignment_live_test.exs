defmodule WebAppWeb.AutomationAssignmentLiveTest do
  use WebAppWeb.ConnCase, async: false

  import Phoenix.LiveViewTest

  alias WebApp.{Agents, Automations}
  alias WebApp.Data.Repo

  setup do
    suffix = System.unique_integer([:positive])
    {:ok, agent} = Agents.create(%{name: "Owner #{suffix}", key: "owner-#{suffix}"})
    {:ok, other} = Agents.create(%{name: "Other #{suffix}", key: "other-#{suffix}"})

    on_exit(fn ->
      Repo.delete!(agent)
      Repo.delete!(other)
    end)

    %{agent: agent, other: other, automation: automation("assign-#{suffix}")}
  end

  test "assigns a bot, persists the selection and returns to Free", %{
    conn: conn,
    agent: agent,
    automation: automation
  } do
    {:ok, view, _} = live(conn, "/automations/#{automation.id}")
    assert has_element?(view, "#automation-assignment-form option[value='']", "Free (no bot)")
    assign_bot(view, agent.id)
    assert Automations.get(automation.id).agent_id == agent.id
    assert has_element?(view, "#automation-assignment-form option[value='#{agent.id}'][selected]")

    {:ok, refreshed, _} = live(conn, "/automations/#{automation.id}")

    assert has_element?(
             refreshed,
             "#automation-assignment-form option[value='#{agent.id}'][selected]"
           )

    assign_bot(refreshed, "")
    assert Automations.get(automation.id).agent_id == nil
    assert has_element?(refreshed, "#automation-assignment-form option[value=''][selected]")
  end

  test "shows validation errors and keeps the saved owner", %{
    conn: conn,
    agent: agent,
    automation: automation
  } do
    {:ok, _} = Automations.update(automation.id, %{"agent_id" => agent.id})
    {:ok, view, _} = live(conn, "/automations/#{automation.id}")

    for invalid <- ["invalid", "2147483647"] do
      render_submit(view, "assign_bot", %{"automation" => %{"agent_id" => invalid}})
      assert has_element?(view, "#automation-assignment-form .text-error")
      assert Automations.get(automation.id).agent_id == agent.id
    end

    assign_bot(view, "")
    assert Automations.get(automation.id).agent_id == nil
    refute has_element?(view, "#automation-assignment-form .text-error")
  end

  test "shows only the selected bot's automations and keeps Free global", %{
    conn: conn,
    agent: agent,
    other: other,
    automation: free
  } do
    owned = automation("owned-#{agent.id}", agent.id)
    other_owned = automation("owned-#{other.id}", other.id)
    {:ok, global, _} = live(conn, "/")
    assert has_element?(global, "#automation-session-groups #automation-#{free.id}")
    refute has_element?(global, "#automation-session-groups #automation-#{owned.id}")
    refute has_element?(global, "#automation-session-groups #automation-#{other_owned.id}")

    {:ok, bot, _} = live(conn, "/?agent=#{agent.id}")
    assert has_element?(bot, "#automation-session-groups #automation-#{owned.id}")
    refute has_element?(bot, "#automation-session-groups #automation-#{free.id}")
    refute has_element?(bot, "#automation-session-groups #automation-#{other_owned.id}")

    {:ok, editor, _} = live(conn, "/automations/#{free.id}")
    assign_bot(editor, agent.id)
    assert has_element?(bot, "#automation-session-groups #automation-#{free.id}")
    refute has_element?(global, "#automation-session-groups #automation-#{free.id}")
  end

  defp assign_bot(view, agent_id) do
    view
    |> form("#automation-assignment-form", automation: %{agent_id: to_string(agent_id)})
    |> render_submit()
  end

  defp automation(name, agent_id \\ nil) do
    {:ok, automation} =
      Automations.create(%{
        job_name: name,
        enabled: true,
        monitor: true,
        schedule: "0 0 1 1 *",
        user_prompt: "Review",
        model: "model",
        thinking_level: "off",
        agent_id: agent_id
      })

    on_exit(fn -> Automations.delete(automation.id) end)
    automation
  end
end
