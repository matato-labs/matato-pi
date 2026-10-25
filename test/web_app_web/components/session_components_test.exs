defmodule WebAppWeb.SessionComponentsTest do
  use ExUnit.Case, async: true

  import Phoenix.LiveViewTest

  alias Phoenix.LiveView.LiveStream
  alias WebAppWeb.SessionComponents

  test "shows streamed conversations without legacy session groups or plugin controls" do
    document = sidebar([%{"id" => "general-1", "name" => "New session"}])

    assert Enum.count(
             LazyHTML.query(document, "#session-sidebar button[phx-click='start_general']")
           ) ==
             1

    assert Enum.count(
             LazyHTML.query(document, "#conversation-general-1 a[href='/sessions/general-1']")
           ) ==
             1

    assert Enum.empty?(
             LazyHTML.query(document, "#general-sessions, #workspace-session-groups, #bots")
           )

    assert Enum.empty?(LazyHTML.query(document, "a[href='/plugins']"))
  end

  test "historical conversations remain clickable in the streamed sidebar" do
    document =
      sidebar([
        %{"id" => "historicalId", "name" => "Conversation", "source" => "bot_chat"}
      ])

    assert document
           |> LazyHTML.query("#conversation-historicalId a[href='/sessions/historicalId']")
           |> Enum.count() == 1
  end

  test "renders one automation link with status counts and no run links" do
    document =
      sidebar([], [
        %{
          id: 12,
          agent_id: nil,
          label: "Daily review",
          count: 4,
          status_counts: %{working: 1, finished: 2, failed: 1}
        }
      ])

    link = LazyHTML.query(document, "#automation-12[href='/automations/12']")
    assert Enum.count(link) == 1
    assert LazyHTML.text(link) =~ "Daily review"
    assert LazyHTML.text(link) =~ "1 working · 2 finished · 1 failed"
    assert Enum.empty?(LazyHTML.query(document, "a[href^='/automation-runs/']"))
  end

  defp sidebar(conversations, automation_groups \\ []) do
    render_component(&SessionComponents.sidebar/1,
      agent_navigation: %{
        agents: [],
        selected_agent_id: nil,
        selected_agent: nil,
        conversation_offset: 0,
        conversation_count: length(conversations),
        conversation_limit: 50
      },
      conversations:
        LiveStream.new(:conversations, "0", conversations, dom_id: &"conversation-#{&1["id"]}"),
      automation_groups: automation_groups,
      mobile_sidebar_open: false
    )
    |> LazyHTML.from_fragment()
  end
end
