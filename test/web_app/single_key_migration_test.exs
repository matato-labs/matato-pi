defmodule WebApp.SingleKeyMigrationTest do
  use ExUnit.Case, async: false

  alias WebApp.Data.Repo
  alias WebApp.Settings

  setup do
    root = Path.join(System.tmp_dir!(), "single-key-#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)
    key = Application.fetch_env!(:web_app, :secrets_key)
    on_exit(fn -> Application.put_env(:web_app, :secrets_key, key) end)

    repo =
      start_supervised!({Repo, name: nil, database: Path.join(root, "db.sqlite3"), pool_size: 1})

    Repo.put_dynamic_repo(repo)

    Ecto.Migrator.run(
      Repo,
      [
        {20_260_411_000_000, WebApp.Repo.Migrations.CreatePersistenceTables},
        {20_260_412_000_000, WebApp.Repo.Migrations.CreateKeyValueSettings}
      ],
      :up,
      all: true,
      dynamic_repo: repo,
      log: false
    )

    %{repo: repo, key: key}
  end

  test "preserves existing secrets and removes their key versions", %{repo: repo, key: key} do
    insert_legacy("service.first", "first-value", "v1", key)
    insert_legacy("service.second", "second-value", "v2", key)
    assert [_] = migrate(repo)
    assert {:ok, "first-value"} = Settings.fetch_secret("service.first")
    assert {:ok, "second-value"} = Settings.fetch_secret("service.second")
    columns = Repo.query!("PRAGMA table_info(secrets)").rows |> Enum.map(&Enum.at(&1, 1))
    refute "key_version" in columns
  end

  test "a corrupt row rolls back all ciphertext changes and keeps the version column", %{
    repo: repo,
    key: key
  } do
    insert_legacy("service.first", "first-value", "v1", key)
    insert_legacy("service.second", "second-value", "v1", key)
    Repo.query!("UPDATE secrets SET ciphertext = 'corrupt' WHERE key = 'service.second'")
    before = Repo.query!("SELECT key, ciphertext, key_version FROM secrets ORDER BY key").rows
    assert_raise RuntimeError, ~r/no secrets changed/, fn -> migrate(repo) end

    assert ^before =
             Repo.query!("SELECT key, ciphertext, key_version FROM secrets ORDER BY key").rows
  end

  test "missing or wrong encryption keys leave existing secrets unchanged", %{
    repo: repo,
    key: key
  } do
    insert_legacy("service.token", "private-value", "v1", key)
    before = Repo.query!("SELECT ciphertext, key_version FROM secrets").rows

    Application.delete_env(:web_app, :secrets_key)
    assert_raise RuntimeError, ~r/no secrets changed/, fn -> migrate(repo) end
    Application.put_env(:web_app, :secrets_key, :crypto.strong_rand_bytes(32))
    assert_raise RuntimeError, ~r/no secrets changed/, fn -> migrate(repo) end
    assert ^before = Repo.query!("SELECT ciphertext, key_version FROM secrets").rows

    Application.put_env(:web_app, :secrets_key, key)
    assert [_] = migrate(repo)
    assert {:ok, "private-value"} = Settings.fetch_secret("service.token")
  end

  defp migrate(repo) do
    Ecto.Migrator.run(
      Repo,
      [{20_260_412_000_002, WebApp.Repo.Migrations.UseSingleSecretsKey}],
      :up,
      all: true,
      dynamic_repo: repo,
      log: false
    )
  end

  defp insert_legacy(name, value, version, key) do
    ciphertext =
      Plug.Crypto.MessageEncryptor.encrypt(
        value,
        Jason.encode!(["pi-bot-secret", name, version]),
        key,
        ""
      )

    Repo.query!(
      "INSERT INTO secrets (key, ciphertext, key_version, inserted_at, updated_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      [name, ciphertext, version]
    )
  end
end
