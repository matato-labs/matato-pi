defmodule WebAppWeb.Router do
  use WebAppWeb, :router

  import Phoenix.LiveDashboard.Router

  pipeline :browser do
    plug :accepts, ["html"]
    plug :fetch_session
    plug :fetch_live_flash
    plug :put_root_layout, html: {WebAppWeb.Layouts, :root}
    plug :protect_from_forgery
    plug :put_secure_browser_headers
  end

  pipeline :api do
    plug :accepts, ["json"]
  end

  pipeline :peer do
    plug WebAppWeb.PeerAuth
  end

  scope "/api/internal", WebAppWeb do
    pipe_through [:api, :peer]

    get "/agents", CoordinationController, :agents
    post "/coordinate-bots", CoordinationController, :coordinate
    get "/assignment-status", CoordinationController, :status
    get "/threads", CoordinationController, :threads
  end

  scope "/", WebAppWeb do
    pipe_through :browser

    live "/", SessionLive, :index
    live "/settings", SettingsLive, :edit
    live "/sessions/:id", AgentLive, :show
    live "/agents", AgentSettingsLive, :index
    live "/agents/new", AgentSettingsLive, :new
    live "/agents/:id/edit", AgentSettingsLive, :edit
    live "/automations/:id", AutomationLive, :show
    live "/automation-runs/:id", AutomationRunLive, :show
  end

  scope "/api", WebAppWeb do
    pipe_through :api

    resources "/automations", AutomationController,
      only: [:index, :show, :create, :update, :delete]

    post "/sessions", SessionController, :create
  end

  # Runtime observability dashboard. Available in every environment.
  # Destructive dashboard actions stay disabled.
  scope "/" do
    pipe_through :browser

    live_dashboard "/dashboard",
      metrics: WebAppWeb.Telemetry,
      ecto_repos: [WebApp.Data.Repo],
      allow_destructive_actions: false
  end

  # Enable LiveDashboard and Swoosh mailbox preview in development
  if Application.compile_env(:web_app, :dev_routes) do
    scope "/dev" do
      pipe_through :browser

      live_dashboard "/dashboard",
        metrics: WebAppWeb.Telemetry,
        ecto_repos: [WebApp.Data.Repo],
        live_session_name: :dev_dashboard

      forward "/mailbox", Plug.Swoosh.MailboxPreview
    end
  end
end
