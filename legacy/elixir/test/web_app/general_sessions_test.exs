defmodule WebApp.Sessions.GeneralTest do
  use ExUnit.Case, async: false

  alias WebApp.Sessions
  alias WebApp.Sessions.{Agent, Registry, Store}

  setup do
    root = Path.join(System.tmp_dir!(), "general-#{System.unique_integer([:positive])}")
    config = Path.join(root, "config")
    executable = Path.join(root, "pi")
    session_root = Path.join(root, "sessions")
    File.mkdir_p!(session_root)

    File.write!(executable, """
    #!/usr/bin/env python3
    import json, os, sys
    with open(#{inspect(Path.join(root, "cwd"))}, "w") as file:
      file.write(os.getcwd())
    session = sys.argv[sys.argv.index("--session") + 1] if "--session" in sys.argv else None
    messages = []
    session_id = None
    if session:
      with open(session) as history:
        entries = list(map(json.loads, history))
        session_id = entries[0]["id"]
        messages = [entry["message"] for entry in entries if entry.get("type") == "message"]
    for line in sys.stdin:
      command = json.loads(line)
      data = {"model": None, "isStreaming": False, "isCompacting": False, "sessionFile": session, "sessionId": session_id} if command["type"] == "get_state" else {"messages": messages} if command["type"] == "get_messages" else {"commands": []}
      print(json.dumps({"id": command["id"], "type": "response", "command": command["type"], "success": True, "data": data}), flush=True)
    """)

    File.chmod!(executable, 0o755)
    existing_ids = MapSet.new(Store.list(), & &1["id"])
    old_path = System.fetch_env!("PATH")
    old_config = Application.fetch_env!(:web_app, :automation_storage_path)
    old_session_root = Application.fetch_env!(:web_app, :session_dir)
    System.put_env("PATH", "#{root}:#{old_path}")
    Application.put_env(:web_app, :automation_storage_path, config)
    Application.put_env(:web_app, :session_dir, session_root)

    on_exit(fn ->
      Store.list()
      |> Enum.reject(&MapSet.member?(existing_ids, &1["id"]))
      |> Enum.each(fn session ->
        if Agent.whereis(session["id"]), do: Agent.stop(session["id"])
        Store.delete(session["id"])
      end)

      System.put_env("PATH", old_path)
      Application.put_env(:web_app, :automation_storage_path, old_config)
      Application.put_env(:web_app, :session_dir, old_session_root)
      File.rm_rf!(root)
    end)

    %{config: config, root: root}
  end

  test "creates, catalogs, and reopens sessions in shared storage", context do
    assert {:ok, id} = Sessions.create_general()

    assert %{"name" => "New session", "source" => "general"} = metadata = Sessions.get(id)
    refute Map.has_key?(metadata, "project")
    refute Map.has_key?(metadata, "relative_project")
    assert File.read!(Path.join(context.root, "cwd")) == context.config

    assert Enum.any?(
             Sessions.list_for_agent(nil),
             &(&1["id"] == id && &1["source"] == "general")
           )

    GenServer.cast(Registry, {:prompt, id, "Plan the next release"})
    _ = :sys.get_state(Registry)
    assert %{"name" => "Plan the next release"} = Sessions.get(id)
    assert :ok = Sessions.stop(id)
    assert :ok = Sessions.open(id)
    assert :ok = Sessions.stop(id)
    assert :ok = Sessions.delete(id)
  end

  test "deletion removes only metadata even when the transcript path is outside storage",
       context do
    id = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)
    path = Path.join(context.root, "outside.jsonl")
    File.write!(path, "Keep this file")

    {:ok, _} =
      Store.create(%{
        id: id,
        name: "Failed automation",
        source: "automation",
        status: "error",
        session_file: path
      })

    assert :ok = Sessions.delete(id)
    refute Sessions.get(id)
    assert File.read!(path) == "Keep this file"
    assert {:error, "Session not found"} = Sessions.delete(id)
  end

  test "passes profile and shared cwd to the worker and reuses a running archived agent",
       context do
    {:ok, profile} =
      WebApp.Agents.create(%{
        name: "Runtime",
        model: "exact-provider/exact-model",
        instructions: "Follow this profile"
      })

    Code.ensure_loaded!(Agent)
    supervisor = Process.whereis(WebApp.Sessions.AgentSupervisor)
    :erlang.trace_pattern({Agent, :start_link, 1}, true, [])
    :erlang.trace(supervisor, true, [:call])

    on_exit(fn ->
      :erlang.trace(supervisor, false, [:call])
      :erlang.trace_pattern({Agent, :start_link, 1}, false, [])

      for session <- Store.list(), session["agent_id"] == profile.id do
        if Agent.whereis(session["id"]), do: Agent.stop(session["id"])
        Store.delete(session["id"])
      end

      WebApp.Data.Repo.delete!(WebApp.Agents.get(profile.id))
    end)

    assert {:ok, id} =
             Sessions.create_general(%{
               agent_id: profile.id,
               working_directory: "/not-selectable",
               project: "/not-selectable"
             })

    assert_receive {:trace, ^supervisor, :call, {Agent, :start_link, [options]}}
    assert options[:profile] == profile
    assert options[:working_directory] == context.config
    refute Keyword.has_key?(options, :project)
    assert File.read!(Path.join(context.root, "cwd")) == context.config
    assert Sessions.get(id)["agent_id"] == profile.id
    assert {:ok, _profile} = WebApp.Agents.archive(profile)
    assert :ok = Sessions.open(id)
    assert :ok = Sessions.stop(id)
    assert {:error, _reason} = Sessions.open(id)
  end

  test "empty agent conversations persist a header and reopen without a first prompt" do
    {:ok, profile} = WebApp.Agents.create(%{name: "Empty conversation"})
    on_exit(fn -> WebApp.Data.Repo.delete!(profile) end)
    assert {:ok, id} = Sessions.create_general(%{agent_id: profile.id})
    metadata = Sessions.get(id)
    path = metadata["session_file"]
    content = File.read!(path)

    assert %{"type" => "session", "version" => 3, "id" => pi_id} =
             Jason.decode!(String.trim(content))

    assert metadata["pi_session_id"] == pi_id
    assert :ok = Sessions.stop(id)

    assert {:ok, %{view: view}} = Sessions.read_view(id)
    assert view.messages == []
    assert view.status == :stopped
    assert :ok = Sessions.open(id)
    assert Sessions.snapshot(id).messages == []
    assert Sessions.get(id)["pi_session_id"] == pi_id
    assert File.read!(path) == content
    assert :ok = Sessions.stop(id)
    assert :ok = Sessions.delete(id)
  end

  test "a live worker can receive its first prompt before its transcript file exists" do
    assert {:ok, id} = Sessions.create_general()
    path = Path.join(Application.fetch_env!(:web_app, :session_dir), "pending-#{id}.jsonl")
    {:ok, _metadata} = Store.update(id, %{session_file: path})
    refute File.exists?(path)

    assert :ok = Sessions.open(id)

    assert {:ok, _response} =
             Sessions.command(id, %{"type" => "prompt", "message" => "First request"})

    assert Sessions.get(id)["session_file"] == path
    assert :ok = Sessions.stop(id)
    assert {:error, "Session file not found"} = Sessions.open(id)
  end

  test "registered history reopens in shared cwd without changing transcript", context do
    id = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)
    root = Store.config_root!()
    file = Path.join(Application.fetch_env!(:web_app, :session_dir), "#{id}.jsonl")
    File.mkdir_p!(Path.dirname(file))
    message = %{"role" => "user", "content" => "Historical conversation", "timestamp" => 1}

    content =
      Jason.encode!(%{type: "session", id: id, cwd: root}) <>
        "\n" <>
        Jason.encode!(%{type: "message", id: "entry", message: message}) <> "\n"

    File.write!(file, content)

    assert {:ok, _session} =
             Store.create(%{
               id: id,
               name: "Old bot conversation",
               source: "bot_chat",
               session_file: file,
               status: "stopped"
             })

    on_exit(fn ->
      if Agent.whereis(id), do: Agent.stop(id)
      Store.delete(id)
      File.rm(file)
    end)

    assert {:ok, %{"name" => "Old bot conversation"}} =
             Store.get(id) |> Store.validate_metadata()

    assert Enum.any?(Sessions.list_for_agent(nil), &(&1["id"] == id))
    assert :ok = Sessions.open(id)
    assert Sessions.snapshot(id).messages == [message]
    assert File.read!(Path.join(context.root, "cwd")) == root
    assert :ok = Sessions.stop(id)
    assert :ok = Sessions.open(id)
    assert Sessions.snapshot(id).messages == [message]
    assert Sessions.get(id)["session_file"] == file
    assert File.read!(file) == content
    assert :ok = Sessions.stop(id)
    File.rm!(file)
    assert {:error, "Session file not found"} = Sessions.open(id)
    assert Sessions.get(id)["session_file"] == file
  end

  test "automation transcript files are allowed only for automation sources", %{config: config} do
    path = Path.join(config, "sessions/automations/old.jsonl")
    File.mkdir_p!(Path.dirname(path))
    File.write!(path, "{}\n")

    assert {:ok, ^path} = Store.validate_session_file(path, "automation")
    assert {:error, "Invalid session path"} = Store.validate_session_file(path, "general")
    assert {:error, "Invalid session path"} = Store.validate_session_file(path)
  end

  test "failed cwd setup does not leave a persisted session", context do
    File.mkdir_p!(context.config)
    blocked = Path.join(context.config, "not-a-directory")
    File.write!(blocked, "blocked")
    Application.put_env(:web_app, :automation_storage_path, blocked)
    before = Store.list()

    assert {:error, _reason} = Sessions.create_general()
    assert Store.list() == before
  end

  test "rejects invalid metadata identity and transcript paths" do
    before = Store.list()
    assert {:error, "Invalid session metadata"} = Sessions.create_general(%{id: "../invalid"})
    assert Store.list() == before

    assert {:error, "Invalid session metadata"} =
             Store.validate_metadata(%{"id" => "../invalid"})

    assert {:error, "Invalid session path"} =
             Store.validate_metadata(%{"id" => "validSession", "session_file" => "/etc/passwd"})
  end
end
