defmodule WebAppWeb.SecretsLiveTest do
  use WebAppWeb.ConnCase, async: false

  import Phoenix.LiveViewTest
  alias WebApp.Settings

  setup :authenticate_administrator

  setup do
    Settings.delete_secret("service.apiKey")
    on_exit(fn -> Settings.delete_secret("service.apiKey") end)
    :ok
  end

  test "settings navigation opens write-only secrets and supports replacement and deletion", %{
    conn: conn
  } do
    {:ok, view, _} = live(conn, "/settings")
    assert has_element?(view, "#settings-nav-general[aria-current='page']")
    view |> element("#settings-nav-secrets") |> render_click()
    assert_patch(view, "/settings?section=secrets")
    assert has_element?(view, "#settings-nav-secrets[aria-current='page']")
    assert has_element?(view, "#secret-entry input[type='password'][value='']")

    view
    |> form("#secret-entry form", secret: %{key: "service.apiKey", value: "private-test-value"})
    |> render_submit()

    assert {:ok, "private-test-value"} = Settings.fetch_secret("service.apiKey")
    assert has_element?(view, "#secret-form-1")
    assert has_element?(view, "#secret-entry input[type='password'][value='']")
    refute has_element?(view, "#settings-secrets", "private-test-value")
    refute has_element?(view, "[value='private-test-value']")
    assert has_element?(view, "#saved-secrets button[phx-click='replace_secret']")

    view |> element("#saved-secrets button[phx-click='replace_secret']") |> render_click()
    assert has_element?(view, "#secret-entry input[value='service.apiKey']")
    refute has_element?(view, "#settings-secrets", "private-test-value")

    view
    |> form("#secret-entry form",
      secret: %{key: "service.apiKey", value: "replacement-test-value"}
    )
    |> render_submit()

    assert {:ok, "replacement-test-value"} = Settings.fetch_secret("service.apiKey")
    assert has_element?(view, "#secret-form-3")
    view |> element("#saved-secrets button[phx-click='delete_secret']") |> render_click()
    assert {:error, :not_found} = Settings.fetch_secret("service.apiKey")
    refute has_element?(view, "#saved-secrets button")
  end

  test "saved secrets remain actionable when entering and revisiting the section", %{conn: conn} do
    :ok = Settings.put_secret(%{key: "service.apiKey", value: "stored-before-mount"})
    {:ok, view, _} = live(conn, "/settings")

    for _ <- 1..2 do
      view |> element("#settings-nav-secrets") |> render_click()
      assert has_element?(view, "#saved-secrets button[phx-click='replace_secret']")
      assert has_element?(view, "#saved-secrets button[phx-click='delete_secret']")
      view |> element("#settings-nav-general") |> render_click()
      assert has_element?(view, "#project-settings-form")
    end
  end

  test "invalid secret submissions never redisplay the submitted value", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings?section=secrets")

    view
    |> form("#secret-entry form", secret: %{key: "not a valid key", value: "do-not-redisplay"})
    |> render_submit()

    assert has_element?(view, "#secret-form-1 input[type='password'][value='']")
    refute has_element?(view, "#project-settings", "do-not-redisplay")
    refute has_element?(view, "[value='do-not-redisplay']")
    assert {:error, :not_found} = Settings.fetch_secret("not a valid key")
  end

  test "missing deployment key disables saving without affecting ordinary configuration", %{
    conn: conn
  } do
    keyring = Application.fetch_env!(:web_app, :secret_keyring)
    Application.delete_env(:web_app, :secret_keyring)
    on_exit(fn -> Application.put_env(:web_app, :secret_keyring, keyring) end)
    {:ok, view, _} = live(conn, "/settings?section=secrets")
    assert has_element?(view, "#secrets-unavailable")
    assert has_element?(view, "#save-secret[disabled]")
    view |> element("#settings-nav-general") |> render_click()
    assert has_element?(view, "#project-settings-form")
  end

  test "request logging filters secret entries and login credentials" do
    assert %{"secret" => "[FILTERED]", "password" => "[FILTERED]", "token" => "[FILTERED]"} =
             Phoenix.Logger.filter_values(%{
               "secret" => %{"key" => "service.apiKey", "value" => "private"},
               "password" => "private",
               "token" => "private"
             })
  end
end
