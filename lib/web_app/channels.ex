defmodule WebApp.Channels do
  use Boundary,
    top_level?: true,
    deps: [WebApp.Data, WebApp.Sessions, WebApp.Settings],
    exports: []

  import Ecto.Query, except: [update: 2]
  alias WebApp.Data.Repo
  alias WebApp.Channels.{Binding, Connection, Credentials, Delivery, Event, Worker}

  def child_specs do
    [
      {Registry, keys: :unique, name: WebApp.Channels.AdapterRegistry},
      {DynamicSupervisor, strategy: :one_for_one, name: WebApp.Channels.Supervisor},
      {Task.Supervisor, name: WebApp.Channels.SendSupervisor},
      Supervisor.child_spec({Task.Supervisor, name: WebApp.Channels.MediaSupervisor},
        id: WebApp.Channels.MediaSupervisor
      ),
      WebApp.Channels.MediaWorker,
      Supervisor.child_spec({Task.Supervisor, name: WebApp.Channels.AdmissionSupervisor},
        id: WebApp.Channels.AdmissionSupervisor
      ),
      WebApp.Channels.AdmissionWorker,
      Worker
    ]
  end

  def list_connections, do: Repo.all(from(c in Connection, order_by: c.id))
  def list_bindings, do: Repo.all(from(b in Binding, order_by: b.id))

  def list_deliveries(limit \\ 50),
    do: Repo.all(from(d in Delivery, order_by: [desc: d.id], limit: ^min(max(limit, 1), 100)))

  def delivery_status(id), do: fetch_record(Delivery, id)
  def status(id), do: fetch_record(Connection, id)

  def configure_connection(attrs) do
    Worker.run(fn ->
      record = if attrs["id"], do: status(attrs["id"]), else: %Connection{}

      cond do
        is_nil(record) -> {:error, :not_found}
        record.state == "connected" -> {:error, :disconnect_first}
        true -> record |> Connection.changeset(attrs) |> Repo.insert_or_update()
      end
    end)
  end

  def connect(id) do
    with %Connection{} = c <- status(id),
         :ok <- connectable(c),
         {:ok, verified} <- Credentials.verify(c) do
      Worker.connect(c.id, verified)
    else
      nil -> {:error, :not_found}
      error -> error
    end
  end

  defp connectable(%Connection{state: "connected"}), do: {:error, :already_connected}

  defp connectable(c) do
    if c.enabled and c.allowed_sender_ids != [] and c.allowed_destination_ids != [],
      do: :ok,
      else: {:error, :disabled_or_missing_allowlist}
  end

  def disconnect(id) do
    case status(id) do
      %Connection{id: id} -> Worker.disconnect(id)
      nil -> {:error, :not_found}
    end
  end

  @doc false
  def activate(id, verified) do
    with %Connection{} = c <- Repo.get(Connection, id),
         :ok <- connectable(c),
         true <- Credentials.unchanged?(c, verified),
         {:ok, c} <- rotate_connection(c, verified) do
      resume_connection(c)
    else
      nil -> {:error, :not_found}
      false -> {:error, :configuration_or_credential_changed}
      {:error, reason} -> {:error, reason}
    end
  end

  defp rotate_connection(c, verified) do
    Repo.transaction(fn ->
      changeset =
        c
        |> Ecto.Changeset.change(%{
          epoch: c.epoch + 1,
          state: "connected",
          last_error: nil,
          bot_id: verified.bot_id,
          credential_fingerprint: verified.fingerprint
        })
        |> Ecto.Changeset.unique_constraint(:bot_id,
          name: :channel_connections_provider_bot_id_index
        )

      case Repo.update(changeset) do
        {:ok, connected} ->
          retire_bindings(c.id)
          connected

        {:error, _changeset} ->
          Repo.rollback(:bot_identity_already_connected)
      end
    end)
  end

  @doc false
  def resume_connection(c) do
    with true <- c.enabled and c.allowed_sender_ids != [] and c.allowed_destination_ids != [],
         {:ok, _token} <- Credentials.fetch(c),
         {:ok, pid} <- start_adapter(c) do
      {:ok, pid}
    else
      reason ->
        update(c, %{state: "blocked", last_error: inspect(reason)})
        {:error, :connection_blocked}
    end
  end

  defp start_adapter(%{provider: "telegram", mode: "polling"} = c),
    do: start_consumer(c, WebApp.Channels.Telegram.Poller)

  defp start_adapter(%{provider: "discord", mode: "gateway"} = c),
    do: start_consumer(c, WebApp.Channels.Discord.Gateway)

  defp start_adapter(_c), do: {:error, :unsupported_mode}

  defp start_consumer(c, module) do
    DynamicSupervisor.start_child(
      WebApp.Channels.Supervisor,
      {WebApp.Channels.AdapterSupervisor, {c, module}}
    )
  end

  @doc false
  def deactivate(id) do
    case Repo.get(Connection, id) do
      nil ->
        {:error, :not_found}

      c ->
        Repo.transaction(fn ->
          update(c, %{state: "disconnected", epoch: c.epoch + 1})
          retire_bindings(c.id)
        end)

        :ok
    end
  end

  def normalize_event("telegram", payload), do: WebApp.Channels.Telegram.Poller.normalize(payload)
  def normalize_event(_provider, _payload), do: {:error, :unsupported_provider_event}

  def receive_event(id, epoch, event), do: Worker.run(fn -> admit(id, epoch, event) end)

  defp admit(id, epoch, event) do
    with %Connection{state: "connected", enabled: true, epoch: ^epoch} = c <-
           Repo.get(Connection, id),
         {:ok, _token} <- Credentials.fetch(c),
         true <-
           event.actor_key in c.allowed_sender_ids and
             event.channel_key in c.allowed_destination_ids,
         true <-
           event.kind in ["message", "interaction", "reaction", "edit", "delete"] do
      Repo.transaction(fn -> insert_event(c, event) end)
    else
      _ -> {:error, :forbidden_or_stale}
    end
  end

  defp insert_event(c, event) do
    existing = Repo.get_by(Event, connection_id: c.id, event_key: event.event_key)
    b = resolve_binding(c, stringify(event))

    admitted =
      existing ||
        Repo.insert!(%Event{
          connection_id: c.id,
          connection_epoch: c.epoch,
          binding_id: b.id,
          binding_epoch: b.epoch,
          event_key: event.event_key,
          payload: stringify(event)
        })

    if event[:cursor] && is_nil(existing), do: update(c, %{cursor: event.cursor})
    admitted
  end

  @doc false
  def resolve_binding(c, payload) do
    route = [
      connection_id: c.id,
      channel_key: payload["channel_key"],
      guild_key: payload["guild_key"] || "",
      thread_key: payload["thread_key"] || "",
      scope_key: payload["actor_key"]
    ]

    Repo.get_by(Binding, route ++ [state: "active"]) || Repo.insert!(struct(Binding, route))
  end

  def reset_binding(id, expected_epoch) do
    Worker.run(fn ->
      case fetch_record(Binding, id) do
        %Binding{epoch: ^expected_epoch, state: "active"} = b ->
          replace_binding(b)

        nil ->
          {:error, :not_found}

        _ ->
          {:error, :stale_epoch}
      end
    end)
  end

  defp replace_binding(binding) do
    Repo.transaction(fn ->
      {:ok, _} = update(binding, %{state: "retired"})

      Repo.insert!(%Binding{
        connection_id: binding.connection_id,
        channel_key: binding.channel_key,
        guild_key: binding.guild_key,
        thread_key: binding.thread_key,
        scope_key: binding.scope_key,
        epoch: binding.epoch + 1
      })
    end)
  end

  defp retire_bindings(connection_id) do
    Repo.update_all(
      from(b in Binding, where: b.connection_id == ^connection_id and b.state == "active"),
      set: [state: "retired"]
    )
  end

  def message_destinations do
    list_connections()
    |> Enum.filter(&explicit_connection?/1)
    |> Enum.flat_map(fn c ->
      configured =
        Enum.map(c.allowed_destination_ids, &%{channel_key: &1, guild_key: "", thread_key: ""})

      observed = Repo.all(from(b in Binding, where: b.connection_id == ^c.id))

      (configured ++ observed)
      |> Enum.filter(&explicit_destination_allowed?(c, &1))
      |> Enum.map(
        &Map.merge(Map.take(&1, [:channel_key, :guild_key, :thread_key]), %{
          connection_id: c.id,
          provider: c.provider,
          label: c.label
        })
      )
      |> Enum.uniq()
    end)
  end

  def send_message(caller, request_key, destination, text) do
    Worker.run(fn ->
      route = %{
        channel_key: destination["channel_key"],
        guild_key: destination["guild_key"] || "",
        thread_key: destination["thread_key"] || ""
      }

      digest =
        :crypto.hash(:sha256, Jason.encode!([destination["connection_id"], route, text]))
        |> Base.encode16()

      source = %{
        key: "message:#{caller}:#{request_key}",
        purpose: "explicit",
        request_hash: digest
      }

      case Repo.one(
             from(d in Delivery, where: d.source_key == ^source.key and is_nil(d.binding_id))
           ) do
        nil -> admit_message(source, destination["connection_id"], route, text)
        %{destination: %{"request_hash" => ^digest}} = d -> {:ok, d}
        _ -> {:error, :idempotency_conflict}
      end
    end)
  end

  def message_status(caller, id) do
    case delivery_status(id) do
      %Delivery{purpose: "explicit", source_key: key} = d ->
        if String.starts_with?(key, "message:#{caller}:"),
          do: {:ok, d},
          else: {:error, :not_found}

      _ ->
        {:error, :not_found}
    end
  end

  defp admit_message(source, connection_id, route, text) do
    with %Connection{} = c <- Repo.get(Connection, connection_id),
         true <- explicit_route?(c, route) do
      create_delivery(
        source,
        Map.merge(route, %{id: nil, epoch: nil}),
        c,
        {"send", %{"text" => text}}
      )
    else
      _ -> {:error, :forbidden_or_stale}
    end
  end

  @doc false
  def explicit_route?(c, route),
    do: explicit_connection?(c) and explicit_destination_allowed?(c, route)

  defp explicit_connection?(c),
    do: c.enabled and c.state == "connected" and Credentials.matches?(c)

  defp explicit_destination_allowed?(%{provider: "telegram"} = c, route),
    do: route.channel_key in c.allowed_destination_ids and route.guild_key == ""

  defp explicit_destination_allowed?(%{provider: "discord"} = c, route) do
    target = if route.thread_key == "", do: route.channel_key, else: route.thread_key
    directly_allowed = target in c.allowed_destination_ids and route.guild_key == ""

    directly_allowed or
      (route.channel_key in c.allowed_destination_ids and
         Repo.exists?(
           from(b in Binding,
             where: b.connection_id == ^c.id and b.channel_key == ^route.channel_key,
             where: b.guild_key == ^route.guild_key and b.thread_key == ^route.thread_key
           )
         ))
  end

  defp explicit_destination_allowed?(_c, _route), do: false

  def enqueue_delivery(source, binding_id, result),
    do: Worker.run(fn -> persist_delivery(source, binding_id, result) end)

  def enqueue_operation(source, binding_id, operation, payload),
    do: Worker.run(fn -> persist_operation(source, binding_id, operation, payload) end)

  @doc false
  def persist_delivery(source, binding_id, result) do
    with {:ok, text} <- Delivery.result_text(result) do
      persist_operation(source, binding_id, "send", %{text: text})
    end
  end

  defp persist_operation(source, binding_id, operation, payload) do
    with %Binding{state: "active"} = b <- Repo.get(Binding, binding_id),
         %Connection{state: "connected", enabled: true} = c <-
           Repo.get(Connection, b.connection_id),
         {:ok, _token} <- Credentials.fetch(c),
         :ok <- expected_binding_epoch(source, b),
         :ok <- Delivery.supported_operation(c.provider, operation),
         {:ok, payload} <- operation_payload(operation, stringify(payload)) do
      case Repo.get_by(Delivery, source_key: source.key, binding_id: b.id) do
        nil -> create_delivery(source, b, c, {operation, payload})
        d -> {:ok, d}
      end
    else
      {:error, reason} -> {:error, reason}
      _ -> {:error, :inactive_binding}
    end
  end

  @doc false
  def persist_reaction(event, phase) do
    b = Repo.get!(Binding, event.binding_id)
    c = Repo.get!(Connection, event.connection_id)
    id = event.payload["external_message_key"]

    if event.payload["kind"] == "message" and nonempty_text?(id) and reaction_route?(c, b, event) do
      for {operation, emoji} <- reaction_operations(c.provider, phase) do
        source = %{key: "reaction:#{event.id}:#{phase}:#{operation}", purpose: "lifecycle"}

        Repo.get_by(Delivery, source_key: source.key, binding_id: b.id) ||
          create_delivery(
            source,
            b,
            c,
            {operation, %{"emoji" => emoji, "external_message_key" => id}}
          )
      end
    end
  end

  defp reaction_route?(
         %{enabled: true, state: "connected", epoch: epoch} = c,
         %{state: "active", epoch: binding_epoch},
         %{connection_epoch: epoch, binding_epoch: binding_epoch}
       ),
       do: Credentials.matches?(c)

  defp reaction_route?(_connection, _binding, _event), do: false

  defp reaction_operations("telegram", phase),
    do: [{"reaction_set", %{"start" => "👀", "success" => "👍", "failure" => "👎"}[phase]}]

  defp reaction_operations("discord", "start"), do: [{"reaction_add", "👀"}]

  defp reaction_operations("discord", phase),
    do: [{"reaction_remove", "👀"}, {"reaction_add", if(phase == "success", do: "👍", else: "👎")}]

  defp expected_binding_epoch(source, binding) do
    if Map.get(source, :expected_binding_epoch, binding.epoch) == binding.epoch,
      do: :ok,
      else: {:error, :stale_binding_epoch}
  end

  defp operation_payload(operation, payload) do
    keys = operation_keys(operation)

    required = if operation == "upload", do: ["artifact"], else: keys

    if Map.keys(payload) -- keys == [] and
         Enum.all?(required, &nonempty_text?(payload[&1])) and
         byte_size(Jason.encode!(payload)) <= 65_536 do
      {:ok, payload}
    else
      {:error, :invalid_or_oversized_payload}
    end
  end

  defp operation_keys("send"), do: ["text"]
  defp operation_keys("edit"), do: ["text", "external_message_key"]
  defp operation_keys("upload"), do: ["artifact", "text"]

  defp operation_keys(op)
       when op in ["pin", "unpin", "pin_message", "unpin_message", "delete_message"],
       do: ["external_message_key"]

  defp operation_keys("create_thread"), do: ["external_message_key", "name"]
  defp operation_keys(op) when op in ["add_role", "remove_role"], do: ["member_id", "role_id"]
  defp nonempty_text?(text), do: is_binary(text) and byte_size(text) > 0

  defp create_delivery(source, b, c, operation),
    do: source |> Delivery.build(b, c, operation) |> Repo.insert()

  def perform_action(context, %{"action" => "status"}) do
    with :ok <- validate_context(context),
         %Binding{state: "active"} = b <- Repo.get_by(Binding, session_id: context.session_id),
         %Connection{enabled: true, state: "connected", agent_id: agent_id} = c <-
           Repo.get(Connection, b.connection_id),
         {:ok, _token} <- Credentials.fetch(c),
         true <- agent_id == context.agent_id do
      actions = ["status", "send"] ++ WebApp.Channels.Native.capabilities(c, b)

      {:ok,
       %{
         binding_id: b.id,
         epoch: b.epoch,
         state: b.state,
         actions: actions,
         destination:
           Map.put(Delivery.destination_snapshot(c.provider, b), "connection_id", c.id)
           |> Map.delete("physical_key")
       }}
    else
      nil -> {:error, :unbound_session}
      {:error, _} = error -> error
      _ -> {:error, :forbidden_or_stale}
    end
  end

  def perform_action(context, %{"action" => "send", "text" => _text} = action),
    do: Worker.run(fn -> perform_send(context, action) end)

  def perform_action(context, action), do: WebApp.Channels.Native.perform(context, action)

  defp perform_send(context, %{"text" => text} = action) do
    with :ok <- validate_context(context),
         %Binding{state: "active"} = b <- Repo.get_by(Binding, session_id: context.session_id),
         c <- Repo.get!(Connection, b.connection_id),
         {:ok, _token} <- Credentials.fetch(c),
         true <- c.agent_id == context.agent_id,
         true <- is_nil(action["destination"]) or action["destination"] == b.channel_key do
      key = action["request_key"] || Ecto.UUID.generate()

      source = %{
        key: "action:#{context.session_id}:#{key}",
        purpose: "action",
        expected_binding_epoch: b.epoch
      }

      case persist_delivery(source, b.id, text) do
        {:ok, d} -> {:ok, %{id: d.id, state: d.state}}
        error -> error
      end
    else
      _ -> {:error, :forbidden_or_stale}
    end
  end

  def answer_interaction(token, actor_route, answer) when is_binary(answer) do
    with {:ok, {c, event}} <- Worker.run(fn -> authorize_interaction(actor_route) end) do
      result =
        WebApp.Channels.Telegram.Client.request(c, "answerCallbackQuery", %{
          callback_query_id: token,
          text: String.slice(answer, 0, 200)
        })

      Worker.run(fn -> update(event, %{interaction_ack_state: interaction_outcome(result)}) end)

      case result do
        {:ok, true} -> {:ok, %{answered: true}}
        {:ok, _result} -> {:error, :invalid_provider_receipt}
        error -> error
      end
    end
  end

  def answer_interaction(_token, _actor_route, _answer), do: {:error, :unsupported_interaction}

  defp authorize_interaction(actor_route) do
    with %Connection{provider: "telegram", state: "connected", enabled: true} = c <-
           Repo.get(Connection, actor_route.connection_id),
         true <- c.epoch == actor_route.connection_epoch,
         {:ok, _token} <- Credentials.fetch(c),
         {:ok, event} <- reserve_interaction(c, actor_route) do
      {:ok, {c, event}}
    else
      _ -> {:error, :forbidden_or_unsupported_interaction}
    end
  end

  defp reserve_interaction(c, route) do
    case Repo.get_by(Event, connection_id: c.id, event_key: route.event_key) do
      %Event{interaction_ack_state: nil, connection_epoch: epoch, payload: payload} = e
      when epoch == c.epoch ->
        b = Repo.get!(Binding, e.binding_id)

        if payload["kind"] == "interaction" and payload["actor_key"] == route.actor_key and
             payload["channel_key"] == route.channel_key and e.binding_epoch == b.epoch and
             b.state == "active" do
          update(e, %{interaction_ack_state: "sending"})
        else
          {:error, :invalid_interaction_route}
        end

      _ ->
        {:error, :interaction_missing_or_already_attempted}
    end
  end

  defp interaction_outcome({:ok, true}), do: "answered"
  defp interaction_outcome({:error, {state, _reason}}), do: to_string(state)
  defp interaction_outcome(_result), do: "uncertain"

  defp validate_context(context) do
    runtime = Application.get_env(:web_app, :channels_runtime, WebApp.Sessions)

    case runtime.peer_context(context.session_id) do
      {:ok, %{agent_id: agent_id, generation: generation}}
      when agent_id == context.agent_id and generation == context.generation and
             not is_nil(generation) ->
        :ok

      _ ->
        {:error, :forbidden_or_stale}
    end
  catch
    :exit, _reason -> {:error, :session_unavailable}
  end

  defp fetch_record(schema, id) do
    case Ecto.Type.cast(:integer, id) do
      {:ok, id} when is_integer(id) and id > 0 -> Repo.get(schema, id)
      _ -> nil
    end
  end

  @doc false
  def update(record, attrs), do: record |> Ecto.Changeset.change(attrs) |> Repo.update()
  defp stringify(map), do: map |> Jason.encode!() |> Jason.decode!()
end
