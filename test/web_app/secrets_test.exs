defmodule WebApp.SecretsTest do
  use ExUnit.Case, async: false

  alias WebApp.Data.Repo
  alias WebApp.Settings

  setup do
    keyring = Application.fetch_env!(:web_app, :secret_keyring)
    Repo.query!("DELETE FROM secrets")

    on_exit(fn ->
      Application.put_env(:web_app, :secret_keyring, keyring)
      Repo.query!("DELETE FROM secrets")
    end)

    :ok
  end

  test "secrets are encrypted, write-only in listings, replaceable and deletable" do
    assert :ok = Settings.put_secret(%{"key" => "service.apiKey", "value" => "private-value"})
    assert {:ok, "private-value"} = Settings.fetch_secret("service.apiKey")

    assert [[ciphertext, "test"]] =
             Repo.query!("SELECT ciphertext, key_version FROM secrets").rows

    refute String.contains?(ciphertext, "private-value")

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

  test "unconfigured encryption and invalid keys never persist plaintext" do
    for key <- ["", "../token", "service bad", String.duplicate("x", 161)] do
      assert {:error, :invalid_secret} = Settings.put_secret(%{key: key, value: "secret"})
    end

    Application.delete_env(:web_app, :secret_keyring)
    refute Settings.secrets_configured?()

    assert {:error, :not_configured} =
             Settings.put_secret(%{key: "service.token", value: "secret"})

    assert [] = Settings.list_secrets()
  end

  test "ciphertext is bound to the name and version and fails closed on tampering" do
    :ok = Settings.put_secret(%{key: "service.first", value: "first-value"})
    Repo.query!("UPDATE secrets SET key = 'service.other'")
    assert {:error, :unavailable} = Settings.fetch_secret("service.other")

    Repo.query!("UPDATE secrets SET key = 'service.first', ciphertext = 'tampered'")
    assert {:error, :unavailable} = Settings.fetch_secret("service.first")
  end

  test "rotation reads old keys and atomically reencrypts under the active key" do
    original = Application.fetch_env!(:web_app, :secret_keyring)
    :ok = Settings.put_secret(%{key: "service.first", value: "first-value"})
    :ok = Settings.put_secret(%{key: "service.second", value: "second-value"})
    keys = Map.put(original.keys, "next", :crypto.strong_rand_bytes(32))
    Application.put_env(:web_app, :secret_keyring, %{active: "next", keys: keys})

    Repo.query!("UPDATE secrets SET ciphertext = 'corrupt' WHERE key = 'service.second'")
    assert {:error, :unavailable} = Settings.rotate_secrets()
    assert [["test"], ["test"]] = Repo.query!("SELECT key_version FROM secrets ORDER BY key").rows

    :ok = Settings.put_secret(%{key: "service.second", value: "second-value"})
    assert {:ok, :rotated} = Settings.rotate_secrets()

    Application.put_env(:web_app, :secret_keyring, %{
      active: "next",
      keys: Map.take(keys, ["next"])
    })

    assert {:ok, "first-value"} = Settings.fetch_secret("service.first")
    assert {:ok, "second-value"} = Settings.fetch_secret("service.second")
    assert [["next"], ["next"]] = Repo.query!("SELECT key_version FROM secrets ORDER BY key").rows
  end

  test "loads a versioned deployment keyring and rejects invalid key lengths" do
    path = Path.join(System.tmp_dir!(), "keyring#{System.unique_integer([:positive])}.json")
    on_exit(fn -> File.rm(path) end)
    key = :crypto.strong_rand_bytes(32)
    File.write!(path, Jason.encode!(%{active: "one", keys: %{one: Base.encode64(key)}}))
    File.chmod!(path, 0o600)
    assert %{active: "one", keys: %{"one" => ^key}} = Settings.load_keyring(path)

    File.write!(path, Jason.encode!(%{active: "one", keys: %{one: Base.encode64("short")}}))
    assert_raise RuntimeError, ~r/32-byte/, fn -> Settings.load_keyring(path) end

    File.write!(path, "{not-json-with-sensitive-material")

    assert_raise RuntimeError,
                 "Invalid secret keyring: expected active version and keys object",
                 fn -> Settings.load_keyring(path) end

    File.chmod!(path, 0o644)
    assert_raise RuntimeError, ~r/owner-only/, fn -> Settings.load_keyring(path) end
  end
end
