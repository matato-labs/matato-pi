defmodule WebApp.Channels.Native do
  @moduledoc "Binding-scoped Discord REST actions; mutations are admitted to the durable outbox."
  alias WebApp.Channels
  alias WebApp.Channels.{Binding, Connection}
  alias WebApp.Data.Repo

  @reads ~w(list_guilds server_info list_channels channel_info list_roles member_info search_members fetch_messages list_pins)
  @mutations ~w(edit react pin unpin delete_message create_thread add_role remove_role)
  @roles ~w(add_role remove_role)
  @guild_actions ~w(list_guilds server_info list_roles member_info search_members add_role remove_role)
  @fields %{
    "list_guilds" => [],
    "server_info" => [],
    "list_channels" => [],
    "channel_info" => [],
    "list_roles" => [],
    "member_info" => ~w(member_id),
    "search_members" => ~w(query limit),
    "fetch_messages" => ~w(limit before),
    "list_pins" => [],
    "edit" => ~w(external_message_key text),
    "react" => ~w(external_message_key emoji),
    "pin" => ~w(external_message_key),
    "unpin" => ~w(external_message_key),
    "delete_message" => ~w(external_message_key),
    "create_thread" => ~w(external_message_key name),
    "add_role" => ~w(member_id role_id),
    "remove_role" => ~w(member_id role_id)
  }

  def capabilities(%{provider: "discord"} = connection) do
    configured =
      case connection.config["native_actions"] do
        actions when is_list(actions) -> actions
        _ -> []
      end

    permitted =
      if role_policy?(connection),
        do: @reads ++ @mutations,
        else: (@reads ++ @mutations) -- @roles

    Enum.filter(permitted, &(&1 in configured))
  end

  def capabilities(_connection), do: []

  def capabilities(connection, %{guild_key: ""}),
    do: capabilities(connection) -- @guild_actions

  def capabilities(connection, _binding), do: capabilities(connection)

  def perform(
        %{session_id: _session, agent_id: _agent, generation: _generation} = context,
        action
      ) do
    with {:ok, %{binding_id: id, epoch: epoch}} <-
           Channels.perform_action(context, %{"action" => "status"}),
         %Binding{state: "active", session_id: session, epoch: ^epoch} = binding <-
           Repo.get(Binding, id),
         true <- session == context.session_id,
         %Connection{provider: "discord", state: "connected", enabled: true} = connection <-
           Repo.get(Connection, binding.connection_id),
         true <- connection.agent_id == context.agent_id,
         true <-
           binding.channel_key in connection.allowed_destination_ids and
             binding.scope_key in connection.allowed_sender_ids,
         :ok <- validate(connection, binding, action) do
      execute(context, connection, binding, action)
    else
      {:error, _} = error -> error
      _ -> {:error, :forbidden_or_stale}
    end
  end

  def perform(_context, _action), do: {:error, :unsupported_action}

  defp validate(connection, binding, %{"action" => action} = params) do
    with :ok <- active_connection(connection),
         :ok <- action_options(connection, binding, action, params),
         :ok <- destination(connection, binding, action),
         :ok <- parameters(action, params) do
      member_policy(connection, action, params)
    end
  end

  defp validate(_connection, _binding, _action), do: {:error, :unsupported_action}

  defp active_connection(%{provider: "discord", enabled: true, state: "connected"}), do: :ok
  defp active_connection(_connection), do: {:error, :inactive_binding}

  defp action_options(connection, binding, action, params) do
    keys = Map.keys(params) -- ["action", "request_key"]

    cond do
      action not in capabilities(connection, binding) -> {:error, :unsupported_action}
      keys -- Map.fetch!(@fields, action) != [] -> {:error, :unsupported_action_options}
      true -> :ok
    end
  end

  defp destination(connection, binding, action) do
    cond do
      binding.channel_key not in connection.allowed_destination_ids ->
        {:error, :invalid_destination}

      not snowflake?(channel(binding)) ->
        {:error, :invalid_destination}

      action in @guild_actions and not snowflake?(binding.guild_key) ->
        {:error, :invalid_destination}

      true ->
        :ok
    end
  end

  defp parameters(action, params) do
    if valid_params?(action, params), do: :ok, else: {:error, :invalid_action_parameters}
  end

  defp member_policy(connection, action, params) when action in @roles do
    if role_allowed?(connection, params["member_id"], params["role_id"]),
      do: :ok,
      else: {:error, :forbidden_role}
  end

  defp member_policy(connection, "member_info", params) do
    if params["member_id"] in connection.allowed_sender_ids,
      do: :ok,
      else: {:error, :forbidden_member}
  end

  defp member_policy(_connection, _action, _params), do: :ok

  defp execute(_context, connection, binding, %{"action" => action} = params)
       when action in @reads do
    {route, query} = read_route(binding, action, params)

    with {:ok, body} <- read(connection, route, query),
         true <- matching_member?(action, body, params["member_id"]),
         {:ok, data} <- project(action, body, binding, connection) do
      {:ok, %{action: action, data: data}}
    else
      false -> {:error, :invalid_provider_receipt}
      error -> error
    end
  end

  defp execute(
         context,
         _connection,
         binding,
         %{"action" => action, "request_key" => key} = params
       )
       when is_binary(key) and byte_size(key) in 1..200 do
    payload =
      params
      |> Map.drop(["action", "request_key"])
      |> Map.new(fn {key, value} -> {String.to_existing_atom(key), value} end)

    # The session scopes host tool-call IDs; repeating a call cannot admit a second mutation.
    source = %{key: "native:" <> context.session_id <> ":" <> key, purpose: "action"}

    case Channels.enqueue_operation(source, binding.id, action, payload) do
      {:ok, delivery} -> {:ok, Map.take(delivery, [:id, :state])}
      error -> error
    end
  end

  defp execute(_context, _connection, _binding, _params), do: {:error, :request_key_required}

  defp read_route(binding, action, _params) when action in ["list_guilds", "server_info"],
    do: {"/guilds/#{binding.guild_key}", []}

  defp read_route(binding, action, _params) when action in ["list_channels", "channel_info"],
    do: {"/channels/#{channel(binding)}", []}

  defp read_route(binding, "list_roles", _params),
    do: {"/guilds/#{binding.guild_key}/roles", []}

  defp read_route(binding, "member_info", params),
    do: {"/guilds/#{binding.guild_key}/members/#{params["member_id"]}", []}

  defp read_route(binding, "search_members", params),
    do:
      {"/guilds/#{binding.guild_key}/members/search",
       [query: params["query"], limit: params["limit"] || 20]}

  defp read_route(binding, "fetch_messages", params) do
    query =
      Enum.reject(
        [limit: params["limit"] || 20, before: params["before"]],
        fn {_, value} -> is_nil(value) end
      )

    {"/channels/#{channel(binding)}/messages", query}
  end

  defp read_route(binding, "list_pins", _params),
    do: {"/channels/#{channel(binding)}/pins", []}

  defp read(connection, route, query) do
    case http(connection, :get, route, params: query) do
      {:ok, %{status: 200, body: body}} ->
        {:ok, body}

      {:ok, %{status: status}} when status in [401, 403] ->
        {:error, :missing_access_or_permissions}

      _ ->
        {:error, :provider_read_failed}
    end
  end

  defp project(action, %{"id" => id} = body, binding, _connection)
       when action in ["list_guilds", "server_info"] do
    if id == binding.guild_key do
      data = Map.take(body, ~w(id name description member_count))
      {:ok, if(action == "list_guilds", do: [data], else: data)}
    else
      {:error, :invalid_provider_receipt}
    end
  end

  defp project(action, %{"id" => id} = body, binding, _connection)
       when action in ["list_channels", "channel_info"] do
    if id == channel(binding) and Map.get(body, "guild_id", "") == binding.guild_key do
      data = Map.take(body, ~w(id guild_id name type topic parent_id))
      {:ok, if(action == "list_channels", do: [data], else: data)}
    else
      {:error, :invalid_provider_receipt}
    end
  end

  defp project("member_info", %{"user" => %{"id" => id}} = body, _binding, connection) do
    if id in connection.allowed_sender_ids,
      do: {:ok, member(body)},
      else: {:error, :invalid_provider_receipt}
  end

  defp project(action, body, binding, connection) when is_list(body) do
    case action do
      "list_roles" ->
        project_list(body, 100, &role/1)

      "search_members" ->
        project_list(Enum.filter(body, &permitted_member?(&1, connection)), 50, &member/1)

      action when action in ["fetch_messages", "list_pins"] ->
        project_list(body, 50, &message(&1, channel(binding)))

      _ ->
        {:error, :invalid_provider_receipt}
    end
  end

  defp project(_action, _body, _binding, _connection), do: {:error, :invalid_provider_receipt}

  defp project_list(items, limit, mapper) do
    values = items |> Enum.take(limit) |> Enum.map(mapper)
    if Enum.any?(values, &is_nil/1), do: {:error, :invalid_provider_receipt}, else: {:ok, values}
  end

  defp matching_member?("member_info", %{"user" => %{"id" => id}}, id), do: true
  defp matching_member?("member_info", _body, _id), do: false
  defp matching_member?(_action, _body, _id), do: true

  defp permitted_member?(%{"user" => %{"id" => id}}, connection),
    do: id in connection.allowed_sender_ids

  defp permitted_member?(_member, _connection), do: false

  defp role(%{"id" => id, "name" => name} = role) when is_binary(id) and is_binary(name),
    do: Map.take(role, ~w(id name color position managed))

  defp role(_role), do: nil

  defp member(%{"user" => %{"id" => id} = user} = member) when is_binary(id),
    do:
      Map.put(
        Map.take(member, ~w(nick roles joined_at)),
        "user",
        Map.take(user, ~w(id username global_name bot))
      )

  defp member(_member), do: nil

  defp message(
         %{
           "id" => id,
           "channel_id" => channel,
           "content" => text,
           "author" => %{"id" => author_id} = author
         } = message,
         channel
       )
       when is_binary(id) and is_binary(text) and is_binary(author_id),
       do:
         message
         |> Map.take(~w(id channel_id content timestamp edited_timestamp pinned))
         |> Map.put("author", Map.take(author, ~w(id username global_name bot)))

  defp message(_message, _channel), do: nil

  @doc "Provider adapter for outbox operations not handled by Discord.Client."
  def send(connection, destination, operation, payload) do
    params =
      payload
      |> Map.new(fn {key, value} -> {to_string(key), value} end)
      |> Map.put("action", operation)

    case validate(connection, destination, params) do
      :ok -> dispatch(connection, destination, operation, payload)
      {:error, reason} -> {:error, {:rejected, reason}}
    end
  end

  defp dispatch(connection, destination, operation, payload) when operation in ["edit", "react"],
    do: WebApp.Channels.Discord.Client.send(connection, destination, operation, payload)

  defp dispatch(connection, destination, operation, payload) do
    with {:ok, method, route, options} <- mutation_route(destination, operation, payload),
         {:ok, response} <- http(connection, method, route, options) do
      mutation_response(response, operation, payload)
    end
  end

  defp mutation_route(destination, operation, payload) do
    base = "/channels/#{channel(destination)}"
    id = payload[:external_message_key]

    case operation do
      "pin" ->
        {:ok, :put, base <> "/pins/#{id}", []}

      "unpin" ->
        {:ok, :delete, base <> "/pins/#{id}", []}

      "delete_message" ->
        {:ok, :delete, base <> "/messages/#{id}", []}

      "create_thread" ->
        {:ok, :post, base <> "/messages/#{id}/threads",
         [json: %{name: payload.name, auto_archive_duration: 1440}]}

      action when action in @roles ->
        method = if action == "add_role", do: :put, else: :delete

        {:ok, method,
         "/guilds/#{destination.guild_key}/members/#{payload.member_id}/roles/#{payload.role_id}",
         []}

      _ ->
        {:error, :unsupported_action}
    end
  end

  defp mutation_response(%{status: 204}, operation, payload) when operation != "create_thread",
    do: {:ok, %{message_key: payload[:external_message_key] || payload[:member_id]}}

  defp mutation_response(%{status: status, body: %{"id" => id}}, "create_thread", _payload)
       when status in [200, 201] and is_binary(id) do
    if snowflake?(id),
      do: {:ok, %{message_key: id}},
      else: {:error, {:uncertain, :invalid_provider_receipt}}
  end

  defp mutation_response(%{status: 429, body: %{"retry_after" => delay}}, _operation, _payload)
       when is_number(delay) and delay >= 0,
       do: {:error, {:rate_limited, ceil(delay * 1000)}}

  defp mutation_response(%{status: status}, _operation, _payload) when status in 400..499,
    do: {:error, {:rejected, :missing_access_or_invalid_request}}

  defp mutation_response(_response, _operation, _payload),
    do: {:error, {:uncertain, :invalid_provider_receipt}}

  defp http(connection, method, route, options) do
    case WebApp.Channels.Credentials.fetch(connection) do
      {:ok, token} ->
        transport = Application.get_env(:web_app, :discord_native_req_options, [])

        options =
          Keyword.merge(
            transport,
            options ++
              [
                method: method,
                url: "https://discord.com/api/v10" <> route,
                headers: [{"authorization", "Bot " <> token}],
                retry: false,
                redirect: false,
                receive_timeout: 15_000,
                max_redirects: 0,
                max_retries: 0,
                decode_body: false,
                compressed: false,
                into: &bounded_body/2
              ]
          )

        case Req.request(options) do
          {:ok, response} -> decode_response(response)
          {:error, _reason} -> {:error, {:uncertain, :transport_failure}}
        end

      _ ->
        {:error, {:rejected, :credential_unavailable}}
    end
  end

  defp bounded_body({:data, data}, {request, response}) do
    body = (response.body || "") <> data

    if byte_size(body) <= 2_000_000,
      do: {:cont, {request, %{response | body: body}}},
      else: {:halt, {request, %{response | status: 413, body: ""}}}
  end

  defp decode_response(%{status: 204} = response), do: {:ok, response}

  defp decode_response(response) do
    case Jason.decode(response.body || "") do
      {:ok, body} -> {:ok, %{response | body: body}}
      _ -> {:error, {:uncertain, :invalid_provider_response}}
    end
  end

  defp valid_params?(action, params),
    do: resource_params?(action, params) and content_params?(action, params)

  defp resource_params?(action, params)
       when action in ~w(edit react pin unpin delete_message create_thread),
       do: snowflake?(params["external_message_key"])

  defp resource_params?(action, params) when action in @roles,
    do: snowflake?(params["member_id"]) and snowflake?(params["role_id"])

  defp resource_params?("member_info", params), do: snowflake?(params["member_id"])
  defp resource_params?(_action, _params), do: true

  defp content_params?("edit", params), do: text?(params["text"], 2000)
  defp content_params?("react", params), do: text?(params["emoji"], 128)
  defp content_params?("create_thread", params), do: text?(params["name"], 100)

  defp content_params?("search_members", params),
    do: text?(params["query"], 100) and limit?(params["limit"])

  defp content_params?("fetch_messages", params),
    do: limit?(params["limit"]) and (is_nil(params["before"]) or snowflake?(params["before"]))

  defp content_params?(_action, _params), do: true

  defp role_policy?(connection),
    do:
      policy_ids(connection, "native_role_ids") != [] and
        policy_ids(connection, "native_member_ids") != []

  defp role_allowed?(connection, member, role),
    do:
      role in policy_ids(connection, "native_role_ids") and
        member in policy_ids(connection, "native_member_ids") and
        member in connection.allowed_sender_ids

  defp policy_ids(connection, key) do
    case connection.config[key] do
      ids when is_list(ids) -> Enum.filter(ids, &snowflake?/1)
      _ -> []
    end
  end

  defp channel(binding),
    do: if(binding.thread_key in [nil, ""], do: binding.channel_key, else: binding.thread_key)

  defp snowflake?(value) when is_binary(value), do: Regex.match?(~r/\A[0-9]{1,20}\z/, value)
  defp snowflake?(_value), do: false
  defp text?(value, max) when is_binary(value), do: String.length(value) in 1..max
  defp text?(_value, _max), do: false
  defp limit?(nil), do: true
  defp limit?(value), do: is_integer(value) and value in 1..50
end
