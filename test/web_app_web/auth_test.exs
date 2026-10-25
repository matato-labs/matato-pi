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

  test "automation write permission authorizes writes but not reads" do
    conn = api_conn(build_conn(), ["automations:write"])
    assert conn |> get("/api/automations") |> json_response(403)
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

    view
    |> form("#credential-form", credential: %{name: "worker", scopes: ["sessions:write"]})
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
    |> form("#credential-form", credential: %{name: "revoked", scopes: ["sessions:write"]})
    |> render_submit()

    assert_redirect(view, "/login")
    refute Enum.any?(Accounts.list_api_tokens(scope_fixture()), &(&1.name == "revoked"))
  end

  test "API rejects absent or invalid bearer tokens and ignores browser sessions" do
    for conn <- [
          build_conn(),
          put_req_header(build_conn(), "authorization", "Bearer invalid"),
          log_in_administrator(build_conn())
        ] do
      assert conn |> get("/api/automations") |> json_response(401) == %{"error" => "unauthorized"}
    end
  end

  test "API enforces scopes and immediate revocation" do
    {:ok, raw, token} =
      Accounts.create_api_token(scope_fixture(), "read-only", ["automations:read"])

    conn = put_req_header(build_conn(), "authorization", "Bearer #{raw}")
    assert conn |> get("/api/automations") |> json_response(200)

    assert conn |> post("/api/automations", %{}) |> json_response(403) == %{
             "error" => "insufficient_scope"
           }

    assert conn |> post("/api/sessions", %{}) |> json_response(403) == %{
             "error" => "insufficient_scope"
           }

    :ok = Accounts.revoke_api_token(scope_fixture(), token.id)
    assert conn |> get("/api/automations") |> json_response(401) == %{"error" => "unauthorized"}
  end

  test "session scope cannot read automations, but reaches session request validation" do
    conn = api_conn(build_conn(), ["sessions:write"])
    assert conn |> get("/api/automations") |> json_response(403)
    assert conn |> post("/api/sessions", %{"invalid" => "request"}) |> json_response(422)
  end
end
