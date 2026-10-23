defmodule WebApp.Sessions.Store do
  import Ecto.Query

  alias WebApp.Data.Repo
  alias WebApp.Sessions.{Session, Workspace}

  def list,
    do:
      Repo.all(from(session in Session, order_by: [desc: session.updated_at]))
      |> Enum.map(&to_metadata/1)

  def list_for_agent(agent_id, options \\ []) do
    query = from(s in Session)

    query =
      if is_nil(agent_id),
        do: where(query, [s], is_nil(s.agent_id)),
        else: where(query, [s], s.agent_id == ^agent_id)

    query =
      if Keyword.get(options, :archived, false),
        do: where(query, [s], not is_nil(s.archived_at)),
        else: where(query, [s], is_nil(s.archived_at))

    search = options |> Keyword.get(:search, "") |> String.trim() |> String.downcase()
    query = where(query, [s], fragment("instr(lower(?), ?) > 0", s.name, ^search))
    limit = options |> Keyword.get(:limit, 50) |> max(1) |> min(100)
    offset = options |> Keyword.get(:offset, 0) |> max(0)

    Repo.all(
      from(s in query,
        order_by: [
          desc: fragment("? IS NOT NULL", s.pinned_at),
          desc: s.pinned_at,
          desc: fragment("coalesce(?, ?)", s.last_activity_at, s.inserted_at),
          desc: s.id
        ],
        limit: ^limit,
        offset: ^offset
      )
    )
    |> Enum.map(&to_metadata/1)
  end

  def update_metadata(id, attributes) do
    case Repo.get(Session, id) do
      nil ->
        {:error, :not_found}

      session ->
        session
        |> Ecto.Changeset.cast(attributes, [:name, :pinned_at, :archived_at, :last_read_at])
        |> Ecto.Changeset.validate_required([:name])
        |> Repo.update()
        |> result()
        |> tap(fn
          {:ok, _metadata} -> notify_sessions_changed()
          _error -> :ok
        end)
    end
  end

  def mark_read(id), do: update_metadata(id, %{last_read_at: DateTime.utc_now()})

  def get(id), do: Repo.get(Session, id) |> to_metadata()
  def exists?, do: Repo.exists?(Session)

  def validate_metadata(metadata) do
    with true <- valid_id?(metadata["id"]),
         {:ok, project} <- metadata_project(metadata),
         {:ok, session_file} <-
           validate_session_file(metadata["session_file"], metadata["source"]) do
      {:ok, metadata |> Map.put("project", project) |> Map.put("session_file", session_file)}
    else
      {:error, reason} when is_binary(reason) -> {:error, reason}
      _ -> {:error, "Invalid session metadata"}
    end
  rescue
    error in [ArgumentError, File.Error] -> {:error, Exception.message(error)}
  end

  def config_root! do
    path = Application.fetch_env!(:web_app, :automation_storage_path) |> Path.expand()
    File.mkdir_p!(path)

    case Workspace.canonical(path) do
      {:ok, root} -> root
      {:error, reason} -> raise File.Error, reason: reason, action: "resolve", path: path
    end
  end

  defp metadata_project(%{"source" => "general", "relative_project" => ".", "project" => stored}) do
    root = config_root!()
    if stored == root, do: {:ok, root}, else: {:error, :invalid_project}
  end

  defp metadata_project(%{"source" => "general"}), do: {:error, :invalid_project}

  defp metadata_project(%{
         "source" => "automation",
         "relative_project" => ".",
         "project" => stored
       }) do
    root = config_root!()
    if stored == root, do: {:ok, root}, else: workspace_project(".", stored)
  end

  defp metadata_project(%{"relative_project" => relative, "project" => stored})
       when is_binary(relative), do: workspace_project(relative, stored)

  defp metadata_project(_metadata), do: {:error, :invalid_project}

  defp workspace_project(relative, stored)
       when is_binary(relative) do
    project = Workspace.resolve(relative)
    if stored == project, do: {:ok, project}, else: {:error, :invalid_project}
  end

  def create(attributes) do
    %Session{}
    |> Session.changeset(attributes)
    |> Repo.insert()
    |> result()
  end

  def register(attributes) do
    with {:ok, project, relative} <- registration_project(attributes["relative_project"]),
         {:ok, session_file} <- registration_session_file(attributes["session_file"]),
         :ok <- registration_allowed(session_file) do
      upsert_registered(%{
        name: registration_name(attributes["name"], project),
        project_path: project,
        relative_project: relative,
        session_file: session_file,
        pi_session_id: attributes["pi_session_id"]
      })
    end
  end

  def update(id, attributes) do
    with %Session{} = session <- Repo.get(Session, id),
         {:ok, session} <- session |> Session.changeset(attributes) |> Repo.update() do
      {:ok, to_metadata(session)}
    else
      nil -> {:error, :not_found}
      {:error, changeset} -> {:error, changeset}
    end
  end

  def delete(id) do
    case Repo.get(Session, id) do
      nil ->
        {:error, :not_found}

      session ->
        Repo.delete(session)
        |> case do
          {:ok, _session} -> :ok
          {:error, changeset} -> {:error, changeset}
        end
    end
  end

  def mark_interrupted do
    from(session in Session,
      where:
        session.status in ["starting", "working", "waiting_for_input", "retrying", "compacting"]
    )
    |> Repo.update_all(set: [status: "interrupted", updated_at: DateTime.utc_now()])
  end

  def validate_session_file(path), do: validate_session_file(path, "web")
  def validate_session_file(nil, _source), do: {:ok, nil}

  def validate_session_file(path, source) when is_binary(path) do
    root = Application.fetch_env!(:web_app, :session_dir) |> Path.expand()

    allowed =
      session_path_allowed?(path, root) or
        (source == "automation" and
           session_path_allowed?(path, Path.join(config_root!(), "sessions/automations")))

    cond do
      !allowed ->
        {:error, "Invalid session path"}

      File.exists?(path) and !File.regular?(path) ->
        {:error, "Invalid session path"}

      File.exists?(path) ->
        {:ok, path}

      true ->
        {:error, "Session file not found"}
    end
  end

  def validate_session_file(_path, _source), do: {:error, "Invalid session path"}

  defp registration_allowed(file) do
    case Repo.get_by(Session, session_file: file) do
      %Session{agent_id: id} when not is_nil(id) ->
        {:error, "Agent session cannot be externally registered"}

      _session ->
        :ok
    end
  end

  defp registration_project(relative) when is_binary(relative) do
    project = Workspace.resolve(relative)
    {:ok, project, Path.relative_to(project, Workspace.root())}
  rescue
    _error in [ArgumentError, File.Error] -> {:error, "Invalid project"}
  end

  defp registration_project(_relative), do: {:error, "Invalid project"}

  defp registration_session_file(path) do
    case validate_session_file(path) do
      {:ok, file} when is_binary(file) -> {:ok, file}
      {:ok, nil} -> {:error, "Session file not found"}
      {:error, message} -> {:error, message}
    end
  end

  defp registration_name(name, project) when is_binary(name) do
    case String.trim(name) do
      "" -> Path.basename(project)
      trimmed -> trimmed
    end
  end

  defp registration_name(_name, project), do: Path.basename(project)

  defp upsert_registered(attributes) do
    attributes =
      attributes
      |> Map.put(:id, registration_id())
      |> Map.put(:source, "extension")
      |> Map.put(:status, "stopped")

    %Session{}
    |> Session.changeset(attributes)
    |> Repo.insert(
      on_conflict:
        from(s in Session,
          where: is_nil(s.agent_id),
          update: [
            set: [
              name: ^attributes.name,
              project_path: ^attributes.project_path,
              relative_project: ^attributes.relative_project,
              pi_session_id: ^attributes.pi_session_id,
              source: ^attributes.source,
              status: ^attributes.status,
              updated_at: ^DateTime.utc_now()
            ]
          ]
        ),
      conflict_target: :session_file
    )
    |> case do
      {:ok, _session} ->
        case Repo.get_by!(Session, session_file: attributes.session_file) do
          %Session{agent_id: nil} = session -> {:ok, to_metadata(session)}
          _session -> {:error, "Agent session cannot be externally registered"}
        end

      {:error, changeset} ->
        {:error, changeset}
    end
    |> tap(fn
      {:ok, _session} -> notify_sessions_changed()
      {:error, _reason} -> :ok
    end)
  end

  defp registration_id, do: Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)

  defp notify_sessions_changed,
    do: Phoenix.PubSub.broadcast(WebApp.PubSub, "remote_sessions", :changed)

  defp valid_id?(id), do: is_binary(id) and Regex.match?(~r/\A[A-Za-z0-9_-]{12}\z/, id)

  defp session_path_allowed?(path, root),
    do:
      with(
        {:ok, canonical_root} <- canonical(root),
        {:ok, canonical_path} <- canonical(path),
        do: String.starts_with?(canonical_path, canonical_root <> "/"),
        else: (_ -> false)
      )

  defp canonical(path) do
    target = if File.exists?(path), do: path, else: Path.dirname(path)

    case System.cmd("readlink", ["-f", "--", target], stderr_to_stdout: true) do
      {canonical, 0} ->
        canonical = String.trim(canonical)

        {:ok,
         if(File.exists?(path), do: canonical, else: Path.join(canonical, Path.basename(path)))}

      {_error, _status} ->
        :error
    end
  end

  defp result({:ok, session}), do: {:ok, to_metadata(session)}
  defp result({:error, changeset}), do: {:error, changeset}
  defp iso8601(nil), do: nil
  defp iso8601(datetime), do: DateTime.to_iso8601(datetime)
  defp to_metadata(nil), do: nil

  defp to_metadata(session) do
    %{
      "id" => session.id,
      "name" => session.name,
      "project" => session.project_path,
      "relative_project" => session.relative_project,
      "session_file" => session.session_file,
      "pi_session_id" => session.pi_session_id,
      "source" => session.source,
      "status" => session.status,
      "agent_id" => session.agent_id,
      "pinned_at" => iso8601(session.pinned_at),
      "archived_at" => iso8601(session.archived_at),
      "last_read_at" => iso8601(session.last_read_at),
      "last_activity_at" => iso8601(session.last_activity_at),
      "created_at" => DateTime.to_iso8601(session.inserted_at),
      "updated_at" => DateTime.to_iso8601(session.updated_at)
    }
  end
end
