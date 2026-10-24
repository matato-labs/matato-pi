defmodule WebApp.PiPackage do
  @moduledoc "Pi automation resources and per-child connection context."
  use Boundary, top_level?: true, exports: []

  def args do
    root = Application.app_dir(:web_app, "priv/piAutomation")

    [
      "--extension",
      Path.join(root, "extensions/automations.ts"),
      "--skill",
      Path.join(root, "skills")
    ]
  end

  def env(profile \\ nil) do
    url = Application.fetch_env!(:web_app, :automation_api_url)
    id = if profile, do: to_charlist(to_string(profile.id)), else: false

    [{~c"PI_BOT_API_URL", to_charlist(url)}, {~c"PI_BOT_AGENT_ID", id}]
  end
end
