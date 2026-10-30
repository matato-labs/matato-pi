defmodule WebApp.Channels.Worker do
  use GenServer
  import Ecto.Query
  alias WebApp.Channels
  alias WebApp.Channels.{Attempt, Binding, Connection, Delivery, Event}
  alias WebApp.Data.Repo

  def start_link(_opts), do: GenServer.start_link(__MODULE__, :ok, name: __MODULE__)
  def run(fun), do: GenServer.call(__MODULE__, {:run, fun}, 60_000)
  def connect(id), do: Channels.connect(id)
  def connect(id, verified), do: GenServer.call(__MODULE__, {:connect, id, verified}, 60_000)
  def disconnect(id), do: GenServer.call(__MODULE__, {:disconnect, id}, 60_000)

  def scan do
    scan_async()
    flush_admissions()
    flush()
  end

  def flush_admissions do
    WebApp.Channels.AdmissionWorker.flush()
    GenServer.call(__MODULE__, :admit_pending, 60_000)

    if WebApp.Channels.AdmissionWorker.busy?(), do: flush_admissions(), else: :ok
  end

  def scan_async, do: GenServer.call(__MODULE__, :scan, 60_000)
  def flush, do: GenServer.call(__MODULE__, :flush, 60_000)

  @impl true
  def init(:ok) do
    for pid <- Task.Supervisor.children(WebApp.Channels.SendSupervisor),
        do: Task.Supervisor.terminate_child(WebApp.Channels.SendSupervisor, pid)

    recover()

    for {_id, pid, _type, _modules} <-
          DynamicSupervisor.which_children(WebApp.Channels.Supervisor),
        do: DynamicSupervisor.terminate_child(WebApp.Channels.Supervisor, pid)

    send(self(), :resume)
    schedule()
    {:ok, %{adapters: %{}, tasks: %{}, waiters: []}}
  end

  @doc false
  def recover do
    Repo.update_all(from(e in Event, where: e.interaction_ack_state == "sending"),
      set: [interaction_ack_state: "uncertain"]
    )

    interrupted =
      from(d in Delivery,
        where:
          fragment(
            "EXISTS (SELECT 1 FROM json_each(?) AS part WHERE json_extract(part.value, '$.state') IN ('sending', 'uncertain'))",
            d.parts
          )
      )

    for delivery <- Repo.all(interrupted) do
      parts = Enum.map(delivery.parts, &recover_part/1)

      {:ok, _} =
        Channels.update(delivery, WebApp.Channels.Discord.Conversations.recover(delivery, parts))
    end

    :ok
  end

  defp recover_part(part) do
    now = DateTime.utc_now()
    history = Enum.map(part.history, &recover_attempt(&1, now))

    if part.state == "sending" or history != part.history do
      state = if part.state == "sending", do: "uncertain", else: part.state
      %{part | state: state, history: history, updated_at: now}
    else
      part
    end
  end

  defp recover_attempt(%{state: "sending"} = attempt, now),
    do: %{attempt | state: "uncertain", updated_at: now}

  defp recover_attempt(attempt, _now), do: attempt

  @impl true
  def handle_call({:run, fun}, _from, state), do: {:reply, fun.(), state}

  def handle_call({:connect, id, verified}, _from, state) do
    if Channels.status(id) && Channels.status(id).state == "connected" do
      {:reply, {:error, :already_connected}, state}
    else
      state = stop_adapter(state, id)
      {reply, state} = connect_adapter(Channels.activate(id, verified), id, state)
      {:reply, reply, state}
    end
  end

  def handle_call({:disconnect, id}, _from, state) do
    state = stop_adapter(state, id)
    reply = Channels.deactivate(id)
    state = cancel_sends(state, id)
    {:reply, reply, settle_waiters(state)}
  end

  def handle_call(:scan, _from, state), do: {:reply, :ok, process_work(state)}

  def handle_call(:admit_pending, _from, state) do
    admit_pending()
    {:reply, :ok, state}
  end

  def handle_call(:flush, from, state) do
    {:noreply, settle_waiters(%{state | waiters: [from | state.waiters]})}
  end

  @impl true
  def handle_info(:resume, state) do
    state =
      Repo.all(from(c in Connection, where: c.enabled and c.state == "connected"))
      |> Enum.reduce(state, fn c, acc ->
        {_reply, acc} = connect_adapter(Channels.resume_connection(c), c.id, acc)
        acc
      end)

    {:noreply, state}
  end

  def handle_info({:credential_changed, id}, state),
    do: {:noreply, revoke_changed_credentials(state, id)}

  def handle_info(:admissions_ready, state) do
    admit_pending()
    {:noreply, state}
  end

  def handle_info(:scan, state) do
    state = process_work(state)
    schedule()
    {:noreply, state}
  end

  def handle_info({ref, result}, state) when is_reference(ref) do
    {:noreply, finish_send(state, ref, result)}
  end

  def handle_info({:DOWN, ref, :process, _pid, reason}, state) do
    {:noreply, finish_send(state, ref, {:error, {:uncertain, {:sender_down, reason}}})}
  end

  def handle_info({:send_timeout, ref}, state) do
    case state.tasks[ref] do
      nil -> :ok
      %{pid: pid} -> Task.Supervisor.terminate_child(WebApp.Channels.SendSupervisor, pid)
    end

    {:noreply, finish_send(state, ref, {:error, {:uncertain, :send_timeout}})}
  end

  defp connect_adapter({:ok, pid}, id, state) when is_pid(pid),
    do: {:ok, %{state | adapters: Map.put(state.adapters, id, pid)}}

  defp connect_adapter(error, _id, state), do: {error, state}

  defp stop_adapter(state, id) do
    {_pid, adapters} = Map.pop(state.adapters, id)

    for {pid, _value} <- Registry.lookup(WebApp.Channels.AdapterRegistry, id),
        do: DynamicSupervisor.terminate_child(WebApp.Channels.Supervisor, pid)

    %{state | adapters: adapters}
  end

  defp cancel_sends(state, id) do
    Enum.reduce(state.tasks, state, fn {ref, task}, acc ->
      if task.delivery.connection_id == id do
        Task.Supervisor.terminate_child(WebApp.Channels.SendSupervisor, task.pid)
        finish_send(acc, ref, {:error, {:uncertain, :disconnected_during_send}})
      else
        acc
      end
    end)
  end

  defp finish_send(state, ref, result) do
    case Map.pop(state.tasks, ref) do
      {nil, _tasks} ->
        state

      {task, tasks} ->
        Process.demonitor(ref, [:flush])
        Process.cancel_timer(task.timer)
        delivery = Repo.get!(Delivery, task.delivery.id)
        record_result(result, delivery, Enum.at(delivery.parts, task.part.position))
        settle_waiters(%{state | tasks: tasks})
    end
  end

  defp settle_waiters(%{tasks: tasks} = state) when map_size(tasks) == 0 do
    Enum.each(state.waiters, &GenServer.reply(&1, :ok))
    %{state | waiters: []}
  end

  defp settle_waiters(state), do: state

  defp schedule, do: Process.send_after(self(), :scan, 1_000)
  defp runtime, do: Application.get_env(:web_app, :channels_runtime, WebApp.Sessions)

  defp revoke_changed_credentials(state, id) do
    case Repo.get(Connection, id) do
      %Connection{state: "connected"} = current ->
        if WebApp.Channels.Credentials.matches?(current) do
          state
        else
          state = stop_adapter(state, id)
          Channels.deactivate(id)
          state |> cancel_sends(id) |> settle_waiters()
        end

      _ ->
        state
    end
  end

  defp process_work(state) do
    state =
      Repo.all(from(c in Connection, where: c.state == "connected", select: c.id))
      |> Enum.reduce(state, fn id, acc -> revoke_changed_credentials(acc, id) end)

    Repo.all(
      from(e in Event,
        where:
          e.state in ["pending", "running", "media_failed"] or
            (e.state == "uncertain" and not is_nil(e.turn_id)),
        order_by: e.id
      )
    )
    |> Enum.each(&process_event/1)

    Repo.all(from(d in Delivery, where: d.state == "pending", order_by: d.id))
    |> Enum.reduce(state, &process_delivery/2)
  end

  defp admit_pending do
    Repo.all(from(e in Event, where: e.state == "pending", order_by: e.id))
    |> Enum.each(&process_event/1)
  end

  defp process_event(e) do
    c = Repo.get!(Connection, e.connection_id)

    cond do
      not authorized?(c, e) ->
        Channels.update(e, %{state: "cancelled", error: "stale or revoked route"})

      WebApp.Channels.Discord.Conversations.ready?(e) ->
        route_event(e, c)

      true ->
        :ok
    end
  end

  defp route_event(%{state: "media_failed"} = event, _connection), do: media_failure(event)

  defp route_event(%{state: state} = event, _connection) when state in ["running", "uncertain"],
    do: finish_turn(event)

  defp route_event(e, c) do
    cond do
      e.payload["kind"] in ["message", "interaction"] and
          e.payload["text"] in ["/help", "/status"] ->
        information(e)

      e.payload["kind"] != "message" ->
        Channels.update(e, %{state: "rejected", error: "unsupported event kind"})

      not WebApp.Channels.Commands.control?(e.payload["text"]) and earlier_admission?(e) ->
        :ok

      media_pending?(e) ->
        WebApp.Channels.MediaWorker.prepare(e.id)

      empty_input?(e) ->
        Channels.update(e, %{state: "rejected", error: "unsupported non-text message"})

      true ->
        submit(e, c)
    end
  end

  defp empty_input?(event), do: event.payload["text"] == "" and is_nil(event.prepared_input)

  defp media_pending?(event),
    do:
      is_nil(event.prepared_input) and
        (get_in(event.payload, ["metadata", "attachments"]) || []) != []

  defp media_failure(event) do
    Channels.persist_delivery(
      %{key: "media-error:#{event.id}", purpose: "information"},
      event.binding_id,
      "I could not process the attachment. Ask the operator to check media limits and storage."
    )

    Channels.update(event, %{state: "failed"})
  end

  defp authorized?(c, e) do
    c.enabled and c.state == "connected" and WebApp.Channels.Credentials.matches?(c) and
      c.epoch == e.connection_epoch
  end

  defp submit(e, _c), do: WebApp.Channels.AdmissionWorker.admit(e.id)

  defp earlier_admission?(event) do
    Repo.exists?(
      from(e in Event,
        where: e.binding_id == ^event.binding_id and e.id < ^event.id,
        where:
          e.state in ["pending", "preparing", "admitting"] or
            (e.state == "uncertain" and is_nil(e.turn_id))
      )
    )
  end

  defp information(e) do
    b = Repo.get!(Binding, e.binding_id)

    if b.state != "active" or b.epoch != e.binding_epoch do
      Channels.update(e, %{state: "cancelled"})
    else
      text =
        if e.payload["text"] == "/help",
          do:
            "Send text or an attachment to talk to the agent. Images go to Pi; other supported files are provided as local paths. /status shows this private route.",
          else: "Route #{b.id}: #{b.state}; generation #{b.epoch}."

      case Channels.persist_delivery(%{key: "info:#{e.id}", purpose: "information"}, b.id, text) do
        {:ok, _d} -> Channels.update(e, %{state: "completed"})
        {:error, reason} -> Channels.update(e, %{state: "failed", error: inspect(reason)})
      end
    end
  end

  defp finish_turn(e) do
    b = Repo.get!(Binding, e.binding_id)

    if b.state != "active" or b.epoch != e.binding_epoch,
      do: Channels.update(e, %{state: "cancelled"}),
      else: finish_current_turn(e, runtime().turn_status(e.turn_id))
  end

  defp finish_current_turn(e, turn) do
    if turn && turn["started_at"] do
      Channels.persist_reaction(e, "start")

      case turn["status"] do
        "completed" -> Channels.persist_reaction(e, "success")
        status when status in ["failed", "cancelled"] -> Channels.persist_reaction(e, "failure")
        _ -> :ok
      end
    end

    complete(e, turn)
  end

  defp complete(e, %{"status" => "completed", "result" => result}) do
    case Channels.persist_delivery(
           %{key: "turn:#{e.turn_id}", purpose: "reply"},
           e.binding_id,
           result
         ) do
      {:ok, _d} -> Channels.update(e, %{state: "completed"})
      {:error, reason} -> Channels.update(e, %{state: "failed", error: inspect(reason)})
    end
  end

  defp complete(e, %{"status" => status} = turn)
       when status in ["failed", "cancelled", "uncertain"],
       do: Channels.update(e, %{state: status, error: inspect(turn["error"])})

  defp complete(_e, _turn), do: :ok

  defp process_delivery(d, state) do
    c = Repo.get!(Connection, d.connection_id)
    b = delivery_binding(d)

    cond do
      not current_route?(c, b, d) ->
        Channels.update(d, %{state: "cancelled", error: "stale or revoked route"})
        state

      c.state != "connected" or cooling_down?(c) or earlier_delivery?(d) or
        map_size(state.tasks) >= 8 or
          (d.purpose == "lifecycle" and
             Enum.count(state.tasks, fn {_ref, task} -> task.delivery.purpose == "lifecycle" end) >=
               2) ->
        state

      true ->
        send_next(d, c, state)
    end
  end

  defp delivery_binding(%{binding_id: nil}), do: nil
  defp delivery_binding(%{binding_id: id}), do: Repo.get(Binding, id)

  defp current_route?(c, nil, %{binding_id: nil, purpose: "explicit"} = d) do
    route = %{
      channel_key: d.destination["channel_key"],
      guild_key: d.destination["guild_key"],
      thread_key: d.destination["thread_key"]
    }

    c.epoch == d.connection_epoch and Channels.explicit_route?(c, route)
  end

  defp current_route?(_c, nil, _d), do: false

  defp current_route?(c, b, d) do
    c.enabled and WebApp.Channels.Credentials.matches?(c) and
      c.epoch == d.connection_epoch and b.epoch == d.binding_epoch and
      b.state == "active"
  end

  defp cooling_down?(c),
    do:
      not is_nil(c.next_attempt_at) and
        DateTime.compare(c.next_attempt_at, DateTime.utc_now()) == :gt

  defp earlier_delivery?(d) do
    physical_key = d.destination["physical_key"] || ""

    from(other in Delivery,
      where:
        other.connection_id == ^d.connection_id and other.id < ^d.id and
          other.state in ["pending", "uncertain"],
      where:
        other.destination == ^d.destination or
          fragment("json_extract(?, '$.physical_key')", other.destination) == ^physical_key
    )
    |> ordering_lane(d.purpose)
    |> Repo.exists?()
  end

  # Reaction ambiguity must not block replies or a later terminal reaction.
  defp ordering_lane(query, "lifecycle"),
    do: from(other in query, where: other.purpose == "lifecycle" and other.state == "pending")

  defp ordering_lane(query, _purpose),
    do: from(other in query, where: other.purpose != "lifecycle")

  defp send_next(d, c, state) do
    case Enum.at(d.parts, d.current_part) do
      nil ->
        Channels.update(d, %{state: "sent"})
        state

      %{state: outcome} when outcome in ["uncertain", "rejected"] ->
        Channels.update(d, %{
          state: outcome,
          error: "recorded provider outcome; no automatic retry"
        })

        state

      %{state: "sending"} ->
        state

      p ->
        send_part(d, c, p, state)
    end
  end

  defp send_part(d, c, p, state) do
    now = DateTime.utc_now()

    p = %{
      p
      | state: "sending",
        attempts: p.attempts + 1,
        updated_at: now,
        history: p.history ++ [%Attempt{state: "sending", inserted_at: now, updated_at: now}]
    }

    {:ok, d} = save_part(d, p)

    destination = %{
      channel_key: d.destination["channel_key"],
      thread_key: d.destination["thread_key"],
      guild_key: d.destination["guild_key"]
    }

    payload =
      for key <- [:text, :external_message_key, :emoji, :artifact, :name, :member_id, :role_id],
          Map.has_key?(p.payload, Atom.to_string(key)),
          into: %{},
          do: {key, p.payload[Atom.to_string(key)]}

    payload = if d.operation == "send", do: Map.put_new(payload, :text, p.text), else: payload

    task =
      Task.Supervisor.async_nolink(WebApp.Channels.SendSupervisor, fn ->
        if d.purpose == "conversation",
          do: WebApp.Channels.Discord.Threads.ensure_conversation_thread(c, destination, payload),
          else: provider_send(c, destination, d.operation, payload)
      end)

    timer = Process.send_after(self(), {:send_timeout, task.ref}, 16_000)
    entry = %{pid: task.pid, timer: timer, delivery: d, part: p}
    %{state | tasks: Map.put(state.tasks, task.ref, entry)}
  end

  defp provider_send(%{provider: "telegram"} = connection, destination, operation, payload),
    do: WebApp.Channels.Telegram.Client.send(connection, destination, operation, payload)

  defp provider_send(connection, destination, operation, payload)
       when operation in ["send", "upload", "reaction_add", "reaction_remove"],
       do: WebApp.Channels.Discord.Client.send(connection, destination, operation, payload)

  defp provider_send(connection, destination, "pin_message", payload),
    do: WebApp.Channels.Native.send(connection, destination, "pin", payload)

  defp provider_send(connection, destination, "unpin_message", payload),
    do: WebApp.Channels.Native.send(connection, destination, "unpin", payload)

  defp provider_send(connection, destination, operation, payload),
    do: WebApp.Channels.Native.send(connection, destination, operation, payload)

  defp record_result({:ok, receipt}, d, p) do
    p = finish_attempt(p, "sent")

    {:ok, _} =
      save_part(d, %{p | state: "sent", message_key: receipt.message_key}, %{
        current_part: p.position + 1
      })
  end

  defp record_result({:error, {:rate_limited, _ms}}, %{purpose: "lifecycle"} = d, p),
    do: record_result({:error, {:rejected, :reaction_rate_limited}}, d, p)

  defp record_result({:error, {:rate_limited, ms}}, d, p) do
    Repo.transaction(fn ->
      p = finish_attempt(p, "rate_limited")
      {:ok, _} = save_part(d, %{p | state: "pending"})
      # A provider's retry-after applies to the whole connection, not just this message.
      until = DateTime.add(DateTime.utc_now(), max(ms, 1), :millisecond)

      {:ok, _} =
        Channels.update(Repo.get!(Connection, d.connection_id), %{next_attempt_at: until})
    end)
  end

  defp record_result({:error, {kind, reason}}, d, p) when kind in [:rejected, :uncertain] do
    state = to_string(kind)
    p = finish_attempt(p, state, inspect(reason))
    {:ok, _} = save_part(d, %{p | state: state}, %{state: state, error: inspect(reason)})
  end

  defp finish_attempt(part, state, error \\ nil) do
    now = DateTime.utc_now()

    history =
      List.update_at(part.history, -1, &%{&1 | state: state, error: error, updated_at: now})

    %{part | history: history, updated_at: now}
  end

  defp save_part(delivery, part, attrs \\ %{}) do
    parts = List.replace_at(delivery.parts, part.position, part)
    Channels.update(delivery, Map.put(attrs, :parts, parts))
  end
end
