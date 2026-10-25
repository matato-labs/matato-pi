defmodule WebApp.Bridge do
  @moduledoc "Process-lifetime credentials for the private Pi automation bridge."
  use Boundary, top_level?: true, exports: []

  @registry WebApp.Bridge.Registry
  @scopes ~w(automations:read automations:write)

  def child_specs, do: [{Registry, keys: :unique, name: @registry}]

  def issue(profile) do
    token = :crypto.strong_rand_bytes(32) |> Base.url_encode64(padding: false)
    identity = if profile, do: profile.id
    {:ok, _} = Registry.register(@registry, hash(token), identity)
    token
  end

  def scope(token) do
    case Registry.lookup(@registry, hash(token)) do
      [{owner, identity}] ->
        if Process.alive?(owner), do: %{scopes: @scopes, execution_identity: identity}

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
