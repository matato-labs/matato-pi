defmodule WebApp.Settings do
  use Boundary, top_level?: true, deps: [WebApp.Data], exports: [Configuration]

  alias WebApp.Data.Repo
  alias WebApp.Settings.Configuration

  def get, do: Repo.get!(Configuration, 1)

  def change(configuration, attributes \\ %{}),
    do: Configuration.changeset(configuration, attributes)

  def update(attributes), do: get() |> change(attributes) |> Repo.update()

  def resolve(overrides \\ %{}) do
    defaults = get()
    model = Map.get(overrides, :model)

    %{
      provider: if(model, do: Map.get(overrides, :provider), else: defaults.provider),
      model: model || defaults.model,
      thinking_level: Map.get(overrides, :thinking_level) || defaults.thinking_level
    }
  end
end
