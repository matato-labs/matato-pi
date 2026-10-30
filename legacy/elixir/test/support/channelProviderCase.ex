defmodule WebApp.Channels.ProviderCase do
  @moduledoc false
  use ExUnit.CaseTemplate

  using do
    quote do
      use ExUnit.Case, async: false

      setup_all do
        {:ok, _} = Application.ensure_all_started(:ecto_sqlite3)
        {:ok, _} = Application.ensure_all_started(:req)

        if is_nil(Process.whereis(WebApp.Data.Repo)) do
          database =
            Path.join(
              System.tmp_dir!(),
              "channelProvider#{System.unique_integer([:positive])}.db"
            )

          start_supervised!({WebApp.Data.Repo, database: database})

          WebApp.Data.Repo.query!(
            "CREATE TABLE secrets (key TEXT PRIMARY KEY, ciphertext BLOB, inserted_at TEXT, updated_at TEXT)"
          )

          on_exit(fn ->
            for suffix <- ["", "-shm", "-wal"], do: File.rm(database <> suffix)
          end)
        end

        :ok
      end

      setup do
        ref = "test.provider#{System.unique_integer([:positive])}"
        :ok = WebApp.Settings.put_secret(%{key: ref, value: "fake-provider-token"})
        on_exit(fn -> WebApp.Settings.delete_secret(ref) end)

        %{
          connection: %{
            id: 42,
            enabled: true,
            epoch: 7,
            secret_ref: ref,
            credential_test_seam: true
          }
        }
      end
    end
  end
end
