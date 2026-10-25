defmodule WebApp.Settings do
  use Boundary, top_level?: true, deps: [WebApp.Data], exports: [Configuration]

  import Ecto.Query
  alias WebApp.Data.Repo
  alias WebApp.Settings.{Configuration, Keyring, KeyValue, Secret}

  @keys [model: "execution.model", thinking_level: "execution.thinkingLevel"]

  def get do
    values = Repo.all(KeyValue) |> Map.new(&{&1.key, &1.value["value"]})

    %Configuration{
      model: Map.get(values, @keys[:model]),
      thinking_level: Map.get(values, @keys[:thinking_level], "off")
    }
  end

  def change(configuration, attributes \\ %{}),
    do: Configuration.changeset(configuration, attributes)

  def update(attributes) do
    changeset = get() |> change(attributes)

    case Ecto.Changeset.apply_action(changeset, :update) do
      {:ok, configuration} ->
        Repo.transact(fn ->
          Enum.each(changeset.changes, &persist_setting/1)

          {:ok, configuration}
        end)

      error ->
        error
    end
  end

  def resolve(overrides \\ %{}) do
    defaults = get()

    %{
      model: Map.get(overrides, :model) || defaults.model,
      thinking_level: Map.get(overrides, :thinking_level) || defaults.thinking_level
    }
  end

  def load_keyring(path), do: Keyring.load_file(path)
  def secrets_configured?, do: Keyring.configured?()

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
         {:ok, encrypted} <- Keyring.encrypt(secret.key, secret.value) do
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
      secret -> Keyring.decrypt(secret)
    end
  end

  def delete_secret(key) do
    Repo.delete_all(from(secret in Secret, where: secret.key == ^key))
    :ok
  end

  def rotate_secrets do
    if secrets_configured?(), do: rotate_configured_secrets(), else: {:error, :unavailable}
  end

  defp rotate_configured_secrets do
    Repo.transact(fn ->
      Enum.each(Repo.all(Secret), &rotate_secret/1)

      {:ok, :rotated}
    end)
  end

  defp persist_setting({field, value}),
    do: upsert(KeyValue, Keyword.fetch!(@keys, field), %{value: %{"value" => value}})

  defp rotate_secret(secret) do
    with {:ok, value} <- Keyring.decrypt(secret),
         {:ok, encrypted} <- Keyring.encrypt(secret.key, value) do
      upsert(Secret, secret.key, encrypted)
    else
      _ -> Repo.rollback(:unavailable)
    end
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
