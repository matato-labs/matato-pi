defmodule WebApp.Repo.Migrations.RemoveApiTokenScopes do
  use Ecto.Migration

  def change do
    alter table(:account_tokens) do
      remove(:scopes, {:array, :string}, null: false, default: [])
    end
  end
end
