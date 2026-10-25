defmodule Mix.Tasks.Accounts.Provision do
  use Mix.Task
  use Boundary, top_level?: true, deps: [WebApp.Accounts]

  @shortdoc "Privately provision the single administrator"
  @moduledoc """
  Run `mix accounts.provision --email admin@example.com` for a hidden password prompt,
  or add `--password-file /private/path` (a regular file accessible only to its owner).
  Passwords must contain 12–1024 bytes. An existing administrator is never replaced.
  """

  def run(arguments) do
    {options, rest, invalid} =
      OptionParser.parse(arguments, strict: [email: :string, password_file: :string])

    if rest != [] or invalid != [] or !options[:email] do
      Mix.raise("Usage: mix accounts.provision --email EMAIL [--password-file PRIVATE_FILE]")
    end

    password = read_password(options[:password_file])
    Mix.Task.run("app.start")

    case WebApp.Accounts.provision_administrator(options[:email], password) do
      {:ok, _administrator} ->
        Mix.shell().info("Administrator provisioned.")

      {:error, _changeset} ->
        Mix.raise(
          "Could not provision administrator: account exists or email/password is invalid."
        )
    end
  end

  defp read_password(nil) do
    case :io.get_password(~c"Administrator password: ") do
      password when is_list(password) -> List.to_string(password)
      _error -> Mix.raise("Unable to read password. Use --password-file with a private file.")
    end
  end

  defp read_password(path) do
    stat = File.stat!(path)

    if stat.type != :regular or Bitwise.band(stat.mode, 0o077) != 0 or stat.size > 1026 do
      Mix.raise("Password file must be regular, owner-only (chmod 600), and at most 1026 bytes.")
    end

    path |> File.read!() |> String.trim_trailing("\n") |> String.trim_trailing("\r")
  end
end
