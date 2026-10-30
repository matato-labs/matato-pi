defmodule WebApp.Channels.MediaOwnershipTest do
  use ExUnit.Case, async: false
  require Ecto.Query
  alias WebApp.Channels.{Binding, Connection, Event, Media, MediaWorker}
  alias WebApp.Data.Repo

  setup_all do
    {:ok, _} = Application.ensure_all_started(:ecto_sqlite3)
    {:ok, _} = Application.ensure_all_started(:req)

    if is_nil(Process.whereis(Repo)) do
      database =
        Path.join(System.tmp_dir!(), "mediaOwner#{System.unique_integer([:positive])}.db")

      start_supervised!({Repo, database: database})

      Ecto.Migrator.run(Repo, Application.app_dir(:web_app, "priv/repo/migrations"), :up,
        all: true
      )

      on_exit(fn -> for suffix <- ["", "-shm", "-wal"], do: File.rm(database <> suffix) end)
    end

    :ok
  end

  setup do
    if worker = Process.whereis(WebApp.Channels.Worker) do
      :ok = :sys.suspend(worker)
      :ok = Supervisor.terminate_child(WebApp.Supervisor, MediaWorker)

      on_exit(fn ->
        {:ok, _pid} = Supervisor.restart_child(WebApp.Supervisor, MediaWorker)
        :ok = :sys.resume(worker)
      end)
    end

    root = Path.join(System.tmp_dir!(), "mediaOwner#{System.unique_integer([:positive])}")
    ref = Path.basename(root)

    values = [
      channel_media_root: root,
      media_req_options: [plug: {Req.Test, __MODULE__}]
    ]

    previous = Map.new(values, fn {key, _value} -> {key, Application.get_env(:web_app, key)} end)
    for {key, value} <- values, do: Application.put_env(:web_app, key, value)
    Req.Test.set_req_test_to_shared()
    :ok = WebApp.Settings.put_secret(%{key: ref, value: "fake-token"})

    if is_nil(Process.whereis(WebApp.Channels.MediaSupervisor)),
      do: start_supervised!({Task.Supervisor, name: WebApp.Channels.MediaSupervisor})

    start_supervised!(MediaWorker)

    connection =
      Repo.insert!(%Connection{
        provider: "discord",
        label: ref,
        secret_ref: ref,
        mode: "gateway",
        enabled: true,
        state: "connected",
        epoch: 1,
        allowed_sender_ids: ["7"],
        allowed_destination_ids: ["9"]
      })

    binding =
      Repo.insert!(%Binding{connection_id: connection.id, channel_key: "9", scope_key: ref})

    event =
      Repo.insert!(%Event{
        connection_id: connection.id,
        binding_id: binding.id,
        event_key: ref,
        connection_epoch: 1,
        binding_epoch: binding.epoch,
        payload: %{
          "actor_key" => "7",
          "channel_key" => "9",
          "external_message_key" => "100",
          "text" => "",
          "metadata" => %{
            "attachments" => [
              %{
                "provider" => "discord",
                "id" => "50",
                "channel_id" => "9",
                "message_id" => "100",
                "url" => "https://cdn.discordapp.com/attachments/9/50/file"
              }
            ]
          }
        }
      })

    on_exit(fn ->
      Repo.delete_all(Ecto.Query.from(e in Event, where: e.connection_id == ^connection.id))
      Repo.delete!(binding)
      Repo.delete!(connection)
      WebApp.Settings.delete_secret(ref)
      File.rm_rf!(root)

      for {key, value} <- previous do
        if value,
          do: Application.put_env(:web_app, key, value),
          else: Application.delete_env(:web_app, key)
      end
    end)

    %{event: event, root: root, binding: binding}
  end

  test "registration precedes bytes, and rejection creates no file", %{root: root} do
    assert {:error, :rejected} =
             Media.admit_owned("private", fn id ->
               assert {:error, :invalid_artifact} = Media.read(id)
               send(self(), {:registered, id})
               {:error, :rejected}
             end)

    assert_receive {:registered, _id}
    assert File.ls!(root) == []
  end

  test "deadline kills a blocked download then reclaims earlier durable artifacts only",
       context do
    {task, id, foreign} = blocked_preparation(context.event)
    monitor = Process.monitor(task)
    %{jobs: jobs} = :sys.get_state(MediaWorker)
    [{ref, _job}] = Map.to_list(jobs)
    send(Process.whereis(MediaWorker), {:timeout, ref})
    MediaWorker.flush()
    assert_receive {:DOWN, ^monitor, :process, ^task, _reason}
    assert_failed_cleanup(context, id, foreign)
  end

  test "task death reclaims downloaded documents", context do
    {task, id, foreign} = blocked_preparation(context.event)
    monitor = Process.monitor(task)
    Process.exit(task, :kill)
    assert_receive {:DOWN, ^monitor, :process, ^task, :killed}
    MediaWorker.flush()
    assert_failed_cleanup(context, id, foreign)
  end

  test "owner restart kills its old preparation and recovers registered bytes", context do
    {task, id, foreign} = blocked_preparation(context.event)
    task_monitor = Process.monitor(task)
    owner = Process.whereis(MediaWorker)
    monitor = Process.monitor(owner)
    Process.exit(owner, :kill)
    assert_receive {:DOWN, ^monitor, :process, ^owner, :killed}
    stop_supervised!(MediaWorker)
    start_supervised!(MediaWorker)
    assert_receive {:DOWN, ^task_monitor, :process, ^task, _reason}
    assert_failed_cleanup(context, id, foreign)
  end

  test "a document candidate is not retained when a later attachment dies", context do
    event = context.event
    [file] = event.payload["metadata"]["attachments"]
    document = %{file | "id" => "49", "url" => "https://cdn.discordapp.com/attachments/9/49/doc"}
    payload = put_in(event.payload, ["metadata", "attachments"], [document, file])
    event = event |> Ecto.Changeset.change(payload: payload) |> Repo.update!()
    {task, _id, foreign} = blocked_preparation(event)
    artifacts = Repo.get!(Event, event.id).media_artifacts
    assert map_size(artifacts) == 2
    assert Enum.all?(artifacts, fn {_id, retained} -> retained == false end)
    monitor = Process.monitor(task)
    Process.exit(task, :kill)
    assert_receive {:DOWN, ^monitor, :process, ^task, :killed}
    MediaWorker.flush()
    assert Repo.get!(Event, event.id).media_artifacts == %{}
    assert File.ls!(context.root) == [foreign.id]
  end

  test "oversized download persists failure without prepared input or retained files", %{
    event: event,
    root: root
  } do
    Req.Test.stub(__MODULE__, fn conn ->
      Plug.Conn.send_resp(conn, 200, :binary.copy("x", 10_000_001))
    end)

    assert :ok = MediaWorker.prepare(event.id)
    MediaWorker.flush()
    failed = Repo.get!(Event, event.id)
    assert failed.state == "media_failed"
    assert failed.prepared_input == nil
    assert failed.media_artifacts == %{}
    assert is_nil(WebApp.Sessions.turn_by_source("channel:#{event.id}"))
    refute File.exists?(root)
  end

  test "persisted document stays linked to its event and binding across restart and enqueue clearing",
       context do
    Req.Test.stub(__MODULE__, fn conn -> Plug.Conn.send_resp(conn, 200, "%PDF-private") end)
    assert :ok = MediaWorker.prepare(context.event.id)
    MediaWorker.flush()
    event = Repo.get!(Event, context.event.id)
    assert event.state == "pending"
    assert event.binding_id == context.binding.id
    assert [{id, true}] = Map.to_list(event.media_artifacts)
    assert %{"message" => message} = event.prepared_input
    assert {:ok, path} = Media.local_path(id)
    assert message =~ Jason.encode!(path)
    assert File.read!(path) == "%PDF-private"
    assert Map.keys(event.prepared_input) == ["message"]
    event |> Ecto.Changeset.change(prepared_input: nil, state: "queued") |> Repo.update!()
    stop_supervised!(MediaWorker)
    start_supervised!(MediaWorker)
    assert {:ok, "%PDF-private", _info} = Media.read(id)
    assert Repo.get!(Event, event.id).media_artifacts == %{id => true}
  end

  defp blocked_preparation(event) do
    [first | _rest] = attachments = event.payload["metadata"]["attachments"]

    blocked = %{
      first
      | "id" => "51",
        "url" => "https://cdn.discordapp.com/attachments/9/51/blocked"
    }

    payload = put_in(event.payload, ["metadata", "attachments"], attachments ++ [blocked])
    event = event |> Ecto.Changeset.change(payload: payload) |> Repo.update!()
    owner = self()
    {:ok, foreign} = Media.admit("other owner's document")

    Repo.insert!(%Event{
      connection_id: event.connection_id,
      binding_id: event.binding_id,
      event_key: event.event_key <> ":foreign",
      connection_epoch: event.connection_epoch,
      binding_epoch: event.binding_epoch,
      payload: %{},
      state: "queued",
      prepared_input: %{"message" => "retained document #{foreign.id}"},
      media_artifacts: %{foreign.id => true}
    })

    Req.Test.stub(__MODULE__, &fake_request(&1, owner))

    assert :ok = MediaWorker.prepare(event.id)
    assert_receive {:download_blocked, task}, 2_000
    artifacts = Repo.get!(Event, event.id).media_artifacts
    assert Enum.all?(artifacts, fn {_id, retained} -> retained == false end)

    id =
      Enum.find_value(artifacts, fn {id, false} ->
        case Media.read(id) do
          {:ok, "private file", _info} -> id
          _document -> nil
        end
      end)

    assert id
    {task, id, foreign}
  end

  defp fake_request(%{request_path: "/attachments/9/51/blocked"} = conn, owner) do
    send(owner, {:download_blocked, self()})

    receive do
      :release -> Plug.Conn.send_resp(conn, 200, "later attachment")
    end
  end

  defp fake_request(conn, _owner) do
    body =
      if String.ends_with?(conn.request_path, "/doc"), do: "%PDF-document", else: "private file"

    Plug.Conn.send_resp(conn, 200, body)
  end

  defp assert_failed_cleanup(context, id, foreign) do
    event = Repo.get!(Event, context.event.id)
    assert event.state == "media_failed"
    assert event.media_artifacts == %{}
    assert event.prepared_input == nil
    assert {:error, :invalid_artifact} = Media.read(id)
    assert {:ok, "other owner's document", _info} = Media.read(foreign)
    assert File.ls!(context.root) == [foreign.id]
  end
end
