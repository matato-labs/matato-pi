defmodule WebApp.Sessions.MetadataTest do
  use ExUnit.Case, async: false
  alias WebApp.{Agents, Sessions}
  alias WebApp.Data.Repo
  alias WebApp.Sessions.{Session, Store}

  setup do
    {:ok, agent} =
      Agents.create(%{key: "metadata-#{System.unique_integer([:positive])}", name: "Metadata"})

    ids = for _ <- 1..4, do: Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)

    on_exit(fn ->
      import Ecto.Query
      Repo.delete_all(from(s in Session, where: s.id in ^ids))
      Repo.delete!(Agents.get(agent.id))
    end)

    for {id, index} <- Enum.with_index(ids) do
      {:ok, _session} =
        Store.create(%{
          id: id,
          name: "Conversation #{index}",
          project_path: Store.config_root!(),
          relative_project: ".",
          source: "general",
          status: "stopped",
          agent_id: if(index == 3, do: nil, else: agent.id),
          last_activity_at: DateTime.add(~U[2026-01-01 00:00:00.000000Z], index)
        })
    end

    %{agent: agent, ids: ids}
  end

  test "scopes, searches, pins and archives without mutating identity or activity", %{
    agent: agent,
    ids: [a, b, c, unassigned]
  } do
    Sessions.subscribe()
    assert Enum.map(Sessions.list_for_agent(agent.id), & &1["id"]) == [c, b, a]
    assert [%{"id" => ^b}] = Sessions.list_for_agent(agent.id, limit: 1, offset: 1)
    assert [%{"id" => ^a}] = Sessions.list_for_agent(agent.id, limit: 1, offset: 2)
    assert [] == Sessions.list_for_agent(agent.id, limit: 1, offset: 3)
    assert Enum.any?(Sessions.list_for_agent(nil), &(&1["id"] == unassigned))
    refute Enum.any?(Sessions.list_for_agent(nil), &(&1["id"] == a))
    assert [%{"id" => ^b}] = Sessions.list_for_agent(agent.id, search: "CONVERSATION 1", limit: 1)
    before = Sessions.get(a)

    assert {:ok, pinned} =
             Sessions.update_metadata(a, %{
               pinned_at: DateTime.utc_now(),
               agent_id: nil,
               session_file: "/forged",
               project_path: "/forged",
               source: "extension",
               status: "working"
             })

    assert_receive :changed

    for key <- ~w(agent_id session_file project relative_project source status last_activity_at) do
      assert pinned[key] == before[key]
    end

    assert Enum.map(Sessions.list_for_agent(agent.id), & &1["id"]) == [a, c, b]
    assert {:ok, read} = Sessions.mark_read(a)
    assert read["last_read_at"]
    assert read["last_activity_at"] == before["last_activity_at"]
    assert {:ok, _session} = Sessions.update_metadata(a, %{archived_at: DateTime.utc_now()})
    assert Enum.map(Sessions.list_for_agent(agent.id), & &1["id"]) == [c, b]
    assert [%{"id" => ^a}] = Sessions.list_for_agent(agent.id, archived: true)
    assert {:ok, _session} = Sessions.update_metadata(a, %{archived_at: nil, pinned_at: nil})
    assert Enum.map(Sessions.list_for_agent(agent.id), & &1["id"]) == [c, b, a]
  end

  test "activity changes on accepted prompts and completion, not startup or metadata", %{
    ids: [id | _]
  } do
    alias WebApp.Sessions.Registry
    {:ok, _session} = Store.update(id, %{status: "starting", last_activity_at: nil})
    GenServer.cast(Registry, {:status, id, :settled})
    _ = :sys.get_state(Registry)
    assert is_nil(Sessions.get(id)["last_activity_at"])
    GenServer.cast(Registry, {:prompt, id, "Accepted prompt"})
    _ = :sys.get_state(Registry)
    assert Sessions.get(id)["last_activity_at"]
    {:ok, _session} = Store.update(id, %{status: "working", last_activity_at: nil})
    GenServer.cast(Registry, {:status, id, :settled})
    _ = :sys.get_state(Registry)
    completed = Sessions.get(id)["last_activity_at"]
    assert completed
    {:ok, metadata} = Sessions.update_metadata(id, %{name: "Renamed"})
    assert metadata["last_activity_at"] == completed
  end

  test "missing explicit transcript never falls back to fresh session", %{ids: [id | _]} do
    path = Path.join(Application.fetch_env!(:web_app, :session_dir), "missing-#{id}.jsonl")
    {:ok, _session} = Store.update(id, %{session_file: path})
    assert {:error, message} = Sessions.open(id)
    assert message =~ "Session file not found"
    assert Sessions.get(id)["session_file"] == path
  end

  test "external registration cannot overwrite agent-linked mapping", %{ids: [id | _]} do
    path = Path.join(Application.fetch_env!(:web_app, :session_dir), "#{id}.jsonl")
    File.mkdir_p!(Path.dirname(path))
    File.write!(path, "{}\n")
    on_exit(fn -> File.rm(path) end)
    {:ok, before} = Store.update(id, %{session_file: path})

    assert {:error, _reason} =
             Sessions.register(%{
               "relative_project" => ".",
               "name" => "Forged",
               "session_file" => path
             })

    assert Sessions.get(id) == before
  end

  test "disabled agents cannot create or restart workers", %{agent: agent, ids: [id | _]} do
    {:ok, _agent} = Agents.archive(agent)
    assert {:error, _reason} = Sessions.create_general(%{agent_id: agent.id})
    assert {:error, _reason} = Sessions.open(id)
  end
end
