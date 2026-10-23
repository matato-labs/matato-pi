defmodule WebApp.Sessions.RegistrationTest do
  use ExUnit.Case, async: false

  alias WebApp.Sessions
  alias WebApp.Sessions.Store

  setup do
    root = Path.join(System.tmp_dir!(), "registration-#{System.unique_integer([:positive])}")
    sessions = Path.join(root, "sessions")
    File.mkdir_p!(sessions)
    previous = Application.fetch_env!(:web_app, :session_dir)
    Application.put_env(:web_app, :session_dir, sessions)
    ids = MapSet.new(Store.list(), & &1["id"])

    on_exit(fn ->
      Store.list()
      |> Enum.reject(&MapSet.member?(ids, &1["id"]))
      |> Enum.each(&Store.delete(&1["id"]))

      Application.put_env(:web_app, :session_dir, previous)
      File.rm_rf!(root)
    end)

    %{root: root, sessions: sessions}
  end

  test "registers canonical transcript identity without persisting project or cwd input",
       context do
    file = Path.join(context.sessions, "history.jsonl")
    alias_path = Path.join(context.sessions, "alias.jsonl")
    File.write!(file, "{}\n")
    File.ln_s!(file, alias_path)

    assert {:ok, registered} =
             Sessions.register(%{
               "session_file" => alias_path,
               "pi_session_id" => "pi-history",
               "name" => " History ",
               "project" => "/ignored",
               "relative_project" => "../ignored",
               "cwd" => "/ignored"
             })

    assert registered["name"] == "History"
    assert registered["source"] == "extension"
    assert registered["session_file"] == file
    assert registered["pi_session_id"] == "pi-history"
    for key <- ~w(project relative_project cwd), do: refute(Map.has_key?(registered, key))

    assert {:ok, updated} = Sessions.register(%{"session_file" => file, "name" => "Renamed"})
    assert updated["id"] == registered["id"]
    assert updated["name"] == "Renamed"
  end

  test "requires an existing regular transcript under the configured session root", context do
    outside = Path.join(context.root, "outside.jsonl")
    escape = Path.join(context.sessions, "escape.jsonl")
    File.write!(outside, "{}\n")
    File.ln_s!(outside, escape)

    for file <- [
          outside,
          escape,
          Path.join(context.sessions, "../outside.jsonl"),
          context.sessions
        ] do
      assert {:error, "Invalid session path"} = Sessions.register(%{"session_file" => file})
    end

    assert {:error, "Session file not found"} = Sessions.register(%{})

    assert {:error, "Session file not found"} =
             Sessions.register(%{"session_file" => Path.join(context.sessions, "missing.jsonl")})
  end

  test "canonical aliases cannot overwrite agent-linked session mappings", context do
    {:ok, profile} =
      WebApp.Agents.create(%{
        key: "registration-#{System.unique_integer([:positive])}",
        name: "Registered"
      })

    file = Path.join(context.sessions, "linked.jsonl")
    alias_path = Path.join(context.sessions, "alias.jsonl")
    File.write!(file, "{}\n")
    File.ln_s!(file, alias_path)
    id = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)

    {:ok, before} =
      Store.create(%{
        id: id,
        name: "Linked history",
        status: "stopped",
        agent_id: profile.id,
        session_file: file
      })

    on_exit(fn ->
      Store.delete(id)
      WebApp.Data.Repo.delete!(WebApp.Agents.get(profile.id))
    end)

    assert {:error, "Agent session cannot be externally registered"} =
             Sessions.register(%{"session_file" => alias_path, "name" => "Forged"})

    assert Store.get(id) == before
  end
end
