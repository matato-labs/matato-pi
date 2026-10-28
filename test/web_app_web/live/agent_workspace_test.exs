defmodule WebAppWeb.AgentWorkspaceTest do
  use WebAppWeb.ConnCase, async: false

  setup :authenticate_administrator

  import Phoenix.LiveViewTest
  alias WebApp.{Agents, Sessions}
  alias WebApp.Data.Repo
  alias WebApp.Sessions.Store

  setup do
    suffix = System.unique_integer([:positive])
    {:ok, agent} = Agents.create(%{name: "Support #{suffix}"})
    {:ok, other} = Agents.create(%{name: "Specialist #{suffix}"})

    on_exit(fn ->
      Repo.delete!(agent)
      Repo.delete!(other)
    end)

    %{agent: agent, other: other}
  end

  test "creates, validates, edits and archives an agent", %{conn: conn} do
    name = "New#{System.unique_integer([:positive])}"
    {:ok, view, _} = live(conn, "/agents/new")

    view
    |> form("#agent-form", profile: %{name: "  "})
    |> render_submit()

    assert has_element?(view, "#agent-form .text-error")
    assert has_element?(view, "#agent-form [name='profile[name]'][required]")
    assert has_element?(view, "#agent-form textarea[name='profile[instructions]']")

    for field <- ~w(key avatar_ref provider model thinking_level enabled) do
      refute has_element?(view, "#agent-form [name='profile[#{field}]']")
    end

    refute Enum.any?(Agents.list(), &(&1.name == name))

    view
    |> form("#agent-form",
      profile: %{
        name: " #{name} ",
        instructions: "Help carefully"
      }
    )
    |> render_submit()

    profile = Enum.find(Agents.list(), &(&1.name == name))
    on_exit(fn -> Repo.delete!(profile) end)
    assert_redirect(view, "/?agent=#{profile.id}")
    assert profile.instructions == "Help carefully"
    assert is_nil(profile.thinking_level)
    assert is_nil(profile.archived_at)
    assert is_nil(profile.model)
    assert is_nil(profile.avatar_ref)
    {:ok, workspace, _} = live(conn, "/?agent=#{profile.id}")
    assert has_element?(workspace, "#select-agent-#{profile.id}", "NE")

    {:ok, edit, _} = live(conn, "/agents/#{profile.id}/edit")
    refute has_element?(edit, "#agent-form [name='profile[key]']")
    refute has_element?(edit, "#agent-form [name='profile[enabled]']")
    assert has_element?(edit, "#agent-form [name='profile[name]']:not([readonly])")
    refute has_element?(edit, "#agent-form [name*='project']")
    edit |> form("#agent-form", profile: %{name: "Renamed Agent Extra"}) |> render_submit()
    assert Agents.get(profile.id).name == "Renamed Agent Extra"
    assert is_nil(Agents.get(profile.id).archived_at)

    {:ok, renamed, _} = live(conn, "/?agent=#{profile.id}")
    assert has_element?(renamed, "#select-agent-#{profile.id}", "RA")

    {:ok, edit, _} = live(conn, "/agents/#{profile.id}/edit")
    edit |> element("#archive-agent") |> render_click()
    assert Agents.get(profile.id).archived_at
    assert_redirect(edit, "/agents")
  end

  test "scopes the session list and confirms deletion without losing unassigned access",
       %{conn: conn, agent: agent, other: other} do
    id = record(agent.id, "Needle conversation")
    other_id = record(other.id, "Other conversation")
    unassigned = record(nil, "Unassigned conversation")
    {:ok, view, _} = live(conn, "/?agent=#{agent.id}")
    assert has_element?(view, "#select-agent-#{agent.id}[aria-current='page']")
    assert has_element?(view, "#conversation-#{id}")
    refute has_element?(view, "#conversation-#{other_id}")
    refute has_element?(view, "#conversation-#{unassigned}")
    refute has_element?(view, "#workspace-session-groups")

    refute has_element?(view, "#conversation-search")
    refute has_element?(view, "#toggle-archived")
    refute has_element?(view, "#more-conversations")
    refute has_element?(view, "main h1")
    assert has_element?(view, "#start-general-button")

    view |> element("#delete-session-#{id}") |> render_click()
    assert Sessions.get(id)
    assert has_element?(view, "#confirm-delete-session-#{id}")
    view |> element("#confirm-delete-session-#{id}") |> render_click()
    refute Sessions.get(id)
    refute has_element?(view, "#conversation-#{id}")
    assert Sessions.get(other_id)
    assert Sessions.get(unassigned)

    {:ok, root, _} = live(conn, "/")
    assert has_element?(root, "#conversation-#{unassigned}")
    refute has_element?(root, "#conversation-#{id}")
    {:ok, refreshed, _} = live(conn, "/?agent=#{agent.id}")
    assert has_element?(refreshed, "#select-agent-#{agent.id}[aria-current='page']")
  end

  test "deletes a failed automation session with a missing transcript", %{
    conn: conn,
    agent: agent
  } do
    id = record(agent.id, "Failed automation")
    path = Path.join(Application.fetch_env!(:web_app, :session_dir), "missing-#{id}.jsonl")
    refute File.exists?(path)

    {:ok, _} =
      Store.update(id, %{source: "automation", status: "error", session_file: path})

    {:ok, view, _} = live(conn, "/?agent=#{agent.id}")
    view |> element("#delete-session-#{id}") |> render_click()
    assert Sessions.get(id)
    view |> element("#confirm-delete-session-#{id}") |> render_click()

    refute Sessions.get(id)
    refute has_element?(view, "#conversation-#{id}")
    {:ok, refreshed, _} = live(conn, "/?agent=#{agent.id}")
    refute has_element?(refreshed, "#conversation-#{id}")
  end

  test "keeps the agent rail separate from the right menu", %{conn: conn, agent: agent} do
    {:ok, view, _} = live(conn, "/?agent=#{agent.id}")
    assert has_element?(view, "#agent-rail + #session-sidebar")
    assert has_element?(view, "#session-sidebar #conversations")
    refute has_element?(view, "#session-sidebar #agent-rail")
    assert has_element?(view, "#mobile-menu-button[aria-expanded='false']")
    view |> element("#mobile-menu-button") |> render_click()
    assert has_element?(view, "#mobile-menu-button[aria-expanded='true']")
    view |> element("#mobile-sidebar-backdrop") |> render_click()
    assert has_element?(view, "#mobile-menu-button[aria-expanded='false']")
  end

  test "pages beyond the first hundred conversations", %{conn: conn, agent: agent} do
    for number <- 1..101, do: record(agent.id, "Conversation #{number}")
    {:ok, view, _} = live(conn, "/?agent=#{agent.id}")
    assert has_element?(view, "#conversations > div:nth-of-type(50)")
    refute has_element?(view, "#conversations > div:nth-of-type(51)")
    assert has_element?(view, "#previous-conversations[disabled]")
    view |> element("#more-conversations") |> render_click()
    assert has_element?(view, "#conversations > div:nth-of-type(50)")
    view |> element("#more-conversations") |> render_click()
    assert has_element?(view, "#conversations > div:nth-of-type(1)")
    refute has_element?(view, "#conversations > div:nth-of-type(2)")
    assert has_element?(view, "#more-conversations[disabled]")
    view |> element("#previous-conversations") |> render_click()
    assert has_element?(view, "#conversations > div:nth-of-type(50)")
  end

  test "offline render derives its agent and never starts Pi", %{conn: conn, agent: agent} do
    id = record(agent.id, "Offline conversation")
    before = Sessions.get(id)
    root = Path.join(System.tmp_dir!(), "pi-render-#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    marker = Path.join(root, "launched")
    sentinel = Path.join(root, "pi")
    File.write!(sentinel, "#!/bin/sh\ntouch '#{marker}'\nexit 1\n")
    File.chmod!(sentinel, 0o700)
    previous_path = System.fetch_env!("PATH")
    System.put_env("PATH", root <> ":" <> previous_path)

    on_exit(fn ->
      System.put_env("PATH", previous_path)
      File.rm_rf!(root)
    end)

    {:ok, view, _} = live(conn, "/sessions/#{id}")
    assert has_element?(view, "#select-agent-#{agent.id}[aria-current='page']")
    assert has_element?(view, "#composer-form #composer-message[aria-label='Message']")
    assert has_element?(view, "#composer-send[disabled]")
    view |> form("#composer-form", composer: %{message: "Draft only"}) |> render_change()
    assert has_element?(view, "#composer-send:not([disabled])")
    view |> element("#delete-session-#{id}") |> render_click()
    assert has_element?(view, "#confirm-delete-session-#{id}")
    assert Sessions.get(id)
    assert has_element?(view, "#resume-button")
    refute has_element?(view, "#model-select")
    refute File.exists?(marker)
    assert Sessions.get(id) == before
  end

  defp record(agent_id, name) do
    id = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)

    {:ok, _} =
      Store.create(%{
        id: id,
        name: name,
        agent_id: agent_id,
        source: "general",
        status: "stopped"
      })

    on_exit(fn -> Store.delete(id) end)
    id
  end
end
