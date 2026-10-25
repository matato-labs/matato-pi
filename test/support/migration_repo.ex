defmodule WebApp.MigrationRepo do
  @moduledoc false
  use Ecto.Repo, otp_app: :web_app, adapter: Ecto.Adapters.SQLite3
end
