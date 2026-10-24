defmodule WebApp.PiPackage do
  @moduledoc "Pi resources and per-child connection context."
  use Boundary, top_level?: true, exports: []

  def args do
    root = Path.expand("../../pi-package", __DIR__)

    ["--extension", root]
  end

  def env(profile \\ nil, context \\ nil) do
    id = if profile, do: to_charlist(to_string(profile.id)), else: false

    [{~c"PI_BOT_AGENT_ID", id} | peer_env(profile, context)]
  end

  defp peer_env(%{id: _id}, %{session_id: session_id, token: token}) do
    [
      {~c"PI_BOT_SESSION_ID", to_charlist(session_id)},
      {~c"PI_BOT_TOKEN", to_charlist(token)},
      {~c"PI_BOT_URL", Application.fetch_env!(:web_app, :peer_api_url) |> to_charlist()}
    ]
  end

  defp peer_env(_profile, _context) do
    Enum.map(~w(PI_BOT_SESSION_ID PI_BOT_TOKEN PI_BOT_URL), &{to_charlist(&1), false})
  end
end
