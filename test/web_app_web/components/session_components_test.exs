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

  test "renders one direct automation session link without run history" do
    document =
      sidebar(
        [],
        [
          %{
            id: 12,
            agent_id: 1,
            session_id: "dedicated",
            label: "Daily review"
          }
        ],
        1
      )

    link = LazyHTML.query(document, "#automation-12[href='/sessions/dedicated']")
    assert Enum.count(link) == 1
    assert LazyHTML.text(link) =~ "Daily review"
    refute LazyHTML.text(link) =~ "working"
    assert Enum.empty?(LazyHTML.query(document, "a[href^='/automation-runs/']"))
  end

  defp sidebar(conversations, automation_groups \\ [], agent_id \\ nil) do
    render_component(&SessionComponents.sidebar/1,
      agent_navigation: %{
        agents: [],
        selected_agent_id: agent_id,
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
