defmodule WebApp.Agents do
  use Boundary, top_level?: true, deps: [WebApp.Data], exports: [Profile]

  import Ecto.Query
  alias WebApp.Agents.Profile
  alias WebApp.Data.Repo

  def list(options \\ []) do
    query = from(p in Profile, order_by: [asc: p.name, asc: p.id])

    query =
      if Keyword.get(options, :include_archived, false),
        do: query,
        else: where(query, [p], is_nil(p.archived_at))

    Repo.all(query)
  end

  def get(nil), do: nil
  def get(id), do: Repo.get(Profile, id)
  def change(profile, attrs \\ %{}), do: Profile.changeset(profile, attrs)
  def create(attrs), do: %Profile{} |> change(attrs) |> Repo.insert() |> broadcast()
  def update(profile, attrs), do: profile |> change(attrs) |> Repo.update() |> broadcast()

  def archive(profile) do
    profile
    |> Ecto.Changeset.change(archived_at: DateTime.utc_now())
    |> Ecto.Changeset.force_change(:enabled, false)
    |> Repo.update()
    |> broadcast()
  end

  def subscribe, do: Phoenix.PubSub.subscribe(WebApp.PubSub, "agents")

  defp broadcast({:ok, _profile} = result) do
    Phoenix.PubSub.broadcast(WebApp.PubSub, "agents", :agents_changed)
    result
  end

  defp broadcast(result), do: result
end
