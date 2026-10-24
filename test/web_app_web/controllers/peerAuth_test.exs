defmodule WebAppWeb.PeerAuthTest do
  use WebAppWeb.ConnCase, async: false

  alias WebApp.Sessions.Agent
  alias WebAppWeb.PeerAuth

  test "all peer endpoints require a managed capability", %{conn: conn} do
    for {method, path} <- [
          {:get, "/api/internal/agents"},
          {:post, "/api/internal/coordinate-bots"},
          {:get, "/api/internal/assignment-status"},
          {:get, "/api/internal/threads"}
        ] do
      assert %{"error" => "An active managed bot capability is required"} =
               conn |> dispatch(method, path) |> json_response(401)
    end
  end

  test "forged and stopped-session capabilities cannot invoke coordination", %{conn: conn} do
    for headers <- [
          [{"x-pi-bot-session", "missing"}, {"authorization", "Bearer forged"}],
          [{"x-pi-bot-session", "missing"}],
          [{"authorization", "Bearer forged"}],
          [{"x-pi-bot-session", "missing"}, {"authorization", "Basic forged"}]
        ] do
      request =
        Enum.reduce(headers, conn, fn {key, value}, acc -> put_req_header(acc, key, value) end)

      assert request |> get("/api/internal/agents") |> json_response(401)
    end
  end

  test "auth binds an active bot runtime, not a supplied sender ID" do
    root = Path.join(System.tmp_dir!(), "peerAuth#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)
    executable = Path.join(root, "fakepi")

    File.write!(executable, """
    #!/usr/bin/env python3
    import json, os, sys
    with open("#{root}/capability", "w") as file:
      file.write(os.environ["PI_BOT_TOKEN"])
    for line in sys.stdin:
      cmd = json.loads(line)
      kind = cmd["type"]
      if kind == "get_state":
        data = {"isStreaming": False, "isCompacting": False}
      elif kind == "get_messages":
        data = {"messages": []}
      else:
        data = {"commands": []}
      if kind == "begin":
        print(json.dumps({"type": "agent_start"}), flush=True)
      print(json.dumps({"type": "response", "id": cmd["id"], "success": True, "data": data}), flush=True)
    """)

    File.chmod!(executable, 0o700)
    id = "peerAuth#{System.unique_integer([:positive])}"

    start_supervised!(
      {Agent,
       id: id,
       name: "Peer",
       working_directory: root,
       executable: executable,
       profile: %{id: 42, name: "Peer", instructions: "", model: nil, thinking_level: "off"}}
    )

    assert :ok = Agent.await_ready(id)
    token = File.read!(Path.join(root, "capability"))
    assert {:ok, _data} = Agent.command(id, %{"type" => "begin"})

    request =
      build_conn()
      |> put_req_header("x-pi-bot-session", id)
      |> put_req_header("authorization", "Bearer " <> token)
      |> PeerAuth.call([])

    refute request.halted
    assert request.assigns.peer_session_id == id

    unauthorized =
      build_conn()
      |> put_req_header("x-pi-bot-session", id <> "other")
      |> put_req_header("authorization", "Bearer " <> token)
      |> PeerAuth.call([])

    assert unauthorized.halted
    assert unauthorized.status == 401
    refute unauthorized.resp_body =~ token
  end

  defp dispatch(conn, :get, path), do: get(conn, path)
  defp dispatch(conn, :post, path), do: post(conn, path, %{})
end
