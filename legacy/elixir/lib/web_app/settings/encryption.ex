defmodule WebApp.Settings.Encryption do
  @moduledoc false

  def decode_key(encoded) do
    case Base.decode64(encoded) do
      {:ok, key} when byte_size(key) == 32 -> key
      _ -> raise "PI_BOT_SECRETS_KEY must be a base64-encoded 32-byte key"
    end
  end

  def configured?, do: Application.get_env(:web_app, :secrets_key) != nil

  def encrypt(name, value) do
    case Application.get_env(:web_app, :secrets_key) do
      nil -> {:error, :not_configured}
      key -> {:ok, %{ciphertext: Plug.Crypto.MessageEncryptor.encrypt(value, aad(name), key, "")}}
    end
  end

  def decrypt(secret) do
    with key when is_binary(key) <- Application.get_env(:web_app, :secrets_key),
         {:ok, value} <-
           Plug.Crypto.MessageEncryptor.decrypt(secret.ciphertext, aad(secret.key), key, "") do
      {:ok, value}
    else
      _ -> {:error, :unavailable}
    end
  end

  defp aad(name), do: Jason.encode!(["pi-bot-secret", name])
end
