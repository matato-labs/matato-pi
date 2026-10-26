defmodule WebApp.Channels.MediaWorker do
  @moduledoc false
  use GenServer
  import Ecto.Query
  alias WebApp.Channels.{Binding, Connection, Event, Media, MediaIngress, Worker}
  alias WebApp.Data.Repo

  def start_link(_options), do: GenServer.start_link(__MODULE__, :ok, name: __MODULE__)
  def prepare(id), do: GenServer.call(__MODULE__, {:prepare, id})
  def flush, do: GenServer.call(__MODULE__, :flush, 60_000)

  @impl true
  def init(:ok) do
    for pid <- Task.Supervisor.children(WebApp.Channels.MediaSupervisor),
        do: Task.Supervisor.terminate_child(WebApp.Channels.MediaSupervisor, pid)

    Repo.update_all(from(e in Event, where: e.state == "preparing"),
      set: [state: "media_failed", error: "Attachment processing was interrupted; not replayed."]
    )

    for event <- Repo.all(from(e in Event, where: e.media_artifacts != ^%{})),
        do: cleanup(event)

    {:ok, %{jobs: %{}, waiters: []}}
  end

  @impl true
  def handle_call({:prepare, _id}, _from, state) when map_size(state.jobs) >= 2,
    do: {:reply, {:error, :busy}, state}

  def handle_call({:prepare, id}, _from, state) do
    case Repo.get(Event, id) do
      %Event{state: "pending", prepared_input: nil} = event ->
        connection = Repo.get(Connection, event.connection_id)
        binding = Repo.get(Binding, event.binding_id)

        if allowed?(connection, binding, event) do
          {:reply, :ok, start_job(connection, event, state)}
        else
          {:reply, {:error, :forbidden_or_stale}, state}
        end

      _ ->
        {:reply, {:error, :already_reserved}, state}
    end
  end

  def handle_call({:register, id, artifact}, {pid, _tag}, state) do
    owned? = Enum.any?(state.jobs, fn {_ref, job} -> job.event_id == id and job.pid == pid end)

    result =
      case {owned?, Repo.get(Event, id)} do
        {true, %Event{state: "preparing"} = event} ->
          event
          |> Ecto.Changeset.change(
            media_artifacts: Map.put(event.media_artifacts, artifact, false)
          )
          |> Repo.update!()

          :ok

        _ ->
          {:error, :preparation_interrupted}
      end

    {:reply, result, state}
  end

  def handle_call(:flush, from, state),
    do: {:noreply, settle(%{state | waiters: [from | state.waiters]})}

  @impl true
  def handle_info({ref, result}, state) when is_reference(ref),
    do: {:noreply, finish(state, ref, result)}

  def handle_info({:DOWN, ref, :process, _pid, _reason}, state),
    do: {:noreply, finish(state, ref, {:error, :preparation_interrupted})}

  def handle_info({:timeout, ref}, state) do
    case state.jobs[ref] do
      nil -> :ok
      job -> Task.Supervisor.terminate_child(WebApp.Channels.MediaSupervisor, job.pid)
    end

    {:noreply, finish(state, ref, {:error, :preparation_timeout})}
  end

  defp start_job(connection, event, state) do
    reserve(event)

    owner = self()

    task =
      Task.Supervisor.async_nolink(
        WebApp.Channels.MediaSupervisor,
        fn ->
          MediaIngress.prepare_owned(connection, event.payload, fn id ->
            GenServer.call(owner, {:register, event.id, id})
          end)
        end
      )

    timer = Process.send_after(self(), {:timeout, task.ref}, 45_000)
    job = %{pid: task.pid, timer: timer, event_id: event.id}
    %{state | jobs: Map.put(state.jobs, task.ref, job)}
  end

  defp reserve(event) do
    event |> Ecto.Changeset.change(state: "preparing") |> Repo.update!()
  end

  defp finish(state, ref, result) do
    case Map.pop(state.jobs, ref) do
      {nil, _jobs} ->
        state

      {job, jobs} ->
        Process.cancel_timer(job.timer)
        Process.demonitor(ref, [:flush])
        record(job.event_id, result)
        if pid = Process.whereis(Worker), do: send(pid, :scan)
        settle(%{state | jobs: jobs})
    end
  end

  defp record(id, result) do
    case Repo.get(Event, id) do
      %Event{state: "preparing"} = event ->
        connection = Repo.get(Connection, event.connection_id)
        binding = Repo.get(Binding, event.binding_id)

        attrs =
          if allowed?(connection, binding, event),
            do: outcome(result),
            else: %{state: "cancelled"}

        retained =
          case {attrs, result} do
            {%{prepared_input: _input}, {:ok, _input_result, retained}} -> retained
            _ -> []
          end

        artifacts =
          Map.new(event.media_artifacts, fn {id, marker} -> {id, marker or id in retained} end)

        event
        |> Ecto.Changeset.change(Map.put(attrs, :media_artifacts, artifacts))
        |> Repo.update!()
        |> cleanup()

      %Event{} = event ->
        cleanup(event)

      nil ->
        :ok
    end
  end

  # Keep failed deletions registered so restart recovery can retry them.
  defp cleanup(event) do
    artifacts =
      Map.reject(event.media_artifacts, fn
        {_id, true} -> false
        {id, false} -> Media.delete(id) in [:ok, {:error, :enoent}]
      end)

    event |> Ecto.Changeset.change(media_artifacts: artifacts) |> Repo.update!()
  end

  defp outcome({:ok, input, _retained}), do: %{state: "pending", prepared_input: input}

  defp outcome(_error),
    do: %{
      state: "media_failed",
      error: "Attachment processing failed; no agent turn was started."
    }

  defp allowed?(
         %Connection{enabled: true, state: "connected"} = connection,
         %Binding{state: "active"} = binding,
         event
       ) do
    connection.epoch == event.connection_epoch and binding.epoch == event.binding_epoch and
      event.payload["actor_key"] in connection.allowed_sender_ids and
      event.payload["channel_key"] in connection.allowed_destination_ids
  end

  defp allowed?(_connection, _binding, _event), do: false

  defp settle(%{jobs: jobs} = state) when map_size(jobs) == 0 do
    Enum.each(state.waiters, &GenServer.reply(&1, :ok))
    %{state | waiters: []}
  end

  defp settle(state), do: state
end
