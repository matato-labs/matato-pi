defmodule WebAppWeb.SessionControllerTest do
  use WebAppWeb.ConnCase, async: false

  setup :authenticate_api

  alias WebApp.Sessions.{Agent, Registry, Store}

  setup do
    session_dir =
      Path.join(System.tmp_dir!(), "pi-bot-sessions-#{System.unique_integer([:positive])}")

    File.mkdir_p!(session_dir)
    previous = Application.fetch_env!(:web_app, :session_dir)
    Application.put_env(:web_app, :session_dir, session_dir)
    Registry.subscribe()

    on_exit(fn ->
      Store.list()
      |> Enum.filter(fn session ->
        file = session["session_file"]
        file && String.starts_with?(file, session_dir <> "/")
      end)
      |> Enum.each(&Store.delete(&1["id"]))

      Application.put_env(:web_app, :session_dir, previous)
      File.rm_rf!(session_dir)
    end)

    %{session_dir: session_dir}
  end

  test "registers a terminal session without project binding", %{conn: conn, session_dir: dir} do
    session_file = create_session_file(dir)

    conn =
      post(conn, "/api/sessions", %{
        "name" => "My session",
        "session_file" => session_file,
        "pi_session_id" => "pi-123"
      })

    assert %{"session" => session} = json_response(conn, 201)
    assert session["name"] == "My session"
    assert session["session_file"] == session_file
    assert session["pi_session_id"] == "pi-123"
    assert session["source"] == "extension"
    assert session["status"] == "stopped"
    refute Map.has_key?(session, "project")
    refute Map.has_key?(session, "relative_project")

    assert_received :changed
    refute Agent.whereis(session["id"])
  end

  test "creates a general conversation without project metadata", %{conn: conn, session_dir: dir} do
    executable = Path.join(dir, "pi")

    File.write!(executable, """
    #!/usr/bin/env python3
    import json, sys
    for line in sys.stdin:
      command = json.loads(line)
      data = {"isStreaming": False, "isCompacting": False} if command["type"] == "get_state" else {"messages": []} if command["type"] == "get_messages" else {"commands": []}
      print(json.dumps({"id": command["id"], "type": "response", "command": command["type"], "success": True, "data": data}), flush=True)
    """)

    File.chmod!(executable, 0o700)
    previous_path = System.fetch_env!("PATH")
    System.put_env("PATH", dir <> ":" <> previous_path)
    on_exit(fn -> System.put_env("PATH", previous_path) end)

    assert %{"session" => session} = conn |> post("/api/sessions", %{}) |> json_response(201)

    on_exit(fn ->
      WebApp.Sessions.stop(session["id"])
      Store.delete(session["id"])
    end)

    assert session["source"] == "general"
    assert session["name"] == "New session"
    refute Map.has_key?(session, "project")
    refute Map.has_key?(session, "relative_project")
    refute Map.has_key?(session, "path")
  end

  test "rejects an invalid Pi session ID", %{conn: conn, session_dir: dir} do
    file = create_session_file(dir)

    conn =
      post(conn, "/api/sessions", %{
        "session_file" => file,
        "pi_session_id" => %{"invalid" => "id"}
      })

    assert %{"errors" => %{"pi_session_id" => [_message]}} = json_response(conn, 422)
    refute_registered(file)
  end

  test "defaults the session name", %{conn: conn, session_dir: dir} do
    conn =
      post(conn, "/api/sessions", %{
        "session_file" => create_session_file(dir),
        "pi_session_id" => "pi-123"
      })

    assert %{"session" => %{"name" => "New session"}} = json_response(conn, 201)
  end

  test "updates the existing record when the session file is already registered", %{
    conn: conn,
    session_dir: dir
  } do
    attributes = %{
      "name" => "First",
      "session_file" => create_session_file(dir),
      "pi_session_id" => "pi-123"
    }

    assert %{"session" => %{"id" => id}} =
             conn |> post("/api/sessions", attributes) |> json_response(201)

    assert %{"session" => session} =
             build_conn()
             |> WebApp.AccountsFixtures.api_conn()
             |> post("/api/sessions", %{attributes | "name" => "Renamed"})
             |> json_response(201)

    assert session["id"] == id
    assert session["name"] == "Renamed"
    assert session["source"] == "extension"
    assert session["status"] == "stopped"
    assert Enum.count(Store.list(), &(&1["session_file"] == attributes["session_file"])) == 1
  end

  test "deduplicates simultaneous registrations by session file", %{session_dir: dir} do
    attributes = %{
      "name" => "Concurrent",
      "session_file" => create_session_file(dir),
      "pi_session_id" => "pi-123"
    }

    ids =
      1..2
      |> Task.async_stream(fn _ -> Store.register(attributes) end,
        max_concurrency: 2,
        ordered: false
      )
      |> Enum.map(fn {:ok, {:ok, session}} -> session["id"] end)

    assert [_id] = Enum.uniq(ids)
    assert Enum.count(Store.list(), &(&1["session_file"] == attributes["session_file"])) == 1
  end

  test "rejects a session file outside the session directory", %{conn: conn} do
    outside = Path.join(System.tmp_dir!(), "outside-#{System.unique_integer([:positive])}.jsonl")
    File.write!(outside, "{}")
    on_exit(fn -> File.rm!(outside) end)

    conn =
      post(conn, "/api/sessions", %{
        "session_file" => outside,
        "pi_session_id" => "pi-123"
      })

    assert %{"error" => "Invalid session path"} = json_response(conn, 422)
    refute_registered(outside)
  end

  test "rejects a session file that does not exist", %{conn: conn, session_dir: dir} do
    missing = Path.join(dir, "missing.jsonl")

    conn =
      post(conn, "/api/sessions", %{
        "session_file" => missing,
        "pi_session_id" => "pi-123"
      })

    assert %{"error" => "Session file not found"} = json_response(conn, 422)
    refute_registered(missing)
  end

  test "unsupported or incomplete registration bodies never launch Pi", %{session_dir: dir} do
    marker = Path.join(dir, "launched")
    executable = Path.join(dir, "pi")
    File.write!(executable, "#!/bin/sh\ntouch '#{marker}'\nexit 1\n")
    File.chmod!(executable, 0o700)
    previous_path = System.fetch_env!("PATH")
    System.put_env("PATH", dir <> ":" <> previous_path)
    on_exit(fn -> System.put_env("PATH", previous_path) end)
    existing_ids = MapSet.new(Store.list(), & &1["id"])

    for attributes <- [
          %{"pi_session_id" => "pi-123"},
          %{"relative_project" => "legacy", "pi_session_id" => "pi-123"},
          %{"name" => "Incomplete"},
          %{"path" => "/tmp"}
        ] do
      conn = post(WebApp.AccountsFixtures.api_conn(build_conn()), "/api/sessions", attributes)

      assert %{"error" => "session_file is required to register a session"} =
               json_response(conn, 422)
    end

    assert MapSet.new(Store.list(), & &1["id"]) == existing_ids
    refute File.exists?(marker)
    refute_received :changed
  end

  test "a null session file is a registration error, not a new conversation", %{conn: conn} do
    conn = post(conn, "/api/sessions", %{"session_file" => nil})
    assert %{"error" => "Session file not found"} = json_response(conn, 422)
    refute_received :changed
  end

  defp create_session_file(session_dir) do
    path = Path.join(session_dir, "session-#{System.unique_integer([:positive])}.jsonl")
    File.write!(path, "{}")
    path
  end

  defp refute_registered(session_file),
    do: refute(Enum.find(Store.list(), &(&1["session_file"] == session_file)))
end
