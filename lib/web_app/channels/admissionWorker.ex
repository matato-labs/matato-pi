defmodule WebApp.Channels.AdmissionWorker do
  @moduledoc false
  use GenServer
  import Ecto.Query
  alias WebApp.Channels
  alias WebApp.Channels.{Binding, Connection, Event, Worker}
  alias WebApp.Data.Repo

  @limit 4

  def start_link(_options), do: GenServer.start_link(__MODULE__, :ok, name: __MODULE__)
  def admit(id), do: GenServer.cast(__MODULE__, {:admit, id})
  def flush, do: GenServer.call(__MODULE__, :flush, 60_000)
  def busy?, do: GenServer.call(__MODULE__, :busy)

  @impl true
  def init(:ok) do
    for pid <- Task.Supervisor.children(WebApp.Channels.AdmissionSupervisor),
        do: Task.Supervisor.terminate_child(WebApp.Channels.AdmissionSupervisor, pid)

    for event <- Repo.all(from(e in Event, where: e.state == "admitting")) do
      if Process.whereis(Worker),
        do: Worker.run(fn -> reconcile(event.id) end),
        else: reconcile(event.id)

      cleanup(event)
    end

    {:ok, %{jobs: %{}, waiters: []}}
  end

  @impl true
  def handle_cast({:admit, _id}, state) when map_size(state.jobs) >= @limit,
    do: {:noreply, state}

  def handle_cast({:admit, id}, state) do
    event = Repo.get!(Event, id)
    binding = Repo.get!(Binding, event.binding_id)

    cond do
      event.state != "pending" ->
        {:noreply, state}

      not current?(event) ->
        Channels.update(event, %{state: "cancelled", error: "stale admission"})
        {:noreply, state}

      Enum.any?(state.jobs, fn {_ref, job} ->
        job.binding_id == binding.id and (not control?(event) or job.control)
      end) ->
        {:noreply, state}

      true ->
        session_id =
          binding.session_id || Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)

        {:ok, event} =
          Channels.update(event, %{state: "admitting", admission_session_id: session_id})

        task =
          Task.Supervisor.async_nolink(WebApp.Channels.AdmissionSupervisor, fn ->
            prepare(event, binding)
          end)

        timer = Process.send_after(self(), {:timeout, task.ref}, 40_000)

        job = %{
          pid: task.pid,
          timer: timer,
          event_id: id,
          binding_id: binding.id,
          control: control?(event)
        }

        {:noreply, %{state | jobs: Map.put(state.jobs, task.ref, job)}}
    end
  end

  @impl true
  def handle_call(:flush, from, state),
    do: {:noreply, settle(%{state | waiters: [from | state.waiters]})}

  def handle_call(:busy, _from, state), do: {:reply, map_size(state.jobs) > 0, state}

  @impl true
  def handle_info({ref, _result}, state) when is_reference(ref),
    do: {:noreply, finish(state, ref)}

  def handle_info({:DOWN, ref, :process, _pid, _reason}, state),
    do: {:noreply, finish(state, ref)}

  def handle_info({:timeout, ref}, state) do
    if job = state.jobs[ref],
      do: Task.Supervisor.terminate_child(WebApp.Channels.AdmissionSupervisor, job.pid)

    {:noreply, finish(state, ref)}
  end

  defp prepare(event, binding) do
    connection = Repo.get!(Connection, event.connection_id)
    cancel_predecessors(event)

    case WebApp.Channels.Commands.run(connection, binding, event) do
      :continue ->
        prepare_turn(event, binding)

      {:command_completed, _id} ->
        Worker.run(fn -> Channels.update(Repo.get!(Event, event.id), %{state: "completed"}) end)

      {:error, reason} ->
        Worker.run(fn -> fail(event.id, reason) end)
    end

    cleanup(Repo.get!(Event, event.id))
  end

  defp prepare_turn(event, binding) do
    with {:ok, id} <- session(event, binding),
         :ok <- runtime().open(id) do
      Worker.run(fn -> enqueue(event.id, id) end)
    else
      {:error, reason} -> Worker.run(fn -> fail(event.id, reason) end)
    end
  end

  defp control?(event), do: WebApp.Channels.Commands.control?(event.payload["text"])

  defp cancel_predecessors(event) do
    if control?(event) and String.trim(event.payload["text"]) in ["/stop", "/new", "/reset"] do
      Worker.run(fn -> cancel_earlier(event) end)
    end
  end

  defp cancel_earlier(event) do
    if current?(event) do
      Repo.update_all(
        from(e in Event,
          where: e.binding_id == ^event.binding_id and e.id < ^event.id,
          where: e.state in ["pending", "preparing", "admitting"]
        ),
        set: [state: "cancelled", error: "Cancelled by conversation control."]
      )
    end
  end

  defp session(event, %Binding{session_id: nil} = binding) do
    connection = Repo.get!(Connection, event.connection_id)

    with {:ok, id} <-
           runtime().create_general(%{
             id: event.admission_session_id,
             await_ready: false,
             name: "#{connection.label}: #{binding.scope_key}",
             agent_id: connection.agent_id,
             source: "channel"
           }) do
      # Persist before readiness, including for alternate runtimes that choose their own ID.
      Worker.run(fn ->
        Channels.update(Repo.get!(Event, event.id), %{admission_session_id: id})
      end)

      {:ok, id}
    end
  end

  defp session(_event, binding), do: {:ok, binding.session_id}

  defp enqueue(event_id, session_id) do
    event = Repo.get!(Event, event_id)

    if event.state == "admitting" and current?(event) do
      binding = Repo.get!(Binding, event.binding_id)
      {:ok, _binding} = Channels.update(binding, %{session_id: session_id})

      case runtime().enqueue_turn(
             session_id,
             event.prepared_input || %{"message" => event.payload["text"]},
             %{key: source(event), kind: "channel"}
           ) do
        {:ok, turn} -> link(event, turn)
        {:error, reason} -> fail(event_id, reason)
      end
    else
      Channels.update(event, %{state: "cancelled", error: "route changed during startup"})
    end
  end

  defp fail(id, reason) do
    event = Repo.get!(Event, id)

    if event.state == "admitting",
      do: Channels.update(event, %{state: "failed", error: inspect(reason)})
  end

  defp finish(state, ref) do
    case Map.pop(state.jobs, ref) do
      {nil, _jobs} ->
        state

      {job, jobs} ->
        Process.cancel_timer(job.timer)
        Process.demonitor(ref, [:flush])
        # Serialize behind any enqueue already delivered to Worker before the task died.
        Worker.run(fn -> reconcile(job.event_id) end)
        cleanup(Repo.get!(Event, job.event_id))
        send(Worker, :admissions_ready)
        settle(%{state | jobs: jobs})
    end
  end

  defp reconcile(id) do
    event = Repo.get!(Event, id)

    if event.state == "admitting" do
      case runtime().turn_by_source(source(event)) do
        nil ->
          Channels.update(event, %{
            state: "uncertain",
            error: "Admission interrupted; not replayed."
          })

        turn ->
          link(event, turn)
      end
    end
  end

  defp link(event, turn),
    do: Channels.update(event, %{state: "running", turn_id: turn["id"], prepared_input: nil})

  defp cleanup(%Event{admission_session_id: nil}), do: :ok

  defp cleanup(event) do
    binding = Repo.get!(Binding, event.binding_id)

    if binding.session_id != event.admission_session_id,
      do: runtime().delete(event.admission_session_id)
  end

  defp current?(event) do
    connection = Repo.get!(Connection, event.connection_id)
    binding = Repo.get!(Binding, event.binding_id)

    connection.enabled and connection.state == "connected" and
      WebApp.Channels.Credentials.matches?(connection) and
      connection.epoch == event.connection_epoch and binding.state == "active" and
      binding.epoch == event.binding_epoch and
      event.payload["actor_key"] in connection.allowed_sender_ids and
      event.payload["channel_key"] in connection.allowed_destination_ids
  end

  defp source(event), do: "channel:#{event.id}"
  defp runtime, do: Application.get_env(:web_app, :channels_runtime, WebApp.Sessions)

  defp settle(%{jobs: jobs} = state) when map_size(jobs) == 0 do
    Enum.each(state.waiters, &GenServer.reply(&1, :ok))
    %{state | waiters: []}
  end

  defp settle(state), do: state
end
