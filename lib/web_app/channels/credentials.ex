defmodule WebApp.Channels.Credentials do
  @moduledoc "Provider identity verification and epoch-bound credential access."
  alias WebApp.Channels.{Connection, Worker}
  alias WebApp.Data.Repo
  alias WebApp.Settings

  def fingerprint(token), do: :crypto.hash(:sha256, token) |> Base.encode16(case: :lower)

  # Identity HTTP is performed by the caller, never inside the Channels coordinator.
  def verify(%Connection{} = connection) do
    with {:ok, token} <- Settings.fetch_secret(connection.secret_ref),
         {:ok, bot_id} <- identity(connection.provider, token),
         true <- is_nil(connection.bot_id) or connection.bot_id == bot_id do
      {:ok, %{connection: connection, bot_id: bot_id, fingerprint: fingerprint(token)}}
    else
      false -> {:error, :bot_identity_changed_requires_new_connection}
      _ -> {:error, :identity_verification_failed}
    end
  rescue
    _ -> {:error, :identity_verification_failed}
  end

  def unchanged?(connection, verified) do
    connection == verified.connection and
      case Settings.fetch_secret(connection.secret_ref) do
        {:ok, token} -> fingerprint(token) == verified.fingerprint
        _ -> false
      end
  end

  def matches?(%Connection{credential_fingerprint: expected, secret_ref: ref, bot_id: bot_id})
      when is_binary(expected) and is_binary(bot_id) and bot_id != "" do
    case Settings.fetch_secret(ref) do
      {:ok, token} -> fingerprint(token) == expected
      _ -> false
    end
  end

  def matches?(%Connection{}), do: false

  def fetch(%Connection{} = connection) do
    with %Connection{state: "connected", enabled: true, bot_id: bot_id} = current
         when is_binary(bot_id) and bot_id != "" <- Repo.get(Connection, connection.id),
         true <-
           current.epoch == connection.epoch and
             current.credential_fingerprint == connection.credential_fingerprint and
             current.secret_ref == connection.secret_ref and current.bot_id == connection.bot_id and
             current.provider == connection.provider,
         fingerprint when is_binary(fingerprint) <- current.credential_fingerprint,
         {:ok, token} <- Settings.fetch_secret(current.secret_ref),
         true <- fingerprint(token) == fingerprint do
      {:ok, token}
    else
      _ ->
        notify_if_current(connection)
        {:error, :credential_changed}
    end
  end

  # Explicit seam for adapter-only unit maps; real Connection structs always use the guard.
  def fetch(%{credential_test_seam: true, secret_ref: ref}), do: Settings.fetch_secret(ref)
  def fetch(_connection), do: {:error, :credential_unavailable}

  # An old request must not retire a newer, successfully reconnected epoch.
  defp notify_if_current(connection) do
    case Repo.get(Connection, connection.id) do
      %Connection{state: "connected", epoch: epoch} when epoch == connection.epoch ->
        if pid = Process.whereis(Worker), do: send(pid, {:credential_changed, connection.id})

      _ ->
        :ok
    end
  end

  defp identity("telegram", token) do
    options = Application.get_env(:web_app, :telegram_req_options, [])

    case Req.request(
           Keyword.merge(options,
             url: "https://api.telegram.org/bot#{token}/getMe",
             method: :post,
             json: %{},
             retry: false,
             redirect: false,
             receive_timeout: 15_000
           )
         ) do
      {:ok, %{status: 200, body: %{"ok" => true, "result" => %{"id" => id, "is_bot" => true}}}}
      when is_integer(id) and id > 0 ->
        {:ok, Integer.to_string(id)}

      _ ->
        {:error, :identity_verification_failed}
    end
  end

  defp identity("discord", token) do
    options = Application.get_env(:web_app, :discord_req_options, [])

    case Req.request(
           Keyword.merge(options,
             url: "https://discord.com/api/v10/users/@me",
             method: :get,
             headers: [{"authorization", "Bot " <> token}],
             retry: false,
             redirect: false,
             receive_timeout: 15_000
           )
         ) do
      {:ok, %{status: 200, body: %{"id" => id, "bot" => true}}} when is_binary(id) and id != "" ->
        {:ok, id}

      _ ->
        {:error, :identity_verification_failed}
    end
  end

  defp identity(_provider, _token), do: {:error, :unsupported_provider}
end
