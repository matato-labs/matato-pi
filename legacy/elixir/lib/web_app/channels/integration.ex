defmodule WebApp.Channels.Integration do
  @moduledoc false
  alias WebApp.Channels
  alias WebApp.Channels.{Connection, Worker}
  alias WebApp.Data.Repo
  alias WebApp.Settings

  def save(provider, token, ids)
      when provider in ["telegram", "discord"] and is_binary(token) and is_list(ids) do
    :global.trans({{__MODULE__, provider}, self()}, fn -> save_provider(provider, token, ids) end)
  end

  def save(_provider, _token, _ids), do: {:error, :invalid_integration}

  defp save_provider(provider, token, ids) do
    connection =
      Enum.find(Channels.list_connections(), &(&1.provider == provider)) || %Connection{}

    key = "channels.#{provider}.botToken"

    changeset =
      Connection.changeset(connection, %{
        "provider" => provider,
        "label" => if(provider == "telegram", do: "Telegram", else: "Discord"),
        "mode" => if(provider == "telegram", do: "polling", else: "gateway"),
        "secret_ref" => key,
        "enabled" => true,
        "agent_id" => nil,
        "allowed_sender_ids" => ids,
        "allowed_destination_ids" => [],
        "config" => %{}
      })
      |> validate_ids(ids)

    with {:ok, _} <- Ecto.Changeset.apply_action(changeset, :insert),
         {:ok, token} <- token_value(token, connection),
         :ok <- encryption_ready(),
         :ok <- disconnect(connection),
         {:ok, saved} <- persist(connection, changeset, key, token),
         :ok <- Channels.connect(saved.id) do
      {:ok, Channels.status(saved.id)}
    end
  end

  defp validate_ids(changeset, ids) do
    if ids == [] or
         Enum.any?(
           ids,
           &(not is_binary(&1) or String.trim(&1) == "" or String.contains?(&1, "*"))
         ),
       do:
         Ecto.Changeset.add_error(
           changeset,
           :allowed_sender_ids,
           "must contain exact nonempty user IDs"
         ),
       else: changeset
  end

  defp token_value(token, connection) do
    if String.trim(token) == "" do
      case Settings.fetch_secret(connection.secret_ref || "") do
        {:ok, value} -> {:ok, value}
        _ -> {:error, :token_required}
      end
    else
      value = String.trim(token)
      if String.length(value) <= 16_384, do: {:ok, value}, else: {:error, :invalid_token}
    end
  end

  defp encryption_ready do
    if Settings.secrets_configured?(), do: :ok, else: {:error, :not_configured}
  end

  defp disconnect(%{id: nil}), do: :ok
  defp disconnect(connection), do: Channels.disconnect(connection.id)

  defp persist(connection, changeset, key, token) do
    Worker.run(fn ->
      Repo.transaction(fn -> store(connection, changeset, key, token) end)
    end)
  end

  defp store(connection, changeset, key, token) do
    with :ok <- Settings.put_secret(%{key: key, value: token}),
         {:ok, saved} <- save_connection(connection, changeset, token) do
      saved
    else
      {:error, reason} -> Repo.rollback(reason)
    end
  end

  defp save_connection(connection, changeset, token) do
    current = if connection.id, do: Channels.status(connection.id), else: connection

    reset =
      if current.credential_fingerprint != WebApp.Channels.Credentials.fingerprint(token),
        do: %{bot_id: nil, cursor: nil, credential_fingerprint: nil},
        else: %{}

    current
    |> Ecto.Changeset.change(Map.merge(changeset.changes, reset))
    |> Ecto.Changeset.change(last_error: nil, next_attempt_at: nil)
    |> Repo.insert_or_update()
  end
end
