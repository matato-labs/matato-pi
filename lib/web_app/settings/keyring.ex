defmodule WebApp.Settings.Keyring do
  @moduledoc false

  def load_file(path) do
    stat = File.stat!(path)

    if stat.type != :regular or Bitwise.band(stat.mode, 0o077) != 0 or stat.size > 65_536 do
      raise "Secret keyring must be a regular owner-only file (chmod 600), at most 64 KiB"
    end

    case Jason.decode(File.read!(path)) do
      {:ok, %{"active" => active, "keys" => encoded_keys}}
      when is_binary(active) and is_map(encoded_keys) ->
        keys = Map.new(encoded_keys, fn {version, encoded} -> {version, decode_key(encoded)} end)
        unless Map.has_key?(keys, active), do: raise("Active secret encryption key is missing")
        %{active: active, keys: keys}

      _ ->
        raise "Invalid secret keyring: expected active version and keys object"
    end
  end

  defp decode_key(encoded) when is_binary(encoded) do
    case Base.decode64(encoded) do
      {:ok, key} when byte_size(key) == 32 -> key
      _ -> raise "Secret encryption keys must be base64-encoded 32-byte values"
    end
  end

  defp decode_key(_encoded),
    do: raise("Secret encryption keys must be base64-encoded 32-byte values")

  def configured?, do: Application.get_env(:web_app, :secret_keyring) != nil

  def encrypt(name, value) do
    case Application.get_env(:web_app, :secret_keyring) do
      nil ->
        {:error, :not_configured}

      %{active: version, keys: keys} ->
        encrypt_with(name, value, version, Map.fetch!(keys, version))
    end
  end

  def decrypt(secret) do
    with %{keys: keys} <- Application.get_env(:web_app, :secret_keyring),
         {:ok, key} <- Map.fetch(keys, secret.key_version),
         {:ok, value} <-
           Plug.Crypto.MessageEncryptor.decrypt(
             secret.ciphertext,
             aad(secret.key, secret.key_version),
             key,
             ""
           ) do
      {:ok, value}
    else
      _ -> {:error, :unavailable}
    end
  end

  defp encrypt_with(name, value, version, key) do
    ciphertext = Plug.Crypto.MessageEncryptor.encrypt(value, aad(name, version), key, "")
    {:ok, %{ciphertext: ciphertext, key_version: version}}
  end

  defp aad(name, version), do: Jason.encode!(["pi-bot-secret", name, version])
end
