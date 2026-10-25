defmodule WebApp.Coordination do
  @moduledoc "Durable direct assignments. Receipts acknowledge admission, not task completion."
  use Boundary,
    top_level?: true,
    deps: [WebApp.Data, WebApp.Agents, WebApp.Sessions],
    exports: []

  import Ecto.Query
  alias WebApp.{Agents, Sessions}
  alias WebApp.Coordination.{Message, Worker}
  alias WebApp.Data.Repo

  def child_specs, do: [Worker]

  def coordinate(source, params),
    do: GenServer.call(Worker, {:coordinate, source, params}, 60_000)

  def list_bots(source) do
    with {:ok, context} <- peer_context(source) do
      sessions = Sessions.list()

      bots =
        Agents.list()
        |> Enum.reject(&(&1.id == context.agent_id))
        |> Enum.map(
          &%{
            "id" => to_string(&1.id),
            "name" => &1.name,
            "model" => &1.model,
            "team" => nil,
            "status" => bot_status(&1.id, sessions)
          }
        )

      {:ok, %{"bots" => bots}}
    end
  end

  def status(source, params) when is_map(params) do
    with {:ok, _} <- peer_context(source),
         :ok <- status_options(params) do
      query =
        from(a in Message,
          where: a.source_session_id == ^source and not is_nil(a.parent_id),
          order_by: [asc: a.inserted_at, asc: a.id]
        )

      query =
        case Map.get(params, "id") do
          nil -> where(query, [a], a.status in ["queued", "running", "waiting"])
          id when is_binary(id) -> where(query, [a], a.id == ^id)
          _ -> where(query, [a], false)
        end

      {:ok, %{"assignments" => Enum.map(Repo.all(query), &receipt/1)}}
    end
  end

  def list_threads(source) do
    with {:ok, context} <- peer_context(source) do
      own =
        Sessions.list_for_agent(context.agent_id)
        |> Enum.map(&Map.take(&1, ["id", "name", "agent_id", "status"]))

      opened =
        Repo.all(
          from(a in Message,
            where: a.source_session_id == ^source and not is_nil(a.session_id),
            select: a.session_id
          )
        )

      threads =
        Enum.map(opened, &Sessions.get/1)
        |> Enum.reject(&is_nil/1)
        |> Enum.map(&Map.take(&1, ["id", "name", "agent_id", "status"]))

      rows =
        Repo.all(
          from(a in Message, where: a.source_session_id == ^source and not is_nil(a.parent_id))
        )

      threads = Enum.uniq_by(own ++ threads, & &1["id"])

      threads =
        Enum.map(threads, fn thread ->
          assignments =
            rows |> Enum.filter(&(&1.session_id == thread["id"])) |> Enum.map(&receipt/1)

          Map.put(thread, "assignments", assignments)
        end)

      {:ok, %{"threads" => threads}}
    end
  end

  # shortcut: thread IDs appear after dispatch; reserve sessions at admission for immediate links.
  def receipt(a),
    do: %{
      "requestId" => a.id,
      "outcome" => a.status,
      "threadId" => a.session_id,
      "botId" => to_string(a.recipient_id),
      "parentId" => a.parent_id,
      "result" => a.result
    }

  def validate(params) when is_map(params) do
    with :ok <- validate_fields(params),
         :ok <- validate_text(params),
         :ok <- validate_modes(params) do
      {:ok, params}
    end
  end

  def validate(_), do: {:error, "Expected an object"}

  defp validate_fields(params) do
    allowed = ~w(bot_ids message reason rework thread in_my_folder reply consult done_when)

    cond do
      Enum.any?(Map.keys(params), &(&1 not in allowed)) ->
        {:error, "Unsupported coordination option (rooms, teams and approvals are unavailable)"}

      not is_list(params["bot_ids"]) or length(params["bot_ids"]) not in 1..4 ->
        {:error, "bot_ids must contain 1–4 targets"}

      true ->
        :ok
    end
  end

  defp validate_text(params) do
    cond do
      not message_text?(params["message"]) ->
        {:error, "message must contain 1–4000 characters"}

      not optional_text?(params, "reason", 200) or not optional_text?(params, "done_when", 1000) ->
        {:error, "Invalid reason or done_when"}

      true ->
        :ok
    end
  end

  defp validate_modes(params) do
    cond do
      Map.get(params, "thread", "standing") not in ["standing", "new"] ->
        {:error, "Invalid thread"}

      Map.get(params, "reply", "resume") not in ["resume", "none"] ->
        {:error, "Invalid reply"}

      Enum.any?(
        ~w(rework consult in_my_folder),
        &(Map.get(params, &1, false) not in [true, false])
      ) ->
        {:error, "Invalid boolean option"}

      params["in_my_folder"] == true ->
        {:error, "in_my_folder is unsupported; all agents use the configured shared workspace"}

      true ->
        :ok
    end
  end

  defp status_options(params) do
    cond do
      Enum.any?(Map.keys(params), &(&1 not in ~w(id wait_ms))) ->
        {:error, "Unsupported status option"}

      Map.get(params, "wait_ms", 0) not in [0, "0"] ->
        {:error, "External-runtime long polling is unsupported"}

      Map.has_key?(params, "id") && not is_binary(params["id"]) ->
        {:error, "id must be an assignment requestId"}

      true ->
        :ok
    end
  end

  defp peer_context(source) do
    with {:ok, context} <- Sessions.peer_context(source) do
      case Agents.get(context.agent_id) do
        %{archived_at: nil} -> {:ok, context}
        _ -> {:error, "Source bot missing or archived"}
      end
    end
  end

  defp bot_status(id, sessions) do
    busy =
      sessions
      |> Enum.filter(&(&1["agent_id"] == id))
      |> Enum.any?(fn session ->
        case Sessions.peer_context(session["id"]) do
          {:ok, %{status: status}} ->
            status in [:starting, :working, :waiting_for_input, :retrying, :compacting]

          {:error, _reason} ->
            false
        end
      end)

    if busy, do: "busy", else: "idle"
  end

  defp message_text?(value) when is_binary(value),
    do: text_length(value) in 1..4000 and String.trim(value) != ""

  defp message_text?(_value), do: false

  defp optional_text?(params, key, max) do
    case Map.fetch(params, key) do
      :error -> true
      {:ok, value} when is_binary(value) -> text_length(value) <= max
      {:ok, _value} -> false
    end
  end

  defp text_length(value), do: value |> String.codepoints() |> length()
end
