defmodule WebApp.Automations.Notifications do
  use GenServer
  import Ecto.Query, only: [from: 2]

  alias WebApp.Automations
  alias WebApp.Automations.Notification
  alias WebApp.Data.Repo

  def start_link(options), do: GenServer.start_link(__MODULE__, options, name: __MODULE__)

  @impl true
  def init(_options) do
    recover_interrupted()
    send(self(), :scan)
    {:ok, nil}
  end

  @impl true
  def handle_info(:scan, state) do
    reconcile()
    Process.send_after(self(), :scan, 5_000)
    {:noreply, state}
  end

  def begin(automation) do
    with {:ok, binding} <- Automations.active_binding(automation.notification_binding_id) do
      Repo.insert(%Notification{
        source_key: "automation:" <> Ecto.UUID.generate(),
        binding_id: binding.id,
        binding_epoch: binding.epoch,
        profile: not is_nil(automation.agent_id)
      })
    end
  end

  def recover_interrupted do
    Repo.update_all(from(n in Notification, where: n.state == "executing"),
      set: [state: "uncertain", error: "Execution interrupted; never automatically replayed"]
    )
  end

  def complete(intent, {:ok, result}) do
    result = if is_binary(result), do: %{"text" => result}, else: result
    {:ok, saved} = update(intent, %{state: "completed", result: result, error: nil})
    deliver(saved)
  end

  def complete(intent, {:uncertain, reason}),
    do: update(intent, %{state: "uncertain", error: inspect(reason)})

  def complete(intent, {:error, reason}),
    do: update(intent, %{state: "failed", error: inspect(reason)})

  def reconcile do
    Repo.all(from(n in Notification, where: n.state in ["executing", "uncertain", "completed"]))
    |> Enum.each(&reconcile_intent/1)
  end

  defp reconcile_intent(%{state: "completed"} = intent), do: deliver(intent)

  defp reconcile_intent(%{profile: true} = intent) do
    runtime = Application.get_env(:web_app, :automation_runtime, WebApp.Sessions)

    case runtime.turn_by_source(intent.source_key) do
      %{"status" => "completed", "result" => result} when not is_nil(result) ->
        complete(intent, {:ok, result})

      %{"status" => status} = turn when status in ["failed", "cancelled", "uncertain"] ->
        update(intent, %{state: status, error: inspect(turn["error"])})

      _ ->
        :ok
    end
  end

  defp reconcile_intent(_intent), do: :ok

  defp deliver(intent) do
    with %{state: "active", epoch: epoch} when epoch == intent.binding_epoch <-
           Automations.notification_binding(intent.binding_id),
         {:ok, _binding} <- Automations.active_binding(intent.binding_id),
         {:ok, _delivery} <-
           WebApp.Channels.enqueue_delivery(
             %{
               key: intent.source_key,
               purpose: "automation",
               expected_binding_epoch: intent.binding_epoch
             },
             intent.binding_id,
             intent.result
           ) do
      update(intent, %{state: "enqueued", error: nil})
    else
      {:error, :stale_binding_epoch} ->
        stale(intent)

      {:error, reason} ->
        update(intent, %{error: inspect(reason)})

      _binding ->
        stale(intent)
    end
  end

  defp stale(intent),
    do: update(intent, %{state: "stale", error: "Original binding retired or epoch changed"})

  defp update(intent, attributes),
    do: intent |> Ecto.Changeset.change(attributes) |> Repo.update()
end
