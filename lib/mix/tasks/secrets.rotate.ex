defmodule Mix.Tasks.Secrets.Rotate do
  use Mix.Task
  use Boundary, top_level?: true, deps: [WebApp.Settings]

  @shortdoc "Reencrypt all stored secrets using the active deployment key"

  def run([]) do
    Mix.Task.run("app.start")

    case WebApp.Settings.rotate_secrets() do
      {:ok, :rotated} ->
        Mix.shell().info("Secrets rotated. Back up the database and keyring together.")

      {:error, :unavailable} ->
        Mix.raise(
          "Rotation failed; no secrets changed. Check the keyring and database integrity."
        )
    end
  end

  def run(_arguments), do: Mix.raise("Usage: mix secrets.rotate")
end
