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

  test "secrets section lists keys without exposing values or an entry form", %{conn: conn} do
    :ok = Settings.put_secret(%{key: "service.apiKey", value: "private-test-value"})
    {:ok, view, _} = live(conn, "/settings?section=secrets")
    assert has_element?(view, "#settings-nav-secrets[aria-current='page']")
    assert has_element?(view, "#saved-secrets", "service.apiKey")
    refute has_element?(view, "#settings-secrets form")
    refute has_element?(view, "#settings-secrets h3")
    refute has_element?(view, "#settings-secrets", "private-test-value")
    refute has_element?(view, "#saved-secrets button[phx-click='replace_secret']")
    assert {:ok, "private-test-value"} = Settings.fetch_secret("service.apiKey")

    view |> element("#saved-secrets button[phx-click='delete_secret']") |> render_click()
    assert {:error, :not_found} = Settings.fetch_secret("service.apiKey")
    refute has_element?(view, "#saved-secrets button")
    assert has_element?(view, "#secrets-empty")
  end

  test "saved secrets remain actionable when entering and revisiting the section", %{conn: conn} do
    :ok = Settings.put_secret(%{key: "service.apiKey", value: "stored-before-mount"})
    {:ok, view, _} = live(conn, "/settings")

    for _ <- 1..2 do
      render_patch(view, "/settings?section=secrets")
      assert has_element?(view, "#saved-secrets button[phx-click='delete_secret']")
      view |> element("#settings-nav-general") |> render_click()
      assert has_element?(view, "#project-settings-form")
    end
  end

  test "missing deployment key does not affect ordinary configuration", %{conn: conn} do
    key = Application.fetch_env!(:web_app, :secrets_key)
    Application.delete_env(:web_app, :secrets_key)
    on_exit(fn -> Application.put_env(:web_app, :secrets_key, key) end)
    {:ok, view, _} = live(conn, "/settings?section=secrets")
    assert has_element?(view, "#secrets-unavailable")
    refute has_element?(view, "#settings-secrets form")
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
