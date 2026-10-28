defmodule WebApp.Sessions.Registry do
  use GenServer

  alias WebApp.Agents
  alias WebApp.Data.Repo
  alias WebApp.Sessions.{Agent, Store, Turns}

  @creation_limit 10
  @creation_window_ms 60_000

  def start_link(_options), do: GenServer.start_link(__MODULE__, :ok, name: __MODULE__)
  def list, do: Store.list()
  def subscribe, do: Phoenix.PubSub.subscribe(WebApp.PubSub, "remote_sessions")

  def open(id, identity \\ nil),
    do:
      with(
        :ok <- GenServer.call(__MODULE__, {:open, id, identity}),
        do: Agent.await_ready(id)
      )

  def create_general(options \\ %{}) do
    case GenServer.call(__MODULE__, {:create_general, options}) do
      {:ok, id} -> if Map.get(options, :await_ready, true), do: await_created(id), else: {:ok, id}
      {:error, reason} -> {:error, format_error(reason)}
    end
  end

  def automation_turn(agent_id, name, prompt, source_key),
    do: GenServer.call(__MODULE__, {:automation_turn, agent_id, name, prompt, source_key})

  def stop(id), do: GenServer.call(__MODULE__, {:stop, id, true}, 20_000)
  def stop_turn(id), do: GenServer.call(__MODULE__, {:stop, id, false}, 20_000)
  def delete(id), do: GenServer.call(__MODULE__, {:delete, id}, 20_000)
  def register_automation(name), do: GenServer.call(__MODULE__, {:register_automation, name})

  def complete_automation(id, status),
    do: GenServer.cast(__MODULE__, {:complete_automation, id, status})

  @impl true
  def init(:ok) do
    Store.mark_interrupted()
    {:ok, %{creation_times: []}}
  end

  @impl true
  def handle_call({:create_general, options}, _from, state),
    do: rate_limited_create(state, &create_general_session(options, &1))

  def handle_call({:automation_turn, agent_id, name, prompt, source_key}, _from, state) do
    input = %{"message" => prompt}
    source = %{key: source_key, kind: "automation"}

    case Turns.validate(input, source) do
      :ok ->
        options = %{agent_id: agent_id, name: name, source: "automation", turn: {input, source}}
        prepare_automation(Turns.by_source(source_key), options, state)

      error ->
        {:reply, error, state}
    end
  end

  def handle_call({:register_automation, name}, _from, state) do
    id = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)
    working_directory = Store.config_root!()
    session_file = automation_session_file(id)
    File.mkdir_p!(Path.dirname(session_file))
    write_session!(session_file, id, working_directory)

    case Store.create(%{
           id: id,
           name: name,
           session_file: session_file,
           pi_session_id: id,
           status: "working",
           source: "automation"
         }) do
      {:ok, _session} ->
        notify_sessions_changed()
        {:reply, {:ok, %{id: id, session_file: session_file}}, state}

      {:error, reason} ->
        File.rm(session_file)
        {:reply, {:error, format_error(reason)}, state}
    end
  end

  def handle_call({:open, id, identity}, _from, state) do
    with metadata when not is_nil(metadata) <- Store.get(id),
         :ok <- start_or_reuse(metadata, identity) do
      {:reply, :ok, state}
    else
      nil -> {:reply, {:error, "Session not found"}, state}
      {:error, reason} -> {:reply, {:error, format_error(reason)}, state}
    end
  end

  def handle_call({:stop, id, cancel_queue}, _from, state) do
    if Agent.whereis(id) do
      snapshot = Agent.snapshot(id)

      if snapshot.status in [:working, :waiting_for_input, :retrying, :compacting],
        do: Agent.command(id, %{"type" => "abort"})

      Agent.stop(id)
    end

    if cancel_queue, do: Turns.cancel_session(id)
    put_status(id, :stopped)
    {:reply, :ok, state}
  catch
    :exit, _reason ->
      if cancel_queue, do: Turns.interrupt_session(id)
      put_status(id, :interrupted)
      {:reply, :ok, state}
  end

  def handle_call({:delete, id}, _from, state) do
    with metadata when not is_nil(metadata) <- Store.get(id),
         {:ok, _session_file} <-
           Store.validate_session_file(metadata["session_file"], metadata["source"]),
         :ok <- Store.delete(id) do
      if Agent.whereis(id), do: Agent.stop(id)
      notify_sessions_changed()
      {:reply, :ok, state}
    else
      nil -> {:reply, {:error, "Session not found"}, state}
      {:error, :not_found} -> {:reply, {:error, "Session not found"}, state}
      {:error, error} -> {:reply, {:error, format_error(error)}, state}
    end
  catch
    :exit, _reason -> {:reply, {:error, "Session could not be deleted"}, state}
  end

  @impl true
  def handle_cast({:complete_automation, id, status}, state) do
    put_status(id, status)
    {:noreply, state}
  end

  def handle_cast({:discard_failed, id}, state) when is_binary(id) do
    if Agent.whereis(id), do: Agent.stop(id)
    Store.delete(id)
    notify_sessions_changed()
    {:noreply, state}
  end

  def handle_cast({:discard_failed, _error}, state), do: {:noreply, state}

  def handle_cast({:identity, id, file, pi_id}, state) do
    Store.update(id, %{session_file: file, pi_session_id: pi_id})
    {:noreply, state}
  end

  def handle_cast({:prompt, id, message}, state) do
    Store.update(id, %{last_activity_at: DateTime.utc_now()})
    derive_session_name(id, message)
    notify_sessions_changed()
    {:noreply, state}
  end

  def handle_cast({:status, id, status}, state) do
    put_status(id, status)
    {:noreply, state}
  end

  defp prepare_automation(nil, options, state) do
    case rate_limited_create(state, &create_general_session(options, &1)) do
      {:reply, {:ok, _id}, state} ->
        {_input, source} = options.turn
        {:reply, {:ok, Turns.by_source(source.key)}, state}

      error ->
        error
    end
  end

  defp prepare_automation(turn, options, state) do
    metadata = Store.get(turn["session_id"])
    {input, source} = options.turn

    if metadata && metadata["agent_id"] == options.agent_id && metadata["source"] == "automation",
      do: {:reply, Turns.enqueue(turn["session_id"], input, source), state},
      else: {:reply, {:error, "Turn source key already used for different agent"}, state}
  end

  defp rate_limited_create(state, create) do
    now = System.monotonic_time(:millisecond)
    recent = Enum.filter(state.creation_times, &(now - &1 < @creation_window_ms))
    state = %{state | creation_times: [now | recent]}

    if length(recent) >= @creation_limit,
      do: {:reply, {:error, "Session creation rate limit exceeded"}, state},
      else: create.(state)
  end

  defp create_general_session(options, state) do
    id =
      Map.get_lazy(options, :id, fn ->
        Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)
      end)

    metadata = %{
      "id" => id,
      "name" => Map.get(options, :name, "New session"),
      "session_file" => nil,
      "pi_session_id" => nil,
      "source" => Map.get(options, :source, "general"),
      "identity" => Map.get(options, :identity),
      "status" => "starting",
      "agent_id" => Map.get(options, :agent_id)
    }

    with {:ok, metadata} <- Store.validate_metadata(metadata),
         :ok <- available_profile(metadata),
         {:ok, _session} <- persist_general(metadata, options) do
      case start_new_session(metadata) do
        {:ok, _pid} ->
          notify_sessions_changed()
          {:reply, {:ok, id}, state}

        {:error, reason} ->
          Store.delete(id)
          {:reply, {:error, format_error(reason)}, state}
      end
    else
      {:error, reason} -> {:reply, {:error, format_error(reason)}, state}
    end
  rescue
    error in [ArgumentError, File.Error] -> {:reply, {:error, Exception.message(error)}, state}
  end

  defp start_new_session(metadata) do
    root = Application.fetch_env!(:web_app, :session_dir) |> Path.expand()
    file = Path.join(root, "#{metadata["id"]}.jsonl")
    pi_id = Ecto.UUID.generate()
    cwd = Store.config_root!()
    File.mkdir_p!(root)

    # Pi does not persist empty sessions, so create their header before starting it.
    write_session!(file, pi_id, cwd)

    result =
      with {:ok, persisted} <-
             Store.update(metadata["id"], %{session_file: file, pi_session_id: pi_id}) do
        start(Map.merge(metadata, persisted))
      end

    if match?({:error, _reason}, result), do: File.rm(file)
    result
  rescue
    error in [ArgumentError, File.Error] -> {:error, Exception.message(error)}
  end

  defp persist_general(metadata, options) do
    Repo.transaction(fn ->
      attrs = %{
        id: metadata["id"],
        name: metadata["name"],
        status: "starting",
        source: metadata["source"],
        agent_id: metadata["agent_id"]
      }

      case Store.create(attrs) do
        {:ok, session} ->
          persist_initial_turn(metadata["id"], Map.get(options, :turn))
          session

        {:error, reason} ->
          Repo.rollback(reason)
      end
    end)
  end

  defp persist_initial_turn(_id, nil), do: :ok

  defp persist_initial_turn(id, {input, source}) do
    case Turns.enqueue(id, input, source) do
      {:ok, _turn} -> :ok
      {:error, reason} -> Repo.rollback(reason)
    end
  end

  defp start(metadata, identity \\ nil) do
    DynamicSupervisor.start_child(
      WebApp.Sessions.AgentSupervisor,
      {Agent,
       [
         id: metadata["id"],
         name: metadata["name"],
         working_directory: Store.config_root!(),
         session_file: metadata["session_file"],
         profile: Agents.get(metadata["agent_id"]),
         identity: identity || metadata["identity"],
         notifier: &notify/1,
         interrupted:
           metadata["status"] in [
             "working",
             "waiting_for_input",
             "retrying",
             "compacting",
             "interrupted"
           ]
       ]}
    )
  rescue
    error in [ArgumentError, File.Error] -> {:error, Exception.message(error)}
  end

  defp start_or_reuse(metadata, identity) do
    if Agent.whereis(metadata["id"]) do
      :ok
    else
      start_validated(metadata, identity)
    end
  end

  defp start_validated(metadata, identity) do
    with {:ok, metadata} <- Store.validate_metadata(metadata),
         :ok <- ensure_unique_writer(metadata),
         :ok <- available_profile(metadata) do
      case start(metadata, identity) do
        {:ok, _pid} -> :ok
        {:error, {:already_started, _pid}} -> :ok
        {:error, reason} -> {:error, reason}
      end
    end
  end

  defp available_profile(%{"agent_id" => nil}), do: :ok

  defp available_profile(metadata) do
    case Agents.get(metadata["agent_id"]) do
      %{archived_at: nil} -> :ok
      _profile -> {:error, "Agent is archived or missing"}
    end
  end

  defp ensure_unique_writer(%{"session_file" => nil}), do: :ok

  defp ensure_unique_writer(metadata) do
    duplicate =
      Enum.find(Store.list(), fn candidate ->
        candidate["id"] != metadata["id"] and
          candidate["session_file"] == metadata["session_file"] and
          Agent.whereis(candidate["id"])
      end)

    if duplicate, do: {:error, "Session file is already open"}, else: :ok
  end

  defp await_created(id) do
    case Agent.await_ready(id) do
      :ok ->
        {:ok, id}

      {:error, reason} ->
        GenServer.cast(__MODULE__, {:discard_failed, id})
        {:error, format_error(reason)}
    end
  end

  defp derive_session_name(id, message) when is_binary(message) do
    case Store.get(id) do
      %{"source" => "general", "name" => "New session"} ->
        rename_session(id, message)

      _session ->
        :ok
    end
  end

  defp derive_session_name(_id, _message), do: :ok

  defp rename_session(id, message) do
    name =
      message
      |> String.replace(~r/\s+/u, " ")
      |> String.trim()
      |> String.split(" ")
      |> Enum.take(6)
      |> Enum.join(" ")

    if name == "", do: :ok, else: store_session_name(id, name)
  end

  defp store_session_name(id, name) do
    {:ok, _session} = Store.update(id, %{name: name})
    notify_sessions_changed()
  end

  defp put_status(id, status) do
    attributes = %{status: to_string(status)}
    previous = Store.get(id)

    completed? =
      previous && previous["status"] in ["working", "waiting_for_input", "retrying", "compacting"] &&
        to_string(status) in ["settled", "idle", "completed", "failed", "error"]

    attributes =
      if completed?,
        do: Map.put(attributes, :last_activity_at, DateTime.utc_now()),
        else: attributes

    Store.update(id, attributes)
    notify_sessions_changed()
  end

  defp automation_session_file(id) do
    storage = Application.fetch_env!(:web_app, :automation_storage_path)
    Path.join([storage, "sessions", "automations", "#{id}.jsonl"])
  end

  defp write_session!(path, id, working_directory) do
    header = %{
      type: "session",
      version: 3,
      id: id,
      timestamp: DateTime.utc_now() |> DateTime.to_iso8601(),
      cwd: working_directory
    }

    File.write!(path, Jason.encode!(header) <> "\n", [:exclusive])
  end

  defp notify_sessions_changed,
    do: Phoenix.PubSub.broadcast(WebApp.PubSub, "remote_sessions", :changed)

  defp notify(event), do: GenServer.cast(__MODULE__, event)
  defp format_error(reason) when is_binary(reason), do: reason
  defp format_error(reason), do: inspect(reason)
end
