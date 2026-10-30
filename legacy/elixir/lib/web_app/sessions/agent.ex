defmodule WebApp.Sessions.Agent do
  use GenServer

  require Logger

  alias WebApp.Sessions.{Fanout, Framer, State, Turns}

  @command_timeout 15_000
  @max_record 16_777_216
  @max_stderr 8_192

  def child_spec(options) do
    %{id: options[:id], start: {__MODULE__, :start_link, [options]}, restart: :temporary}
  end

  def start_link(options), do: GenServer.start_link(__MODULE__, options, name: via(options[:id]))
  def snapshot(id), do: GenServer.call(via(id), :snapshot)
  def snapshot_with_sequence(id), do: GenServer.call(via(id), :snapshot_with_sequence)

  def await_ready(id) do
    GenServer.call(via(id), :await_ready, @command_timeout + 1_000)
  catch
    :exit, _reason -> {:error, "Pi exited before startup completed"}
  end

  def command(id, command),
    do: GenServer.call(via(id), {:command, command}, @command_timeout + 1_000)

  # Allow the SQLite busy timeout to finish before the admission caller times out.
  def admit(id, turn_id),
    do: GenServer.call(via(id), {:admit, turn_id}, @command_timeout + 1_000)

  def current_turn(id) do
    GenServer.call(via(id), :current_turn)
  catch
    :exit, _ -> nil
  end

  def peer_context(id) do
    GenServer.call(via(id), :peer_context)
  catch
    :exit, _reason -> {:error, "Peer session is not active"}
  end

  def respond(id, response), do: GenServer.call(via(id), {:respond, response})
  def stop(id), do: GenServer.stop(via(id), :normal)
  def whereis(id), do: GenServer.whereis(via(id))

  defp via(id), do: {:via, Registry, {WebApp.Sessions.ProcessRegistry, id}}

  @impl true
  def init(options) do
    executable =
      System.find_executable(options[:executable] || "pi") || raise "Pi executable not found"

    stderr_dir = Application.fetch_env!(:web_app, :database_path) |> Path.dirname()
    File.mkdir_p!(stderr_dir)
    File.chmod!(stderr_dir, 0o700)

    args = pi_args(options)

    stderr_path =
      Path.join(stderr_dir, ".stderr-#{options[:id]}-#{System.unique_integer([:positive])}")

    port = open_port(executable, args, stderr_path, options)

    state = %{
      id: options[:id],
      agent_id: if(options[:profile], do: options[:profile].id),
      generation: Ecto.UUID.generate(),
      port: port,
      stderr_path: stderr_path,
      buffer: "",
      pending: %{},
      startup_waiters: [],
      sequence: 0,
      update_sequence: 0,
      dialog_timer: nil,
      prompt_times: [],
      closing: false,
      turn_id: nil,
      notifier: options[:notifier] || fn _event -> :ok end,
      view: State.new(interrupted: options[:interrupted] || false)
    }

    {:ok, state, {:continue, :discover}}
  end

  @impl true
  def handle_continue(:discover, state),
    do: {:noreply, send_command(state, %{"type" => "get_state"}, :state, nil)}

  @impl true
  def handle_call(:snapshot, _from, state), do: {:reply, state.view, state}

  def handle_call(:current_turn, _from, state), do: {:reply, state.turn_id, state}

  def handle_call({:admit, id}, _from, state) do
    if state.turn_id || state.view.status not in [:settled, :interrupted] do
      {:reply, {:error, :busy}, state}
    else
      case Turns.claim(id) do
        {:ok, turn} ->
          command = prompt_command(turn.input)

          state.notifier.({:prompt, state.id, command["message"]})
          state = send_command(%{state | turn_id: id}, command, :turn, nil)
          {:reply, :ok, state}

        {:error, reason} ->
          {:reply, {:error, reason}, state}
      end
    end
  end

  def handle_call(:snapshot_with_sequence, _from, state),
    do: {:reply, %{sequence: state.update_sequence, view: state.view}, state}

  def handle_call(:peer_context, _from, state) do
    {:reply,
     {:ok,
      %{
        agent_id: state.agent_id,
        generation: state.generation,
        status: state.view.status
      }}, state}
  end

  def handle_call(:await_ready, from, %{view: %{status: :starting}} = state),
    do: {:noreply, %{state | startup_waiters: [from | state.startup_waiters]}}

  def handle_call(:await_ready, _from, %{view: %{status: status}} = state)
      when status in [:failed, :interrupted],
      do: {:reply, {:error, state.view.error || "Pi failed to start"}, state}

  def handle_call(:await_ready, _from, state), do: {:reply, :ok, state}

  def handle_call({:command, _command}, _from, %{view: %{status: :starting}} = state),
    do: {:reply, {:error, "Pi is still starting"}, state}

  def handle_call({:command, %{"message" => message}}, _from, state)
      when byte_size(message) > 100_000,
      do: {:reply, {:error, "Prompt exceeds 100 KB"}, state}

  def handle_call({:command, %{"type" => type} = command}, from, state)
      when type in ["prompt", "steer", "follow_up"] do
    now = System.monotonic_time(:millisecond)
    recent = Enum.filter(state.prompt_times, &(now - &1 < 1_000))

    if length(recent) >= 10 do
      {:reply, {:error, "Prompt rate limit exceeded"}, %{state | prompt_times: recent}}
    else
      state.notifier.({:prompt, state.id, command["message"]})
      {:noreply, send_command(%{state | prompt_times: [now | recent]}, command, :command, from)}
    end
  end

  def handle_call({:command, command}, from, state),
    do: {:noreply, send_command(state, command, :command, from)}

  def handle_call({:respond, response}, _from, state), do: deliver_response(response, state)

  defp deliver_response(response, state) do
    if is_nil(state.view.dialog) or state.view.dialog["id"] != response["id"] do
      {:reply, {:error, "This interaction is no longer pending"}, state}
    else
      true = Port.command(state.port, Jason.encode!(response) <> "\n")
      Turns.change(state.turn_id, %{status: "running"})
      state = cancel_dialog_timer(state)

      {:reply, :ok, publish(%{state | view: State.clear_dialog(state.view)}, :dialog_cleared)}
    end
  end

  @impl true
  def handle_info({port, {:data, chunk}}, %{port: port, closing: false} = state) do
    {lines, buffer} = Framer.push(state.buffer, chunk)

    if byte_size(buffer) > @max_record or Enum.any?(lines, &(byte_size(&1) > @max_record)) do
      Port.close(port)
      {:noreply, protocol_failure(state, "Pi emitted an overlong protocol record")}
    else
      {:noreply, Enum.reduce(lines, %{state | buffer: buffer}, &decode/2)}
    end
  end

  def handle_info({_port, {:data, _chunk}}, state), do: {:noreply, state}

  def handle_info({port, {:exit_status, status}}, %{port: port} = state) do
    diagnostics = stderr_diagnostics(state.stderr_path)

    error =
      Enum.join(Enum.reject(["Pi exited with status #{status}", diagnostics], &(&1 == "")), ": ")

    if !state.closing,
      do: Logger.warning("Pi RPC child exited", session_id: state.id, status: status)

    Turns.change(state.turn_id, %{status: "uncertain", error: error})
    fail_pending(state.pending, error)
    reply_waiters(state.startup_waiters, {:error, error})
    view = if state.closing, do: state.view, else: State.exit(state.view, error)
    publish(%{state | view: view, pending: %{}}, {:exit, error})
    {:stop, :normal, %{state | pending: %{}}}
  end

  def handle_info({:command_timeout, id}, state) do
    case Map.pop(state.pending, id) do
      {nil, _pending} ->
        {:noreply, state}

      {%{kind: kind}, rest} = result when kind in [:state, :messages] ->
        {pending, _rest} = result
        error = "Pi startup command timed out"
        reply(pending.from, {:error, error})
        Port.close(state.port)
        {:noreply, protocol_failure(%{state | pending: rest}, error)}

      {%{kind: :commands}, rest} ->
        error = "Command discovery failed: Pi did not respond"
        view = State.commands_failed(state.view, error)
        {:noreply, publish(%{state | pending: rest, view: view}, {:commands_failed, error})}

      {pending, rest} ->
        error = "Pi command timed out; delivery is uncertain and was not retried"

        if pending.kind == :turn,
          do: Turns.change(pending.turn_id, %{status: "uncertain", error: error})

        reply(pending.from, {:error, error})
        view = State.command_error(state.view, error)
        {:noreply, publish(%{state | pending: rest, view: view}, {:command_error, error})}
    end
  end

  def handle_info({:dialog_timeout, id}, %{view: %{dialog: %{"id" => id}}} = state),
    do:
      {:noreply,
       publish(
         %{state | dialog_timer: nil, view: State.clear_dialog(state.view)},
         :dialog_cleared
       )}

  def handle_info({:dialog_timeout, _id}, state), do: {:noreply, state}
  def handle_info(:stop_protocol_failure, state), do: {:stop, :normal, state}

  @impl true
  def terminate(_reason, state) do
    Turns.change(state.turn_id, %{
      status: "uncertain",
      error: "Pi process stopped before completion"
    })

    WebApp.PiPackage.revoke()
    if Port.info(state.port), do: Port.close(state.port)
    File.rm(state.stderr_path)
    :ok
  end

  defp pi_args(options) do
    (["--mode", "rpc", "--name", options[:name], "--approve"] ++ WebApp.PiPackage.args())
    |> add_identity(options[:identity])
    |> add_model(WebApp.Settings.resolve(options[:profile] || %{}))
    |> add_profile(options[:profile])
    |> then(fn args ->
      if options[:session_file], do: args ++ ["--session", options[:session_file]], else: args
    end)
  end

  defp add_identity(args, nil), do: args
  defp add_identity(args, identity), do: args ++ ["--append-system-prompt", identity]

  defp add_model(args, settings) do
    args = if settings.model, do: args ++ ["--model", settings.model], else: args
    args ++ ["--thinking", settings.thinking_level]
  end

  defp add_profile(args, nil), do: args

  defp add_profile(args, profile) do
    if profile.instructions == "",
      do: args,
      else: args ++ ["--append-system-prompt", "Agent #{profile.name}:\n#{profile.instructions}"]
  end

  defp open_port(executable, args, stderr_path, options) do
    shell = System.find_executable("sh") || raise "sh executable not found"
    script = ~S|stderr="$1"; shift; exec "$@" 2>"$stderr"|
    shell_args = ["-c", script, "pi-bot", stderr_path, executable | args]

    Port.open({:spawn_executable, String.to_charlist(shell)}, [
      :binary,
      :exit_status,
      :use_stdio,
      {:args, Enum.map(shell_args, &String.to_charlist/1)},
      {:cd, String.to_charlist(options[:working_directory])},
      {:env,
       [
         {~c"MIX_ENV", false}
         | WebApp.PiPackage.env(options[:profile], %{session_id: options[:id]})
       ]}
    ])
  end

  defp prompt_command(input) do
    input
    |> Map.put("type", "prompt")
    |> Map.update("images", [], fn images -> Enum.map(images, &Map.put(&1, "type", "image")) end)
  end

  defp send_command(state, command, kind, from) do
    id = "#{state.id}-#{state.sequence + 1}"
    payload = Map.put(command, "id", id)

    try do
      true = Port.command(state.port, Jason.encode!(payload) <> "\n")
      timer = Process.send_after(self(), {:command_timeout, id}, @command_timeout)

      pending =
        Map.put(state.pending, id, %{
          kind: kind,
          from: from,
          timer: timer,
          turn_id: state.turn_id,
          message: command["message"]
        })

      %{state | pending: pending, sequence: state.sequence + 1}
    rescue
      ArgumentError -> protocol_failure(state, "Pi exited before accepting a command")
    end
  end

  defp decode(_line, %{closing: true} = state), do: state
  defp decode("", state), do: state

  defp decode(line, state) do
    case Jason.decode(line) do
      {:ok, %{"type" => "response"} = response} ->
        handle_response(response, state)

      {:ok, event} when is_map(event) ->
        publish_event(event, state)

      {:ok, _value} ->
        Port.close(state.port)
        protocol_failure(state, "Pi emitted a non-object protocol record")

      {:error, _reason} ->
        Port.close(state.port)
        protocol_failure(state, "Pi emitted malformed JSON")
    end
  rescue
    _error ->
      if Port.info(state.port), do: Port.close(state.port)
      protocol_failure(state, "Pi emitted an invalid protocol object")
  end

  defp handle_response(%{"id" => id} = response, state) do
    case Map.pop(state.pending, id) do
      {nil, _rest} ->
        state

      {pending, rest} ->
        Process.cancel_timer(pending.timer)
        apply_response(response, pending, %{state | pending: rest})
    end
  end

  defp handle_response(_response, state), do: state

  defp apply_response(response, %{kind: :turn, turn_id: id} = pending, state) do
    Turns.response(id, response)

    case Turns.status(id) do
      %{"status" => "failed"} = turn when state.turn_id == id ->
        state = %{state | turn_id: nil}
        rejected_turn(state, pending, response, turn)

      _ ->
        state
    end
  end

  defp apply_response(%{"success" => false} = response, %{kind: :commands}, state) do
    error = "Command discovery failed: #{response["error"] || "Pi rejected the request"}"

    publish(
      %{state | view: State.commands_failed(state.view, error)},
      {:commands_failed, error}
    )
  end

  defp apply_response(%{"success" => false} = response, pending, state) do
    error = response["error"] || "Pi rejected the command"
    reply(pending.from, {:error, error})

    if pending.kind in [:state, :messages] do
      Port.close(state.port)
      protocol_failure(state, error)
    else
      publish(
        %{state | view: State.command_error(state.view, error)},
        {:command_error, error}
      )
    end
  end

  defp apply_response(%{"data" => data}, %{kind: :state}, state) do
    view = State.discover(state.view, data)
    state.notifier.({:identity, state.id, data["sessionFile"], data["sessionId"]})

    state
    |> Map.put(:view, view)
    |> send_command(%{"type" => "get_messages"}, :messages, nil)
    |> send_command(%{"type" => "get_commands"}, :commands, nil)
  end

  defp apply_response(%{"data" => data}, %{kind: :messages}, state) do
    reply_waiters(state.startup_waiters, :ok)
    %{state | startup_waiters: [], view: State.hydrate(state.view, data)}
  end

  defp apply_response(%{"data" => %{"commands" => commands}}, %{kind: :commands}, state) do
    publish(
      %{state | view: State.commands_ready(state.view, commands)},
      {:commands_ready, commands}
    )
  end

  defp apply_response(response, pending, state) do
    result = if Map.has_key?(response, "data"), do: {:ok, response["data"]}, else: :ok
    reply(pending.from, result)
    state
  end

  defp rejected_turn(state, pending, %{"success" => false}, turn) do
    state =
      publish(
        %{state | view: State.command_error(state.view, turn["error"])},
        {:command_error, turn["error"]}
      )

    if turn["source_kind"] == "web",
      do: publish(state, {:hint, %{"method" => "set_editor_text", "text" => pending.message}}),
      else: state
  end

  defp rejected_turn(state, _pending, _response, _turn), do: state

  defp publish_event(event, state) do
    # Persist the uncapped completion before publishing browser or worker notifications.
    Turns.event(state.turn_id, event)
    state = if event["type"] == "agent_settled", do: %{state | turn_id: nil}, else: state

    state =
      if event["type"] == "agent_start",
        do: %{state | generation: Ecto.UUID.generate()},
        else: state

    event = State.cap_event(event)
    publish_capped_event(event, state)
  end

  defp publish_capped_event(
         %{"type" => "extension_ui_request", "method" => method} = event,
         state
       )
       when method in ["setTitle", "set_editor_text", "setStatus", "setWidget"],
       do: publish(state, {:hint, event})

  defp publish_capped_event(
         %{"type" => "extension_ui_request", "method" => method} = event,
         state
       )
       when method in ["select", "confirm", "input", "editor"] do
    state = state |> cancel_dialog_timer() |> schedule_dialog_timer(event)
    publish(%{state | view: State.apply(state.view, event)}, {:event, event})
  end

  defp publish_capped_event(event, state),
    do: publish(%{state | view: State.apply(state.view, event)}, {:event, event})

  defp publish(state, update) do
    state = %{state | update_sequence: state.update_sequence + 1}
    state.notifier.({:status, state.id, state.view.status})
    Fanout.broadcast(state.id, {:agent_update, state.id, state.update_sequence, update})
    state
  end

  defp protocol_failure(state, error) do
    Turns.change(state.turn_id, %{status: "uncertain", error: error})
    Logger.warning("Pi RPC protocol failure", session_id: state.id, reason: error)
    send(self(), :stop_protocol_failure)
    fail_pending(state.pending, error)
    reply_waiters(state.startup_waiters, {:error, error})

    publish(
      %{
        state
        | closing: true,
          pending: %{},
          startup_waiters: [],
          view: State.exit(state.view, error)
      },
      {:exit, error}
    )
  end

  defp fail_pending(pending, error),
    do: Enum.each(pending, fn {_id, request} -> reply(request.from, {:error, error}) end)

  defp reply_waiters(waiters, response), do: Enum.each(waiters, &GenServer.reply(&1, response))

  defp schedule_dialog_timer(state, %{"timeout" => timeout, "id" => id})
       when is_integer(timeout) and timeout > 0,
       do: %{state | dialog_timer: Process.send_after(self(), {:dialog_timeout, id}, timeout)}

  defp schedule_dialog_timer(state, _event), do: state

  defp cancel_dialog_timer(%{dialog_timer: nil} = state), do: state

  defp cancel_dialog_timer(state) do
    Process.cancel_timer(state.dialog_timer)
    %{state | dialog_timer: nil}
  end

  defp stderr_diagnostics(path) do
    case File.read(path) do
      {:ok, output} ->
        output
        |> binary_part(
          max(byte_size(output) - @max_stderr, 0),
          min(byte_size(output), @max_stderr)
        )
        |> String.replace_invalid()
        |> String.trim()

      {:error, _reason} ->
        ""
    end
  end

  defp reply(nil, _response), do: :ok
  defp reply(from, response), do: GenServer.reply(from, response)
end
