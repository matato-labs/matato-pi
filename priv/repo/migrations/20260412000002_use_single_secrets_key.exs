defmodule WebApp.Repo.Migrations.UseSingleSecretsKey do
  use Ecto.Migration

  def up do
    rows = repo().query!("SELECT key, ciphertext, key_version FROM secrets", [], log: false).rows
    Enum.each(rows, &reencrypt/1)

    alter table(:secrets) do
      remove(:key_version)
    end
  end

  def down do
    raise "Restore a backup to reverse the single-key secrets migration"
  end

  defp reencrypt([name, ciphertext, version]) do
    key = Application.get_env(:web_app, :secrets_key)
    old_aad = Jason.encode!(["pi-bot-secret", name, version])

    with key when is_binary(key) <- key,
         {:ok, value} <- Plug.Crypto.MessageEncryptor.decrypt(ciphertext, old_aad, key, "") do
      encrypted =
        Plug.Crypto.MessageEncryptor.encrypt(
          value,
          Jason.encode!(["pi-bot-secret", name]),
          key,
          ""
        )

      repo().query!("UPDATE secrets SET ciphertext = ? WHERE key = ?", [encrypted, name],
        log: false
      )
    else
      _ ->
        raise "Secrets migration requires PI_BOT_SECRETS_KEY to decrypt every existing secret; no secrets changed. Restore the original keys and consolidate secrets before retrying."
    end
  end
end
