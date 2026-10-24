defmodule WebApp.PiPackage do
  @moduledoc "Pi automation resources and per-child connection context."
  use Boundary, top_level?: true, exports: []

  def args do
    root = Path.expand("../../pi-package", __DIR__)

    [
      "--extension",
      Path.join(root, "extensions/automations.ts"),
      "--skill",
      Path.join(root, "skills")
    ]
  end

  def env(profile \\ nil) do
    id = if profile, do: to_charlist(to_string(profile.id)), else: false

    [{~c"PI_BOT_AGENT_ID", id}]
  end
end
