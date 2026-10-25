defmodule WebAppWeb.SettingsLiveTest do
  use WebAppWeb.ConnCase, async: false

  setup :authenticate_administrator

  import Phoenix.LiveViewTest
  alias WebApp.Settings

  setup do
    configuration = Settings.get()
    attrs = Map.take(configuration, [:model, :thinking_level])
    on_exit(fn -> Settings.update(attrs) end)
    {:ok, _} = Settings.update(%{model: nil, thinking_level: "off"})
    :ok
  end

  test "opens project settings from the rail and saves defaults", %{conn: conn} do
    {:ok, home, _} = live(conn, "/")
    assert has_element?(home, "#project-settings-link[href='/settings'] .hero-cog-6-tooth")
    refute has_element?(home, "#agent-settings-link")

    {:ok, view, _} =
      home |> element("#project-settings-link") |> render_click() |> follow_redirect(conn)

    refute has_element?(view, "#project-defaults-help")
    refute has_element?(view, "#project-settings h1")
    refute has_element?(view, "#settings-navigation")
    refute has_element?(view, "#project-settings-form [name='configuration[provider]']")
    assert has_element?(view, "#project-settings-form [name='configuration[model]']")
    assert has_element?(view, "#project-settings-form option[value='off'][selected]")

    view
    |> form("#project-settings-form",
      configuration: %{model: "anthropic/claude-sonnet-4-6", thinking_level: "high"}
    )
    |> render_submit()

    assert %{model: "anthropic/claude-sonnet-4-6", thinking_level: "high"} =
             Settings.get()

    assert has_element?(view, "#flash-info", "Project defaults saved")
    {:ok, refreshed, _} = live(conn, "/settings")
    assert has_element?(refreshed, "#project-settings-form [value='anthropic/claude-sonnet-4-6']")

    refreshed
    |> form("#project-settings-form",
      configuration: %{model: "", thinking_level: "off"}
    )
    |> render_submit()

    assert %{model: nil, thinking_level: "off"} = Settings.get()
  end

  test "section navigation discards unsaved defaults without a guard", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings")

    view
    |> form("#project-settings-form", configuration: %{model: "not-saved"})
    |> render_change()

    assert has_element?(view, "#project-settings-form input[value='not-saved']")
    refute has_element?(view, "#project-settings[phx-hook]")
    refute has_element?(view, "#project-settings[data-unsaved]")
    render_patch(view, "/settings?section=secrets")
    view |> element("#settings-nav-general") |> render_click()
    refute has_element?(view, "#project-settings-form input[value='not-saved']")
    refute has_element?(view, "#settings-unsaved")
    assert Settings.get().model == nil
  end

  test "shows invalid model without changing saved defaults", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings")
    invalid_model = String.duplicate("m", 241)

    view
    |> form("#project-settings-form", configuration: %{model: invalid_model})
    |> render_change()

    assert has_element?(view, "#project-settings-form .text-error")

    view
    |> form("#project-settings-form", configuration: %{model: invalid_model})
    |> render_submit()

    assert has_element?(view, "#project-settings-form .text-error")
    assert %{model: nil, thinking_level: "off"} = Settings.get()
    refute has_element?(view, "#flash-info")
  end
end
