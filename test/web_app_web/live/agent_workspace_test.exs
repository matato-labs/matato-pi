defmodule WebAppWeb.AgentWorkspaceTest do
  use WebAppWeb.ConnCase, async: false

  import Phoenix.LiveViewTest
  alias WebApp.{Agents, Sessions}
  alias WebApp.Data.Repo
  alias WebApp.Sessions.Store

  setup do
    suffix = System.unique_integer([:positive])
    {:ok, agent} = Agents.create(%{name: "Support #{suffix}", key: "support-#{suffix}"})
    {:ok, other} = Agents.create(%{name: "Specialist #{suffix}", key: "specialist-#{suffix}"})

    on_exit(fn ->
      Repo.delete!(agent)
      Repo.delete!(other)
    end)

    %{agent: agent, other: other}
  end

  test "creates, validates, edits and archives an agent", %{conn: conn} do
    key = "new-#{System.unique_integer([:positive])}"
    {:ok, view, _} = live(conn, "/agents/new")

    view
    |> form("#agent-form", profile: %{name: "New", key: key, provider: "only-provider"})
    |> render_submit()

    assert has_element?(view, "#agent-form [name='profile[model]']")
    refute Enum.any?(Agents.list(), &(&1.key == key))

    view
    |> form("#agent-form",
      profile: %{
        name: "New",
        key: key,
        instructions: "Help carefully",
        avatar_ref: "NW",
        provider: "",
        model: "",
        thinking_level: "max"
      }
    )
    |> render_submit()

    profile = Enum.find(Agents.list(), &(&1.key == key))
    on_exit(fn -> Repo.delete!(profile) end)
    assert_redirect(view, "/?agent=#{profile.id}")
    assert profile.instructions == "Help carefully"
    assert profile.thinking_level == "max"
    assert profile.avatar_ref == "NW"
    {:ok, workspace, _} = live(conn, "/?agent=#{profile.id}")
    assert has_element?(workspace, "#select-agent-#{profile.id}", "NW")

    {:ok, edit, _} = live(conn, "/agents/#{profile.id}/edit")
    assert has_element?(edit, "#agent-form [name='profile[key]'][readonly]")
    edit |> form("#agent-form", profile: %{name: "Renamed", enabled: false}) |> render_submit()
    assert Agents.get(profile.id).name == "Renamed"
    refute Agents.get(profile.id).enabled

    {:ok, edit, _} = live(conn, "/agents/#{profile.id}/edit")
    edit |> element("#archive-agent") |> render_click()
    assert Agents.get(profile.id).archived_at
    assert_redirect(edit, "/agents")
  end

  test "scopes URL selection, search, pin, archive and restore without losing unassigned access",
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

    view |> element("#pin-conversation-#{id}") |> render_click()
    assert Sessions.get(id)["pinned_at"]
    assert has_element?(view, "#pin-conversation-#{id}[aria-label='Unpin conversation']")
    view |> element("#pin-conversation-#{id}") |> render_click()
    refute Sessions.get(id)["pinned_at"]

    view |> form("#conversation-search", conversations: %{search: "absent"}) |> render_change()
    refute has_element?(view, "#conversation-#{id}")
    view |> form("#conversation-search", conversations: %{search: "Needle"}) |> render_change()
    assert has_element?(view, "#conversation-#{id}")

    view |> element("#archive-conversation-#{id}") |> render_click()
    assert Sessions.get(id)["archived_at"]
    refute has_element?(view, "#conversation-#{id}")
    view |> element("#toggle-archived") |> render_click()
    assert has_element?(view, "#conversation-#{id}")
    view |> element("#archive-conversation-#{id}") |> render_click()
    refute Sessions.get(id)["archived_at"]
    refute has_element?(view, "#conversation-#{id}")

    {:ok, root, _} = live(conn, "/")
    assert has_element?(root, "#conversation-#{unassigned}")
    refute has_element?(root, "#conversation-#{id}")
    {:ok, refreshed, _} = live(conn, "/?agent=#{agent.id}")
    assert has_element?(refreshed, "#select-agent-#{agent.id}[aria-current='page']")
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
    assert has_element?(view, "#resume-button")
    refute has_element?(view, "#model-select")
    refute File.exists?(marker)
    assert Sessions.get(id)["last_read_at"]
  end

  defp record(agent_id, name) do
    id = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)

    {:ok, _} =
      Store.create(%{
        id: id,
        name: name,
        agent_id: agent_id,
        project_path: Store.config_root!(),
        relative_project: ".",
        source: "general",
        status: "stopped"
      })

    on_exit(fn -> Store.delete(id) end)
    id
  end
end
