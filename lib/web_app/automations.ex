defmodule WebApp.Automations do
  use Boundary,
    top_level?: true,
    deps: [
      WebApp.Data,
      WebApp.Execution,
      WebApp.Sessions,
      WebApp.Agents,
      WebApp.Channels,
      WebApp.Accounts
    ],
    exports: [Record]

  import Ecto.Query

  alias WebApp.Automations.Record
  alias WebApp.Data.Repo

  def child_specs,
    do: [
      WebApp.Automations.Scheduler,
      WebApp.Automations.Subscription,
      WebApp.Automations.Notifications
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

  def list(scope), do: Enum.filter(list(), &accessible?(&1, scope))

  def get(id, scope) do
    case get(id) do
      %Record{} = record -> if accessible?(record, scope), do: record
      nil -> nil
    end
  end

  def create(attributes, scope), do: scoped_persist(%Record{}, attributes, scope, &Repo.insert/1)

  def update(id, attributes, scope) do
    case get(id, scope) do
      nil -> {:error, :not_found}
      record -> scoped_persist(record, attributes, scope, &Repo.update/1)
    end
  end

  def delete(id, scope) do
    case get(id, scope) do
      nil -> {:error, :not_found}
      record -> Repo.delete(record) |> notify_result()
    end
  end

  defp scoped_persist(record, attributes, scope, operation) do
    changeset = Record.changeset(record, attributes)
    candidate = Ecto.Changeset.apply_changes(changeset)

    if accessible?(candidate, scope) do
      persist(record, attributes, operation)
    else
      {:error, Ecto.Changeset.add_error(changeset, :notification_binding_id, "is not permitted")}
    end
  end

  defp accessible?(%Record{notification_binding_id: nil}, _scope), do: true

  defp accessible?(_record, %WebApp.Accounts.Scope{administrator: administrator}),
    do: not is_nil(administrator)

  defp accessible?(record, %{session_id: session_id, execution_identity: identity}) do
    with %{session_id: ^session_id, state: "active"} <-
           notification_binding(record.notification_binding_id),
         {:ok, %{agent_id: ^identity}} <- WebApp.Sessions.peer_context(session_id) do
      is_nil(record.agent_id) or record.agent_id == identity
    else
      _ -> false
    end
  end

  defp accessible?(_record, _scope), do: false

  def notification_binding(id), do: Enum.find(WebApp.Channels.list_bindings(), &(&1.id == id))

  def active_binding(id) do
    with %{state: "active"} = binding <- notification_binding(id),
         %{enabled: true, state: "connected"} <- WebApp.Channels.status(binding.connection_id) do
      {:ok, binding}
    else
      _ -> {:error, :inactive_binding}
    end
  end

  defp persist(record, attributes, operation) do
    changeset = Record.changeset(record, attributes)
    id = Ecto.Changeset.get_field(changeset, :notification_binding_id)

    changeset =
      if is_nil(id) or match?({:ok, _}, active_binding(id)) do
        changeset
      else
        Ecto.Changeset.add_error(
          changeset,
          :notification_binding_id,
          "must be an active connected binding"
        )
      end

    changeset |> operation.() |> notify_result()
  end

  defp notify_result({:ok, automation}) do
    Phoenix.PubSub.broadcast(WebApp.PubSub, "automations", :changed)
    {:ok, automation}
  end

  defp notify_result(error), do: error
end
