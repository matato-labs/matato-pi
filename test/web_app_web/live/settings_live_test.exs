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
    {:ok, _} = Settings.update(%{model: "anthropic/claude-sonnet-4-6"})
    {:ok, home, _} = live(conn, "/")
    assert has_element?(home, "#project-settings-link[href='/settings'] .hero-cog-6-tooth")
    refute has_element?(home, "#agent-settings-link")

    {:ok, view, _} =
      home |> element("#project-settings-link") |> render_click() |> follow_redirect(conn)

    refute has_element?(view, "#project-defaults-help")
    assert has_element?(view, "#project-settings h1")
    assert has_element?(view, "#settings-navigation")
    assert has_element?(view, "#settings-nav-general[aria-current='page']", "Settings")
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

    assert has_element?(
             refreshed,
             "#configuration_model option[value='anthropic/claude-sonnet-4-6'][selected]"
           )

    refreshed
    |> form("#project-settings-form",
      configuration: %{model: "", thinking_level: "off"}
    )
    |> render_submit()

    assert %{model: nil, thinking_level: "off"} = Settings.get()
  end

  test "channels navigation opens the private connection manager", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings")
    assert has_element?(view, "#settings-nav-channels[href='/settings/channels']")

    {:ok, channels, _} =
      view |> element("#settings-nav-channels") |> render_click() |> follow_redirect(conn)

    assert has_element?(channels, "#channel-settings")
    assert has_element?(channels, "#channel-connections")
  end

  test "section navigation discards unsaved defaults without a guard", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings")

    render_change(view, "validate", %{"configuration" => %{"model" => "not-saved"}})

    assert has_element?(view, "#configuration_model option[value='not-saved'][selected]")
    refute has_element?(view, "#project-settings[phx-hook]")
    refute has_element?(view, "#project-settings[data-unsaved]")
    render_patch(view, "/settings?section=secrets")
    view |> element("#settings-nav-general") |> render_click()
    refute has_element?(view, "#configuration_model option[value='not-saved']")
    refute has_element?(view, "#settings-unsaved")
    assert Settings.get().model == nil
  end

  test "sidebar links open secrets, integrations, and settings", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings")
    view |> element("#settings-nav-secrets") |> render_click()
    assert has_element?(view, "#settings-secrets")
    assert has_element?(view, "#settings-nav-secrets[aria-current='page']")

    {:ok, integrations, _} =
      view |> element("#settings-nav-access") |> render_click() |> follow_redirect(conn)

    assert has_element?(integrations, "#credential-form")
    assert has_element?(integrations, "#settings-nav-access[aria-current='page']", "Integrations")

    {:ok, settings, _} =
      integrations |> element("#settings-nav-general") |> render_click() |> follow_redirect(conn)

    assert has_element?(settings, "#project-settings-form")
  end

  test "shows invalid model without changing saved defaults", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings")
    invalid_model = String.duplicate("m", 241)

    render_change(view, "validate", %{"configuration" => %{"model" => invalid_model}})

    assert has_element?(view, "#project-settings-form .text-error")

    view
    |> form("#project-settings-form", configuration: %{model: invalid_model})
    |> render_submit()

    assert has_element?(view, "#project-settings-form .text-error")
    assert %{model: nil, thinking_level: "off"} = Settings.get()
    refute has_element?(view, "#flash-info")
  end
end
