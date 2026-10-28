defmodule WebApp.Automations do
  use Boundary,
    top_level?: true,
    deps: [
      WebApp.Data,
      WebApp.Execution,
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

  def create(attributes), do: persist(%Record{}, attributes, &Repo.insert/1)

  def update(id, attributes) do
    case Repo.get(Record, id) do
      nil -> {:error, :not_found}
      record -> persist(record, attributes, &Repo.update/1)
    end
  end

  def delete(id) do
    case Repo.get(Record, id) do
      nil -> {:error, :not_found}
      record -> Repo.delete(record) |> notify_result()
    end
  end

  defp persist(record, attributes, operation) do
    record |> Record.changeset(attributes) |> operation.() |> notify_result()
  end

  defp notify_result({:ok, automation}) do
    Phoenix.PubSub.broadcast(WebApp.PubSub, "automations", :changed)
    {:ok, automation}
  end

  defp notify_result(error), do: error
end
