defmodule WebAppWeb.CoordinationControllerTest do
  use WebAppWeb.ConnCase, async: false

  import Ecto.Query
  alias WebApp.{Agents, Sessions}
  alias WebApp.Data.Repo

  setup do
    root = Path.join(System.tmp_dir!(), "coordinationApi#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    executable = Path.join(root, "pi")

    File.write!(executable, """
    #!/usr/bin/env python3
    import json, os, sys
    for line in sys.stdin:
      cmd = json.loads(line)
      kind = cmd["type"]
      data = {"isStreaming": False, "isCompacting": False} if kind == "get_state" else {"messages": []} if kind == "get_messages" else {"commands": []}
      if kind in ["prompt", "follow_up"]:
        print(json.dumps({"type": "agent_start"}), flush=True)
      print(json.dumps({"type": "response", "id": cmd["id"], "success": True, "data": data}), flush=True)
      if kind in ["prompt", "follow_up"]:
        if cmd.get("message") != "hold":
          print(json.dumps({"type": "message_end", "message": {"role": "assistant", "stopReason": "stop", "content": [{"type": "text", "text": "API specialist answer"}]}}), flush=True)
          print(json.dumps({"type": "agent_settled"}), flush=True)
    """)

    File.chmod!(executable, 0o700)
    previous = System.fetch_env!("PATH")
    storage = Application.fetch_env!(:web_app, :automation_storage_path)
    System.put_env("PATH", root <> ":" <> previous)
    Application.put_env(:web_app, :automation_storage_path, root)
    :sys.replace_state(WebApp.Sessions.Registry, &%{&1 | creation_times: []})
    {:ok, source_bot} = Agents.create(%{name: "ApiSource#{System.unique_integer([:positive])}"})
    {:ok, target_bot} = Agents.create(%{name: "ApiTarget#{System.unique_integer([:positive])}"})
    {:ok, source} = Sessions.create_general(%{agent_id: source_bot.id})
    Sessions.subscribe_agent(source)
    Sessions.command(source, %{"type" => "prompt", "message" => "hold"})
    assert_receive {:agent_update, ^source, _, {:event, %{"type" => "agent_start"}}}

    on_exit(fn ->
      :sys.get_state(WebApp.Coordination.Worker)

      ids =
        Repo.all(
          from(a in "coordination_assignments",
            where: a.source_agent_id in ^[source_bot.id, target_bot.id],
            select: a.id
          )
        )

      Repo.delete_all(from(i in "coordination_inbox", where: i.assignment_id in ^ids))
      Repo.delete_all(from(e in "coordination_events", where: e.assignment_id in ^ids))
      Repo.delete_all(from(a in "coordination_assignments", where: a.id in ^ids))
      Repo.delete_all(from(t in "coordination_threads", where: t.source_session_id == ^source))

      for bot <- [source_bot, target_bot] do
        for session <- Sessions.list_for_agent(bot.id) do
          Sessions.stop(session["id"])
          Sessions.delete(session["id"])
        end

        Repo.delete!(bot)
      end

      System.put_env("PATH", previous)
      Application.put_env(:web_app, :automation_storage_path, storage)
      File.rm_rf!(root)
    end)

    %{source: source, target: target_bot}
  end

  test "HTTP admission needs no authentication and returns the recipient report", c do
    assert %{"bots" => bots} = request(c) |> get("/api/internal/agents") |> json_response(200)
    assert Enum.any?(bots, &(&1["id"] == to_string(c.target.id)))

    assert %{"assignments" => [%{"requestId" => id, "outcome" => "queued"}]} =
             request(c)
             |> post("/api/internal/coordinate-bots", %{
               "bot_ids" => [to_string(c.target.id)],
               "message" => "Answer this consultation",
               "consult" => true
             })
             |> json_response(200)

    assert_receive {:agent_update, _, _, {:event, %{"type" => "message_end"}}}, 6000
    :sys.get_state(WebApp.Coordination.Worker)
    assert {:ok, _data} = Sessions.command(c.source, %{"type" => "prompt", "message" => "hold"})

    assert %{
             "assignments" => [
               %{"requestId" => ^id, "outcome" => "completed", "result" => result}
             ]
           } =
             request(c)
             |> get("/api/internal/assignment-status", %{"id" => id})
             |> json_response(200)

    assert result =~ "API specialist answer"
  end

  test "API rejects forged sender fields and unsupported room routing without admitting work",
       c do
    for extra <- [%{"sender_id" => "someoneElse"}, %{"group_id" => "room"}] do
      assert %{"error" => error} =
               request(c)
               |> post(
                 "/api/internal/coordinate-bots",
                 Map.merge(
                   %{"bot_ids" => [to_string(c.target.id)], "message" => "No work"},
                   extra
                 )
               )
               |> json_response(422)

      assert is_binary(error)
    end

    refute Repo.exists?(
             from(a in "coordination_assignments", where: a.source_session_id == ^c.source)
           )
  end

  test "API requires a source session ID, not authentication", c do
    for conn <- [build_conn(), put_req_header(build_conn(), "x-pi-bot-session", "")] do
      assert %{"error" => "A source session ID is required"} =
               conn |> get("/api/internal/agents") |> json_response(422)
    end

    assert %{"error" => _} =
             build_conn()
             |> put_req_header("x-pi-bot-session", "missing")
             |> get("/api/internal/agents")
             |> json_response(422)

    assert %{"threads" => _} = request(c) |> get("/api/internal/threads") |> json_response(200)
  end

  defp request(c), do: put_req_header(build_conn(), "x-pi-bot-session", c.source)
end
