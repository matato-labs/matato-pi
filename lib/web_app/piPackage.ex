defmodule WebApp.PiPackage do
  @moduledoc "Pi automation resources and per-child connection context."
  use Boundary, top_level?: true, deps: [WebApp.Bridge], exports: []

  def args do
    root = Path.expand("../../pi-package", __DIR__)

    ["--extension", root]
  end

  def env(profile \\ nil) do
    id = if profile, do: to_charlist(to_string(profile.id)), else: false

    token = WebApp.Bridge.issue(profile)
    url = Application.fetch_env!(:web_app, :bridge_url)

    [
      {~c"PI_BOT_AGENT_ID", id},
      {~c"PI_BOT_BRIDGE_TOKEN", String.to_charlist(token)},
      {~c"PI_BOT_BRIDGE_URL", String.to_charlist(url)}
      | private_env()
    ]
  end

  def revoke, do: WebApp.Bridge.revoke()

  def private_env do
    Enum.map(
      ~w(SECRET_KEY_BASE PI_BOT_SECRETS_KEY PI_BOT_SECRETS_KEY_FILE PI_BOT_ADMIN_PASSWORD_FILE TELEGRAM_BOT_TOKEN DISCORD_BOT_TOKEN),
      &{String.to_charlist(&1), false}
    )
  end
end
