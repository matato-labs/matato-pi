defmodule WebAppWeb.AutomationControllerTest do
  use WebAppWeb.ConnCase, async: false

  import WebApp.AutomationFixtures

  setup :authenticate_api

  alias WebApp.Automations
  alias WebApp.Automations.Record

  setup do
    :ok = clear_automations()
  end

  test "requires an agent and exposes only prompt-based automation fields", %{conn: conn} do
    assert %{"errors" => %{"agent_id" => [_]}} =
             conn
             |> post("/api/automations", %{
               "job_name" => "unowned",
               "schedule" => "0 9 * * *",
               "user_prompt" => "Review"
             })
             |> json_response(422)

    {:ok, agent} = WebApp.Agents.create(%{name: "Required automation agent"})

    on_exit(fn ->
      clear_automations()

      for session <- WebApp.Sessions.list_for_agent(agent.id),
          do: WebApp.Sessions.delete(session["id"])

      WebApp.Data.Repo.delete!(agent)
    end)

    conn =
      post(conn, "/api/automations", %{
        "job_name" => "unmonitored",
        "agent_id" => agent.id,
        "enabled" => true,
        "schedule" => "0 9 * * *",
        "user_prompt" => "Review open work.",
        "can_overlap" => false,
        "model" => "model",
        "thinking_level" => "low",
        "use_skill" => false
      })

    automation = json_response(conn, 201)["automation"]
    assert is_binary(automation["session_id"])

    for field <- ~w(monitor use_skill model thinking_level),
        do: refute(Map.has_key?(automation, field))

    refute Map.has_key?(automation, "notification_binding_id")
    refute Map.has_key?(automation, "__meta__")
    refute Map.has_key?(automation, "inserted_at")
    refute Map.has_key?(automation, "updated_at")
    refute Map.has_key?(automation, "bot_id")
    refute Map.has_key?(automation, "daily_session")
    refute Map.has_key?(automation, "can_launch_sub_agents")
  end

  test "bot and admin tokens share automation CRUD", %{conn: conn} do
    {:ok, bot} = WebApp.Agents.create(%{name: "API bot"})

    on_exit(fn ->
      clear_automations()

      for session <- WebApp.Sessions.list_for_agent(bot.id),
          do: WebApp.Sessions.delete(session["id"])

      WebApp.Data.Repo.delete!(bot)
    end)

    bot_id = bot.id

    attributes = %{
      "agent_id" => bot_id,
      "job_name" => "daily-review",
      "enabled" => true,
      "schedule" => "0 9 * * *",
      "user_prompt" => "Review open work.",
      "can_overlap" => true,
      "model" => "model",
      "thinking_level" => "low",
      "monitor" => true,
      "use_skill" => true
    }

    token = WebApp.Bridge.issue(bot, "automationApiSession")

    conn =
      conn
      |> put_req_header("authorization", "Bearer #{token}")
      |> post("/api/automations", attributes)

    assert %{
             "id" => id,
             "agent_id" => ^bot_id,
             "job_name" => "daily-review",
             "can_overlap" => true,
             "session_id" => session_id
           } = json_response(conn, 201)["automation"]

    conn = get(WebApp.AccountsFixtures.api_conn(build_conn()), "/api/automations")
    assert [%{"id" => ^id}] = json_response(conn, 200)["automations"]
    assert %Record{id: ^id} = Automations.get(id)

    conn = get(WebApp.AccountsFixtures.api_conn(build_conn()), "/api/automations/#{id}")
    assert %{"id" => ^id, "agent_id" => ^bot_id} = json_response(conn, 200)["automation"]

    invalid =
      put(WebApp.AccountsFixtures.api_conn(build_conn()), "/api/automations/#{id}", %{
        "agent_id" => -1
      })

    assert %{"errors" => %{"agent_id" => [_ | _]}} = json_response(invalid, 422)

    detached =
      put(WebApp.AccountsFixtures.api_conn(build_conn()), "/api/automations/#{id}", %{
        "agent_id" => nil
      })

    assert %{"errors" => %{"agent_id" => [_ | _]}} = json_response(detached, 422)

    conn =
      put(WebApp.AccountsFixtures.api_conn(build_conn()), "/api/automations/#{id}", %{
        attributes
        | "enabled" => false
      })

    assert %{"enabled" => false, "session_id" => ^session_id} =
             json_response(conn, 200)["automation"]

    conn = delete(WebApp.AccountsFixtures.api_conn(build_conn()), "/api/automations/#{id}")
    assert response(conn, 204)

    conn = get(WebApp.AccountsFixtures.api_conn(build_conn()), "/api/automations/#{id}")
    assert %{"error" => "Automation not found"} = json_response(conn, 404)
  end
end
