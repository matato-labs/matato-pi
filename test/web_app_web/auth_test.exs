defmodule WebAppWeb.AuthTest do
  use WebAppWeb.ConnCase, async: false

  import Phoenix.LiveViewTest
  import WebApp.AccountsFixtures
  alias WebApp.Accounts

  @moduletag :unauthenticated

  test "all UI routes and dashboard require an administrator" do
    for path <- [
          "/",
          "/settings",
          "/settings/access",
          "/agents",
          "/agents/new",
          "/sessions/private",
          "/automations/private",
          "/automation-runs/private",
          "/dashboard"
        ] do
      assert build_conn() |> get(path) |> redirected_to() == "/login"
    end
  end

  test "login is public and includes a CSRF-protected form" do
    document = build_conn() |> get("/login") |> html_response(200) |> LazyHTML.from_fragment()
    assert document |> LazyHTML.query("#login-form[action='/login']") |> Enum.any?()
    assert LazyHTML.query(document, "#login-form input[name='_csrf_token']") |> Enum.any?()
  end

  test "sign in renews and clears the session, sign out invalidates it" do
    administrator = administrator_fixture()
    conn = build_conn() |> init_test_session(%{untrusted: "discard"})

    conn =
      post(conn, "/login",
        administrator: %{email: administrator.email, password: administrator_password()}
      )

    assert redirected_to(conn) == "/"
    assert get_session(conn, :untrusted) == nil
    token = get_session(conn, :administrator_token)
    assert Accounts.session_scope(token)
    assert conn.private.plug_session_info == :renew
    conn = conn |> recycle() |> delete("/logout")
    assert redirected_to(conn) == "/login"
    refute get_session(conn, :administrator_token)
    refute Accounts.session_scope(token)
  end

  test "login requires a valid CSRF token" do
    assert_error_sent 403, fn ->
      build_conn()
      |> put_private(:plug_skip_csrf_protection, false)
      |> post("/login", administrator: %{email: "admin@example.com", password: "irrelevant"})
    end
  end

  test "authenticated administrator can reach the dashboard" do
    assert build_conn() |> log_in_administrator() |> get("/dashboard/home") |> html_response(200)
  end

  test "API credentials authorize automation reads and writes" do
    conn = api_conn(build_conn())
    assert conn |> get("/api/automations") |> json_response(200)
    assert conn |> post("/api/automations", %{}) |> json_response(422)
    assert conn |> patch("/api/automations/999999", %{}) |> json_response(404)
    assert conn |> delete("/api/automations/999999") |> json_response(404)
  end

  test "the single-administrator login budget is bounded and expires" do
    throttle = WebApp.Accounts.LoginThrottle
    previous = :sys.get_state(throttle)
    on_exit(fn -> :sys.replace_state(throttle, fn _ -> previous end) end)
    :sys.replace_state(throttle, fn _ -> [] end)
    for _ <- 1..10, do: assert(Accounts.allow_login?())

    conn =
      post(build_conn(), "/login",
        administrator: %{email: "admin@example.com", password: "not-used"}
      )

    assert response(conn, 429)
    assert get_resp_header(conn, "retry-after") == ["60"]
    refute get_session(conn, :administrator_token)

    :sys.replace_state(throttle, fn _ -> [System.monotonic_time(:second) - 61] end)
    assert Accounts.allow_login?()
  end

  test "wrong password never establishes a session" do
    administrator = administrator_fixture()

    conn =
      post(build_conn(), "/login",
        administrator: %{email: administrator.email, password: "wrong"}
      )

    document = conn |> html_response(422) |> LazyHTML.from_fragment()

    assert document |> LazyHTML.query("#auth-error") |> LazyHTML.text() =~
             "Invalid email or password"

    refute get_session(conn, :administrator_token)
  end

  test "authenticated live access page creates a one-time token and revokes it" do
    {:ok, view, _html} = live(log_in_administrator(build_conn()), "/settings/access")
    assert has_element?(view, "#credential-form")
    refute has_element?(view, "#credential-form fieldset")
    refute has_element?(view, "#credential-form input[type='checkbox']")

    view
    |> form("#credential-form", credential: %{name: "worker"})
    |> render_submit()

    assert has_element?(view, "#credential-secret")
    token = Accounts.list_api_tokens(scope_fixture()) |> Enum.find(&(&1.name == "worker"))
    assert token
    view |> element("#dismiss-token") |> render_click()
    refute has_element?(view, "#credential-secret")
    view |> element("#revoke-token-#{token.id}") |> render_click()
    refute has_element?(view, "#revoke-token-#{token.id}")
  end

  test "revoked browser session cannot send protected LiveView events" do
    conn = log_in_administrator(build_conn())
    {:ok, view, _html} = live(conn, "/settings/access")
    Accounts.delete_session(get_session(conn, :administrator_token))

    view
    |> form("#credential-form", credential: %{name: "revoked"})
    |> render_submit()

    assert_redirect(view, "/login")
    refute Enum.any?(Accounts.list_api_tokens(scope_fixture()), &(&1.name == "revoked"))
  end

  test "API rejects absent or invalid bearer tokens and ignores browser sessions" do
    for conn <- [
          build_conn(),
          put_req_header(build_conn(), "authorization", "Bearer invalid"),
          put_req_header(build_conn(), "authorization", "Basic invalid"),
          log_in_administrator(build_conn())
        ],
        {method, path} <- [
          {:get, "/api/automations"},
          {:get, "/api/automations/999999"},
          {:post, "/api/automations"},
          {:patch, "/api/automations/999999"},
          {:put, "/api/automations/999999"},
          {:delete, "/api/automations/999999"},
          {:post, "/api/sessions"},
          {:get, "/api/internal/agents"},
          {:get, "/api/internal/bot-messages"},
          {:post, "/api/internal/bot-messages"},
          {:get, "/api/internal/threads"},
          {:get, "/api/internal/channel-status"},
          {:post, "/api/internal/channel-actions"}
        ] do
      assert conn |> dispatch(@endpoint, method, path, %{}) |> json_response(401) == %{
               "error" => "unauthorized"
             }
    end
  end

  test "administrator and bridge tokens authenticate without permission tiers" do
    {:ok, raw, token} = Accounts.create_api_token(scope_fixture(), "worker")
    bridge = WebApp.Bridge.issue(nil)

    for credential <- [raw, bridge] do
      conn = put_req_header(build_conn(), "authorization", "Bearer #{credential}")
      authenticated = get(conn, "/api/automations")
      assert json_response(authenticated, 200)
      refute Map.has_key?(authenticated.assigns.current_scope, :scopes)

      assert conn |> get("/api/automations/999999") |> json_response(404)
      assert conn |> post("/api/automations", %{}) |> json_response(422)
      assert conn |> patch("/api/automations/999999", %{}) |> json_response(404)
      assert conn |> delete("/api/automations/999999") |> json_response(404)
      assert conn |> post("/api/sessions", %{"invalid" => "request"}) |> json_response(422)

      for {method, path} <- [
            {:get, "/api/internal/agents"},
            {:get, "/api/internal/bot-messages"},
            {:get, "/api/internal/threads"},
            {:post, "/api/internal/bot-messages"}
          ] do
        rejected = dispatch(conn, @endpoint, method, path, %{})

        assert json_response(rejected, 403) == %{
                 "error" => "Source session does not match bridge credential"
               }

        assert rejected.assigns.current_scope == authenticated.assigns.current_scope
      end

      for {method, path} <- [
            {:get, "/api/internal/channel-status"},
            {:post, "/api/internal/channel-actions"}
          ] do
        rejected = dispatch(conn, @endpoint, method, path, %{})
        assert json_response(rejected, 403) == %{"error" => "invalid_session_context"}
        assert rejected.assigns.current_scope == authenticated.assigns.current_scope
      end
    end

    assert %Accounts.Scope{} = Accounts.api_scope(raw)
    assert WebApp.Bridge.scope(bridge) == %{execution_identity: nil, session_id: nil}

    :ok = Accounts.revoke_api_token(scope_fixture(), token.id)
    :ok = WebApp.Bridge.revoke()

    for credential <- [raw, bridge] do
      assert build_conn()
             |> put_req_header("authorization", "Bearer #{credential}")
             |> get("/api/automations")
             |> json_response(401) == %{"error" => "unauthorized"}
    end
  end

  test "provider ingress uses provider verification rather than bearer authentication" do
    assert build_conn() |> post("/api/providers/999999/discord", %{}) |> json_response(401) == %{
             "error" => "provider_request_rejected"
           }
  end
end
