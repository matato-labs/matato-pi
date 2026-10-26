defmodule WebApp.Bridge do
  @moduledoc "Process-lifetime credentials for the private Pi bridge."
  use Boundary, top_level?: true, exports: []

  @registry WebApp.Bridge.Registry
  @scopes ~w(automations:read automations:write)

  def child_specs, do: [{Registry, keys: :unique, name: @registry}]

  def issue(profile, session_id \\ nil) do
    token = :crypto.strong_rand_bytes(32) |> Base.url_encode64(padding: false)
    identity = if profile, do: profile.id

    peer_scopes =
      if identity && session_id, do: ~w(bot_messages:read bot_messages:write), else: []

    channel_scopes = if session_id, do: ~w(channels:status channels:action), else: []
    scopes = @scopes ++ peer_scopes ++ channel_scopes
    scope = %{scopes: scopes, execution_identity: identity, session_id: session_id}
    {:ok, _} = Registry.register(@registry, hash(token), scope)
    token
  end

  def scope(token) do
    case Registry.lookup(@registry, hash(token)) do
      [{owner, scope}] ->
        if Process.alive?(owner), do: scope

      [] ->
        nil
    end
  end

  def revoke do
    Enum.each(Registry.keys(@registry, self()), &Registry.unregister(@registry, &1))
    :ok
  end

  defp hash(token), do: :crypto.hash(:sha256, token)
end
