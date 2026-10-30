defmodule WebApp.Sessions.Turns do
  @moduledoc false
  import Ecto.Query
  alias WebApp.Data.Repo
  alias WebApp.Sessions.{Agent, Store, Turn}

  @admitted ~w(dispatching running waiting uncertain)
  @unfinished ~w(queued dispatching running waiting uncertain)

  def enqueue(session, %{"message" => message} = input, %{key: key, kind: kind})
      when is_binary(message) and is_binary(key) and is_binary(kind) do
    with :ok <- validate(input, %{key: key, kind: kind}),
         metadata when not is_nil(metadata) <- Store.get(session) do
      insert(session, input, key, kind)
    else
      nil -> {:error, "Session not found"}
      error -> error
    end
  end

  def enqueue(_session, _input, _source), do: {:error, "Invalid turn input or source"}

  def validate(input, %{key: key, kind: kind}) when is_binary(key) and is_binary(kind) do
    with %{"message" => message} when is_binary(message) <- input,
         :ok <- validate_input(input, message) do
      validate_source(key, kind)
    else
      {:error, _} = error -> error
      _ -> {:error, "Invalid turn input"}
    end
  end

  def validate(_input, _source), do: {:error, "Invalid turn source"}

  defp validate_source(key, kind) do
    if key == "" or kind == "", do: {:error, "Empty turn source"}, else: :ok
  end

  defp validate_input(input, message) do
    cond do
      byte_size(message) > 100_000 ->
        {:error, "Prompt exceeds 100 KB"}

      Map.keys(input) -- ["message", "images"] != [] ->
        {:error, "Unsupported turn input"}

      String.trim(message) == "" and Map.get(input, "images", []) == [] ->
        {:error, "Empty turn input"}

      true ->
        validate_images(Map.get(input, "images", []))
    end
  end

  # Leaves room for the prompt and RPC envelope beneath the 16 MiB record budget.
  defp validate_images(images) when is_list(images) and length(images) <= 4 do
    with true <- Enum.all?(images, &valid_image?/1),
         true <- Enum.sum(Enum.map(images, &byte_size(&1["data"]))) <= 14_000_000,
         true <- Enum.all?(images, &match?({:ok, _}, Base.decode64(&1["data"]))) do
      :ok
    else
      _ -> {:error, "Invalid images or encoded image payload exceeds 14 MB"}
    end
  end

  defp validate_images(_images), do: {:error, "Expected at most four images"}

  defp valid_image?(%{"data" => data, "mimeType" => mime} = image)
       when is_binary(data) and byte_size(data) > 0 and
              mime in ["image/png", "image/jpeg", "image/gif", "image/webp"] do
    Map.keys(image) -- ["type", "data", "mimeType"] == [] and
      Map.get(image, "type", "image") == "image"
  end

  defp valid_image?(_image), do: false

  defp insert(session, input, key, kind) do
    turn = %Turn{
      id: Ecto.UUID.generate(),
      session_id: session,
      input: input,
      source_key: key,
      source_kind: kind,
      status: "queued"
    }

    with {:ok, _} <- Repo.insert(turn, on_conflict: :nothing, conflict_target: [:source_key]) do
      existing = Repo.get_by!(Turn, source_key: key)

      if existing.session_id == session and existing.input == input and
           existing.source_kind == kind,
         do: {:ok, receipt(existing)},
         else: {:error, "Turn source key already used for different input"}
    end
  end

  def status(id), do: Repo.get(Turn, id) |> receipt()
  def by_source(key), do: Repo.get_by(Turn, source_key: key) |> receipt()

  def latest(session) do
    Repo.one(
      from(t in Turn,
        where: t.session_id == ^session,
        order_by: [desc: t.inserted_at, desc: t.id],
        limit: 1
      )
    )
    |> receipt()
  end

  def admitted?(session),
    do: Repo.exists?(from(t in Turn, where: t.session_id == ^session and t.status in ^@admitted))

  def queued do
    Repo.all(
      from(t in Turn,
        where: t.status == "queued",
        order_by: [asc: t.inserted_at, asc: t.id]
      )
    )
  end

  # This runs in the existing Agent mailbox, before any bytes reach Pi.
  def claim(id) do
    # Reserve the writer before reading: a stale WAL snapshot cannot upgrade to a write.
    Repo.transaction(
      fn ->
        turn = Repo.get!(Turn, id)

        busy =
          Repo.exists?(
            from(t in Turn, where: t.session_id == ^turn.session_id and t.status in ^@admitted)
          )

        if turn.status != "queued" or busy, do: Repo.rollback(:busy)

        {count, _} =
          Repo.update_all(from(t in Turn, where: t.id == ^id and t.status == "queued"),
            set: [status: "dispatching", updated_at: DateTime.utc_now()]
          )

        if count != 1, do: Repo.rollback(:busy)
        turn
      end,
      mode: :immediate
    )
  rescue
    error in Exqlite.Error ->
      if error.statement == "BEGIN IMMEDIATE TRANSACTION" and
           error.message == "database is locked",
         do: {:error, :busy},
         else: reraise(error, __STACKTRACE__)
  end

  def change(nil, _attrs), do: :ok

  def change(id, attrs) do
    Repo.update_all(from(t in Turn, where: t.id == ^id and t.status in ^@admitted),
      set: Map.to_list(Map.put(attrs, :updated_at, DateTime.utc_now()))
    )

    :ok
  end

  def response(id, %{"success" => false} = response),
    do:
      change(id, %{
        status: "failed",
        response: response,
        error: response["error"] || "Pi rejected the command"
      })

  def response(id, response) do
    if get_in(response, ["data", "disposition"]) == "handled",
      do:
        change(id, %{
          status: "failed",
          response: response,
          error: "Prompt was handled without executing an agent turn"
        }),
      else: accepted(id, response)
  end

  defp accepted(id, response) do
    change(id, %{response: response})

    Repo.update_all(from(t in Turn, where: t.id == ^id and t.status == "dispatching"),
      set: [status: "waiting", updated_at: DateTime.utc_now()]
    )

    :ok
  end

  def event(nil, _event), do: :ok

  def event(id, %{"type" => "message_end", "message" => %{"role" => "assistant"} = message}),
    do: change(id, %{result: message})

  def event(id, %{"type" => "agent_start"}),
    do: change(id, %{status: "running", started_at: DateTime.utc_now()})

  def event(id, %{"type" => "extension_ui_request", "method" => method})
      when method in ["select", "confirm", "input", "editor"],
      do: change(id, %{status: "waiting"})

  def event(id, %{"type" => "agent_settled"}) do
    turn = Repo.get!(Turn, id)
    reason = if turn.result, do: turn.result["stopReason"]

    cond do
      is_nil(turn.result) ->
        change(id, %{status: "failed", error: "Turn ended without assistant output"})

      reason in ["error", "aborted", "length", "deferred"] ->
        change(id, %{status: "failed", error: turn.result["errorMessage"] || reason})

      true ->
        change(id, %{status: "completed", error: nil})
    end
  end

  def event(_id, _event), do: :ok

  def recover do
    for turn <- Repo.all(from(t in Turn, where: t.status in ~w(dispatching running waiting))) do
      if Agent.current_turn(turn.session_id) != turn.id,
        do:
          change(turn.id, %{
            status: "uncertain",
            error: "Runtime lost after admission; automatic replay disabled"
          })
    end

    :ok
  end

  def cancel(id) do
    case Repo.get(Turn, id) do
      nil ->
        {:error, "Turn not found"}

      %{status: "queued"} ->
        cancel_queued(id)

      %{status: status, session_id: session} when status in @admitted ->
        # Stop first: releasing the durable reservation must not overlap the old process.
        WebApp.Sessions.Registry.stop_turn(session)

        if Agent.whereis(session) do
          {:error, "Runtime could not be stopped; admission remains reserved"}
        else
          change(id, %{status: "cancelled", error: "Cancelled"})
          :ok
        end

      _ ->
        :ok
    end
  end

  defp cancel_queued(id) do
    {count, _} =
      Repo.update_all(from(t in Turn, where: t.id == ^id and t.status == "queued"),
        set: [status: "cancelled", error: "Cancelled", updated_at: DateTime.utc_now()]
      )

    if count == 1, do: :ok, else: cancel(id)
  end

  def fail_queued(id, error) do
    Repo.update_all(from(t in Turn, where: t.id == ^id and t.status == "queued"),
      set: [status: "failed", error: error, updated_at: DateTime.utc_now()]
    )

    :ok
  end

  def retry_rejected(id) do
    case Repo.get(Turn, id) do
      %{status: "failed", response: %{"success" => false}} ->
        Repo.update_all(from(t in Turn, where: t.id == ^id and t.status == "failed"),
          set: [status: "queued", error: nil, response: nil, updated_at: DateTime.utc_now()]
        )

        :ok

      _ ->
        {:error, "Only explicitly rejected turns may be retried"}
    end
  end

  def interrupt_session(session) do
    Repo.update_all(from(t in Turn, where: t.session_id == ^session and t.status in ^@admitted),
      set: [
        status: "uncertain",
        error: "Stopping runtime was not confirmed",
        updated_at: DateTime.utc_now()
      ]
    )

    Repo.update_all(from(t in Turn, where: t.session_id == ^session and t.status == "queued"),
      set: [status: "cancelled", error: "Session stopped", updated_at: DateTime.utc_now()]
    )

    :ok
  end

  def cancel_session(session) do
    Repo.update_all(from(t in Turn, where: t.session_id == ^session and t.status in ^@unfinished),
      set: [status: "cancelled", error: "Session stopped", updated_at: DateTime.utc_now()]
    )

    :ok
  end

  defp receipt(nil), do: nil

  defp receipt(turn) do
    %{
      "id" => turn.id,
      "session_id" => turn.session_id,
      "status" => turn.status,
      "started_at" => turn.started_at && DateTime.to_iso8601(turn.started_at),
      "result" => turn.result,
      "error" => turn.error,
      "response" => turn.response,
      "source_kind" => turn.source_kind,
      "inserted_at" => DateTime.to_iso8601(turn.inserted_at)
    }
  end
end
