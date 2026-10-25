defmodule WebAppWeb.Router do
  use WebAppWeb, :router

  import Phoenix.LiveDashboard.Router
  import WebAppWeb.Auth

  pipeline :browser do
    plug :accepts, ["html"]
    plug :fetch_session
    plug :fetch_live_flash
    plug :put_root_layout, html: {WebAppWeb.Layouts, :root}
    plug :protect_from_forgery
    plug :put_secure_browser_headers
    plug :fetch_current_scope
  end

  pipeline :administrator do
    plug :require_administrator
  end

  pipeline :api do
    plug :accepts, ["json"]
  end

  pipeline :session_write do
    plug :require_api_scope, "sessions:write"
  end

  pipeline :automation_read do
    plug :require_api_scope, "automations:read"
  end

  pipeline :automation_write do
    plug :require_api_scope, "automations:write"
  end

  pipeline :bot_message_read do
    plug :require_api_scope, "bot_messages:read"
  end

  pipeline :bot_message_write do
    plug :require_api_scope, "bot_messages:write"
  end

  scope "/api/internal", WebAppWeb do
    pipe_through [:api, :bot_message_read]

    get "/agents", BotMessageController, :agents
    get "/bot-messages", BotMessageController, :message_status
    get "/threads", BotMessageController, :threads
  end

  scope "/api/internal", WebAppWeb do
    pipe_through [:api, :bot_message_write]

    post "/bot-messages", BotMessageController, :send_message
  end

  scope "/", WebAppWeb do
    pipe_through :browser
    get "/login", AuthController, :new
    post "/login", AuthController, :create
    get "/signup", AuthController, :signup
    post "/signup", AuthController, :register
    delete "/logout", AuthController, :delete
  end

  scope "/", WebAppWeb do
    pipe_through [:browser, :administrator]

    live_session :administrator, on_mount: [{WebAppWeb.Auth, :require_administrator}] do
      live "/", SessionLive, :index
      live "/settings", SettingsLive, :edit
      live "/settings/access", AccessLive, :index
      live "/sessions/:id", AgentLive, :show
      live "/agents", AgentSettingsLive, :index
      live "/agents/new", AgentSettingsLive, :new
      live "/agents/:id/edit", AgentSettingsLive, :edit
      live "/automations/:id", AutomationLive, :show
      live "/automation-runs/:id", AutomationRunLive, :show
    end
  end

  scope "/api", WebAppWeb do
    pipe_through [:api, :automation_read]
    resources "/automations", AutomationController, only: [:index, :show]
  end

  scope "/api", WebAppWeb do
    pipe_through [:api, :automation_write]
    resources "/automations", AutomationController, only: [:create, :update, :delete]
  end

  scope "/api", WebAppWeb do
    pipe_through [:api, :session_write]
    post "/sessions", SessionController, :create
  end

  scope "/" do
    pipe_through [:browser, :administrator]

    live_dashboard "/dashboard",
      metrics: WebAppWeb.Telemetry,
      ecto_repos: [WebApp.Data.Repo],
      allow_destructive_actions: false,
      on_mount: [{WebAppWeb.Auth, :require_administrator}]
  end

  if Application.compile_env(:web_app, :dev_routes) do
    scope "/dev" do
      pipe_through [:browser, :administrator]

      live_dashboard "/dashboard",
        metrics: WebAppWeb.Telemetry,
        ecto_repos: [WebApp.Data.Repo],
        allow_destructive_actions: false,
        live_session_name: :dev_dashboard,
        on_mount: [{WebAppWeb.Auth, :require_administrator}]

      forward "/mailbox", Plug.Swoosh.MailboxPreview
    end
  end
end
