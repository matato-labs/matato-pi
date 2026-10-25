defmodule WebApp.PiPackage do
  @moduledoc "Pi resources and per-child connection context."
  use Boundary, top_level?: true, deps: [WebApp.Bridge], exports: []

  def args do
    root = Path.expand("../../pi-package", __DIR__)

    ["--extension", root]
  end

  def env(profile \\ nil, context \\ nil) do
    id = if profile, do: to_charlist(to_string(profile.id)), else: false

    session_id = if profile && context, do: context.session_id
    token = WebApp.Bridge.issue(profile, session_id)

    [
      {~c"PI_BOT_AGENT_ID", id},
      {~c"PI_BOT_BRIDGE_TOKEN", String.to_charlist(token)}
      | peer_env(profile, context) ++ env_vars_to_unset_in_child()
    ]
  end

  def revoke, do: WebApp.Bridge.revoke()

  @doc """
  Returns environment entries that prevent child processes from inheriting server secrets.

  Each `{name, false}` entry tells `Port.open/2` to unset that variable in the
  child process only. The server environment stays unchanged. For `System.cmd/3`,
  callers must convert the name to a string and `false` to `nil`.
  """
  def env_vars_to_unset_in_child do
    Enum.map(
      ~w(SECRET_KEY_BASE PI_BOT_SECRETS_KEY PI_BOT_SECRETS_KEY_FILE TELEGRAM_BOT_TOKEN DISCORD_BOT_TOKEN),
      &{String.to_charlist(&1), false}
    )
  end

  defp peer_env(%{id: _id}, %{session_id: session_id}) do
    [{~c"PI_BOT_SESSION_ID", to_charlist(session_id)}]
  end

  defp peer_env(_profile, _context), do: [{~c"PI_BOT_SESSION_ID", false}]
end
