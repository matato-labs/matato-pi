defmodule WebApp.SecretsTest do
  use ExUnit.Case, async: false

  alias WebApp.Data.Repo
  alias WebApp.Settings

  setup do
    key = Application.fetch_env!(:web_app, :secrets_key)
    Repo.query!("DELETE FROM secrets")

    on_exit(fn ->
      Application.put_env(:web_app, :secrets_key, key)
      Repo.query!("DELETE FROM secrets")
    end)

    :ok
  end

  test "secrets are encrypted, write-only in listings, replaceable and deletable" do
    assert :ok = Settings.put_secret(%{"key" => "service.apiKey", "value" => "private-value"})
    assert {:ok, "private-value"} = Settings.fetch_secret("service.apiKey")
    assert [[ciphertext]] = Repo.query!("SELECT ciphertext FROM secrets").rows
    refute String.contains?(ciphertext, "private-value")

    columns = Repo.query!("PRAGMA table_info(secrets)").rows |> Enum.map(&Enum.at(&1, 1))
    refute "key_version" in columns

    assert [%{key: "service.apiKey", updated_at: %DateTime{}} = metadata] =
             Settings.list_secrets()

    assert Map.keys(metadata) |> Enum.sort() == [:key, :updated_at]
    assert {:error, :invalid_secret} = Settings.put_secret(%{key: "service.apiKey", value: ""})
    assert {:ok, "private-value"} = Settings.fetch_secret("service.apiKey")
    assert :ok = Settings.put_secret(%{key: "service.apiKey", value: "replacement"})
    assert {:ok, "replacement"} = Settings.fetch_secret("service.apiKey")
    assert length(Settings.list_secrets()) == 1

    assert :ok = Settings.delete_secret("service.apiKey")
    assert {:error, :not_found} = Settings.fetch_secret("service.apiKey")
  end

  test "unconfigured encryption and invalid names never persist plaintext" do
    for name <- ["", "../token", "service bad", String.duplicate("x", 161)] do
      assert {:error, :invalid_secret} = Settings.put_secret(%{key: name, value: "secret"})
    end

    Application.delete_env(:web_app, :secrets_key)
    refute Settings.secrets_configured?()

    assert {:error, :not_configured} =
             Settings.put_secret(%{key: "service.token", value: "secret"})

    assert [] = Settings.list_secrets()
  end

  test "ciphertext is bound to its name and fails closed on tampering" do
    :ok = Settings.put_secret(%{key: "service.first", value: "first-value"})
    Repo.query!("UPDATE secrets SET key = 'service.other'")
    assert {:error, :unavailable} = Settings.fetch_secret("service.other")

    Repo.query!("UPDATE secrets SET key = 'service.first', ciphertext = 'tampered'")
    assert {:error, :unavailable} = Settings.fetch_secret("service.first")
  end

  test "missing or changed encryption key requires manually replacing existing secrets" do
    original = Application.fetch_env!(:web_app, :secrets_key)
    :ok = Settings.put_secret(%{key: "service.token", value: "original-value"})
    Application.delete_env(:web_app, :secrets_key)
    assert {:error, :unavailable} = Settings.fetch_secret("service.token")

    Application.put_env(:web_app, :secrets_key, :crypto.strong_rand_bytes(32))
    assert {:error, :unavailable} = Settings.fetch_secret("service.token")
    Application.put_env(:web_app, :secrets_key, original)
    assert {:ok, "original-value"} = Settings.fetch_secret("service.token")

    Application.put_env(:web_app, :secrets_key, :crypto.strong_rand_bytes(32))
    assert :ok = Settings.put_secret(%{key: "service.token", value: "replacement"})
    assert {:ok, "replacement"} = Settings.fetch_secret("service.token")
  end

  test "loads a base64 key and rejects malformed or incorrectly sized keys without exposing them" do
    key = :crypto.strong_rand_bytes(32)
    assert ^key = Settings.load_encryption_key(Base.encode64(key))

    for encoded <- [
          "",
          "not base64!",
          Base.encode64("short"),
          Base.encode64(:crypto.strong_rand_bytes(33))
        ] do
      assert_raise RuntimeError, "PI_BOT_SECRETS_KEY must be a base64-encoded 32-byte key", fn ->
        Settings.load_encryption_key(encoded)
      end
    end
  end
end
