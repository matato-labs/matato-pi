defmodule WebApp.Sessions.Transcript do
  alias WebApp.Sessions.{Agent, State, Store}

  @max_history_bytes 33_554_432

  def read_view(id) do
    case Store.get(id) do
      nil -> {:error, "Conversation not found"}
      metadata -> read_existing(metadata)
    end
  end

  defp read_existing(metadata) do
    if Agent.whereis(metadata["id"]) do
      {:ok, Agent.snapshot_with_sequence(metadata["id"])}
    else
      with {:ok, metadata} <- Store.validate_metadata(metadata),
           {:ok, view} <- saved_history(metadata) do
        {:ok, %{sequence: 0, view: view}}
      end
    end
  catch
    :exit, _reason -> {:error, "Conversation disconnected. Reload to read its saved history."}
  end

  defp saved_history(%{"session_file" => nil}) do
    {:ok, %{State.new() | status: :stopped}}
  end

  defp saved_history(metadata) do
    path = metadata["session_file"]

    with {:ok, %{size: size}} when size <= @max_history_bytes <- File.stat(path),
         {:ok, body} <- File.read(path),
         {:ok, entries} <- decode_entries(body),
         {:ok, header, entries} <- session_entries(entries, metadata["pi_session_id"]),
         {:ok, branch} <- saved_branch(entries, header["version"] || 1) do
      messages = Enum.flat_map(branch, &entry_messages/1)

      interrupted? =
        metadata["status"] in ~w(starting working waiting_for_input retrying compacting interrupted)

      view = State.new(interrupted: interrupted?) |> State.hydrate(%{"messages" => messages})

      {:ok,
       %{
         view
         | status: if(interrupted?, do: :interrupted, else: :stopped),
           session_file: path,
           session_id: header["id"]
       }
       |> restore_model(branch)}
    else
      _reason ->
        {:error, "Saved transcript is unavailable or invalid. Restore the file before resuming."}
    end
  end

  defp decode_entries(body) do
    body
    |> String.split("\n", trim: true)
    |> Enum.reduce_while({:ok, []}, fn line, {:ok, entries} ->
      case Jason.decode(line) do
        {:ok, entry} when is_map(entry) -> {:cont, {:ok, [entry | entries]}}
        _result -> {:halt, {:error, :invalid_jsonl}}
      end
    end)
    |> case do
      {:ok, entries} -> {:ok, Enum.reverse(entries)}
      error -> error
    end
  end

  defp session_entries([%{"type" => "session", "id" => id} = header | entries], expected_id)
       when is_binary(id) do
    if (is_nil(expected_id) or id == expected_id) and header["version"] in [nil, 1, 2, 3],
      do: {:ok, header, entries},
      else: {:error, :identity_mismatch}
  end

  defp session_entries(_entries, _expected_id), do: {:error, :missing_header}

  defp saved_branch(entries, 1), do: {:ok, entries}
  defp saved_branch([], _version), do: {:ok, []}

  defp saved_branch(entries, _version) do
    by_id = Map.new(entries, &{&1["id"], &1})

    if Map.has_key?(by_id, nil) or map_size(by_id) != length(entries) do
      {:error, :invalid_tree}
    else
      # shortcut: offline reads use the last persisted leaf; resume Pi for unsaved tree navigation.
      walk_branch(List.last(entries)["id"], by_id, MapSet.new(), [])
    end
  end

  defp walk_branch(nil, _entries, _seen, branch), do: {:ok, branch}

  defp walk_branch(id, entries, seen, branch) do
    case Map.fetch(entries, id) do
      {:ok, entry} ->
        if MapSet.member?(seen, id),
          do: {:error, :cyclic_tree},
          else: walk_branch(entry["parentId"], entries, MapSet.put(seen, id), [entry | branch])

      :error ->
        {:error, :missing_parent}
    end
  end

  defp entry_messages(%{"type" => "message", "message" => message}) when is_map(message),
    do: [message]

  defp entry_messages(_entry), do: []

  defp restore_model(view, entries) do
    Enum.reduce(entries, view, fn
      %{"type" => "model_change", "provider" => provider, "modelId" => model}, view ->
        %{view | model: %{"provider" => provider, "id" => model}}

      %{"type" => "thinking_level_change", "thinkingLevel" => level}, view ->
        %{view | thinking_level: level}

      _entry, view ->
        view
    end)
  end

  def load(%{"source" => "automation", "session_file" => path, "status" => status})
      when is_binary(path) do
    with :ok <- validate_path(path),
         {:ok, body} <- File.read(path) do
      messages =
        body
        |> String.split("\n", trim: true)
        |> Enum.flat_map(&message/1)

      state = State.new() |> State.hydrate(%{"messages" => messages})
      {:ok, %{state | status: status(status)}}
    else
      _reason -> {:error, :unavailable}
    end
  end

  def load(_metadata), do: {:error, :unavailable}

  defp message(line) do
    case Jason.decode(line) do
      {:ok, %{"type" => "message", "message" => message}} -> [message]
      _result -> []
    end
  end

  defp validate_path(path) do
    root = Path.join(Application.fetch_env!(:web_app, :automation_storage_path), "sessions")

    with {:ok, canonical_root} <- canonical(root),
         {:ok, canonical_path} <- canonical(path),
         true <- String.starts_with?(canonical_path, canonical_root <> "/"),
         true <- File.regular?(canonical_path) do
      :ok
    else
      _reason -> {:error, :invalid_path}
    end
  end

  defp canonical(path) do
    case System.cmd("readlink", ["-f", "--", path], stderr_to_stdout: true) do
      {canonical, 0} -> {:ok, String.trim(canonical)}
      {_error, _status} -> :error
    end
  end

  defp status("starting"), do: :starting
  defp status("working"), do: :working
  defp status("waiting_for_input"), do: :waiting_for_input
  defp status("retrying"), do: :retrying
  defp status("compacting"), do: :compacting
  defp status("settled"), do: :settled
  defp status("failed"), do: :failed
  defp status("interrupted"), do: :interrupted
  defp status("stopped"), do: :stopped
  defp status(_status), do: :failed
end
