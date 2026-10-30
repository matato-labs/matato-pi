defmodule WebApp.Settings do
  use Boundary, top_level?: true, deps: [WebApp.Data], exports: [Configuration]

  import Ecto.Query
  alias WebApp.Data.Repo
  alias WebApp.Settings.{Configuration, Encryption, Secret}

  def get do
    case Repo.get(Configuration, 1) do
      nil ->
        Repo.insert!(%Configuration{id: 1}, on_conflict: :nothing)
        Repo.get!(Configuration, 1)

      configuration ->
        configuration
    end
  end

  def change(configuration, attributes \\ %{}),
    do: Configuration.changeset(configuration, attributes)

  def update(attributes), do: get() |> change(attributes) |> Repo.update()

  def resolve(overrides \\ %{}) do
    defaults = get()

    %{
      model: Map.get(overrides, :model) || defaults.model,
      thinking_level: Map.get(overrides, :thinking_level) || defaults.thinking_level
    }
  end

  def load_encryption_key(encoded), do: Encryption.decode_key(encoded)
  def secrets_configured?, do: Encryption.configured?()

  def list_secrets do
    Repo.all(
      from(secret in Secret,
        order_by: secret.key,
        select: %{key: secret.key, updated_at: secret.updated_at}
      )
    )
  end

  def put_secret(attributes) when is_map(attributes) do
    with {:ok, secret} <- attributes |> Secret.changeset() |> Ecto.Changeset.apply_action(:insert),
         {:ok, encrypted} <- Encryption.encrypt(secret.key, secret.value) do
      upsert(Secret, secret.key, encrypted)
      :ok
    else
      {:error, :not_configured} -> {:error, :not_configured}
      {:error, _changeset} -> {:error, :invalid_secret}
    end
  end

  def put_secret(_attributes), do: {:error, :invalid_secret}

  # Backend-only: never expose this through a controller, LiveView, or Pi bridge.
  def fetch_secret(key) do
    case Repo.get(Secret, key) do
      nil -> {:error, :not_found}
      secret -> Encryption.decrypt(secret)
    end
  end

  def delete_secret(key) do
    Repo.delete_all(from(secret in Secret, where: secret.key == ^key))
    :ok
  end

  defp upsert(schema, key, attributes) do
    now = DateTime.utc_now()

    schema
    |> struct(Map.merge(attributes, %{key: key, inserted_at: now, updated_at: now}))
    |> Repo.insert!(
      on_conflict: {:replace, [:updated_at | Map.keys(attributes)]},
      conflict_target: :key
    )
  end
end
