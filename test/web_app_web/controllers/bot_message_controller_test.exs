defmodule WebAppWeb.BotMessageControllerTest do
  use WebAppWeb.ConnCase, async: false

  import Ecto.Query
  import WebApp.AccountsFixtures
  alias WebApp.{Agents, Bridge, Sessions}
  alias WebApp.Data.Repo

  setup do
    root = Path.join(System.tmp_dir!(), "bot_messages_api#{System.unique_integer([:positive])}")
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
      if kind in ["prompt", "follow_up", "finish"]:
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
      :sys.get_state(WebApp.BotMessages.Worker)

      Repo.delete_all(
        from(m in "bot_messages", where: m.recipient_id in ^[source_bot.id, target_bot.id])
      )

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

    token = Bridge.issue(source_bot, source)
    %{source: source, source_bot: source_bot, target: target_bot, token: token}
  end

  test "session-bound bridge credentials admit messages and return the recipient report", c do
    assert %{"bots" => bots} = request(c) |> get("/api/internal/agents") |> json_response(200)
    assert Enum.any?(bots, &(&1["id"] == to_string(c.target.id)))

    assert %{"messages" => [%{"messageId" => id, "outcome" => "queued"}]} =
             request(c)
             |> post("/api/internal/bot-messages", %{
               "bot_ids" => [to_string(c.target.id)],
               "message" => "Answer this consultation",
               "consult" => true
             })
             |> json_response(200)

    source = c.source
    assert {:ok, _} = Sessions.command(source, %{"type" => "finish"})
    assert_receive {:agent_update, ^source, _, {:event, %{"type" => "message_end"}}}
    assert_receive {:agent_update, ^source, _, {:event, %{"type" => "agent_settled"}}}
    assert_receive {:agent_update, ^source, _, {:event, %{"type" => "message_end"}}}, 6000
    assert_receive {:agent_update, ^source, _, {:event, %{"type" => "agent_settled"}}}
    :sys.get_state(WebApp.BotMessages.Worker)
    assert {:ok, _data} = Sessions.command(c.source, %{"type" => "prompt", "message" => "hold"})

    assert %{
             "messages" => [
               %{"messageId" => ^id, "outcome" => "completed", "result" => result}
             ]
           } =
             request(c)
             |> get("/api/internal/bot-messages", %{"id" => id})
             |> json_response(200)

    assert result =~ "API specialist answer"
  end

  test "API rejects forged sender fields and unsupported room routing without admitting work",
       c do
    for extra <- [%{"sender_id" => "someoneElse"}, %{"group_id" => "room"}] do
      assert %{"error" => error} =
               request(c)
               |> post(
                 "/api/internal/bot-messages",
                 Map.merge(
                   %{"bot_ids" => [to_string(c.target.id)], "message" => "No work"},
                   extra
                 )
               )
               |> json_response(422)

      assert is_binary(error)
    end

    refute Repo.exists?(from(a in "bot_messages", where: a.source_session_id == ^c.source))
  end

  test "all messaging endpoints reject absent, invalid and revoked credentials", c do
    for token <- [nil, "invalid", c.token] do
      if token == c.token, do: Bridge.revoke()

      conn = put_req_header(build_conn(), "x-pi-bot-session", c.source)
      conn = if token, do: put_req_header(conn, "authorization", "Bearer #{token}"), else: conn

      assert_rejected(conn, 401, c.target.id)
    end

    refute Repo.exists?(from(m in "bot_messages", where: m.source_session_id == ^c.source))
  end

  test "automation bridge and administrator API tokens cannot access messaging", c do
    automation_token = Bridge.issue(c.source_bot)

    for conn <- [
          put_req_header(build_conn(), "authorization", "Bearer #{automation_token}"),
          api_conn(build_conn())
        ] do
      conn = put_req_header(conn, "x-pi-bot-session", c.source)
      assert_rejected(conn, 403, c.target.id)
    end

    refute Repo.exists?(from(m in "bot_messages", where: m.source_session_id == ^c.source))
  end

  test "credentials cannot impersonate another session of the same bot", c do
    {:ok, other} = Sessions.create_general(%{agent_id: c.source_bot.id})

    for conn <- [
          request(c) |> delete_req_header("x-pi-bot-session"),
          request(c) |> put_req_header("x-pi-bot-session", ""),
          request(c) |> put_req_header("x-pi-bot-session", other)
        ] do
      assert_rejected(conn, 403, c.target.id)
    end

    refute Repo.exists?(
             from(m in "bot_messages", where: m.source_session_id in ^[c.source, other])
           )

    assert %{"threads" => _} = request(c) |> get("/api/internal/threads") |> json_response(200)
  end

  defp assert_rejected(conn, status, target) do
    for path <- ~w(/api/internal/agents /api/internal/bot-messages /api/internal/threads) do
      assert %{"error" => _} = conn |> get(path) |> json_response(status)
    end

    assert %{"error" => _} =
             conn
             |> post("/api/internal/bot-messages", %{
               "bot_ids" => [to_string(target)],
               "message" => "No work"
             })
             |> json_response(status)
  end

  defp request(c) do
    build_conn()
    |> put_req_header("x-pi-bot-session", c.source)
    |> put_req_header("authorization", "Bearer #{c.token}")
  end
end
