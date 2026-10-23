defmodule WebAppWeb.SettingsLiveTest do
  use WebAppWeb.ConnCase, async: false

  import Phoenix.LiveViewTest
  alias WebApp.Settings

  setup do
    configuration = Settings.get()
    attrs = Map.take(configuration, [:provider, :model, :thinking_level])
    on_exit(fn -> Settings.update(attrs) end)
    {:ok, _} = Settings.update(%{provider: nil, model: nil, thinking_level: "off"})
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
    assert has_element?(view, "#project-settings-form [name='configuration[provider]']")
    assert has_element?(view, "#project-settings-form [name='configuration[model]']")
    assert has_element?(view, "#project-settings-form option[value='off'][selected]")

    view
    |> form("#project-settings-form",
      configuration: %{provider: "anthropic", model: "claude-sonnet-4-6", thinking_level: "high"}
    )
    |> render_submit()

    assert %{provider: "anthropic", model: "claude-sonnet-4-6", thinking_level: "high"} =
             Settings.get()

    assert has_element?(view, "#flash-info", "Project defaults saved")
    {:ok, refreshed, _} = live(conn, "/settings")
    assert has_element?(refreshed, "#project-settings-form [value='claude-sonnet-4-6']")

    refreshed
    |> form("#project-settings-form",
      configuration: %{provider: "", model: "", thinking_level: "off"}
    )
    |> render_submit()

    assert %{provider: nil, model: nil, thinking_level: "off"} = Settings.get()
  end

  test "shows invalid model pair without changing saved defaults", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings")

    view
    |> form("#project-settings-form", configuration: %{provider: "anthropic", model: ""})
    |> render_change()

    assert has_element?(view, "#project-settings-form .text-error")

    view
    |> form("#project-settings-form", configuration: %{provider: "anthropic", model: ""})
    |> render_submit()

    assert has_element?(view, "#project-settings-form .text-error")
    assert %{provider: nil, model: nil, thinking_level: "off"} = Settings.get()
    refute has_element?(view, "#flash-info")
  end
end
