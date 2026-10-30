defmodule WebApp.Automations do
  use Boundary,
    top_level?: true,
    deps: [
      WebApp.Data,
      WebApp.Sessions,
      WebApp.Agents
    ],
    exports: [Record]

  import Ecto.Query

  alias WebApp.Automations.Record
  alias WebApp.Data.Repo

  def child_specs,
    do: [
      WebApp.Automations.Scheduler,
      WebApp.Automations.Subscription
    ]

  def subscribe, do: Phoenix.PubSub.subscribe(WebApp.PubSub, "automations")
  def run(automation), do: Task.start(fn -> WebApp.Automations.Runner.run(automation) end)

  def list, do: Repo.all(from(record in Record, order_by: [asc: record.id]))

  def get(id), do: Repo.get(Record, id)

  def create(attributes) do
    session_id = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)
    changeset = Record.changeset(%Record{session_id: session_id}, attributes)

    Ecto.Multi.new()
    |> Ecto.Multi.run(:session, fn _repo, _changes ->
      WebApp.Sessions.create_automation_session(
        session_id,
        Ecto.Changeset.get_field(changeset, :agent_id),
        Ecto.Changeset.get_field(changeset, :job_name)
      )
    end)
    |> Ecto.Multi.insert(:automation, changeset)
    |> Repo.transaction()
    |> case do
      {:ok, %{automation: automation}} -> notify_result({:ok, automation})
      {:error, _step, error, _changes} -> {:error, error}
    end
  end

  def update(id, attributes) do
    case Repo.get(Record, id) do
      nil ->
        {:error, :not_found}

      record ->
        changeset = Record.changeset(record, attributes)

        changeset =
          if Ecto.Changeset.get_field(changeset, :agent_id) != record.agent_id,
            do: Ecto.Changeset.add_error(changeset, :agent_id, "cannot be changed"),
            else: changeset

        changeset |> Repo.update() |> notify_result()
    end
  end

  def delete(id) do
    case Repo.get(Record, id) do
      nil -> {:error, :not_found}
      record -> Repo.delete(record) |> notify_result()
    end
  end

  defp notify_result({:ok, automation}) do
    Phoenix.PubSub.broadcast(WebApp.PubSub, "automations", :changed)
    {:ok, automation}
  end

  defp notify_result(error), do: error
end
