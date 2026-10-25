defmodule WebApp.CoordinationCase do
  use ExUnit.CaseTemplate
  import Ecto.Query
  alias WebApp.{Agents, Sessions}
  alias WebApp.Coordination.{Message, Worker}
  alias WebApp.Data.Repo

  using do
    quote do
      import Ecto.Query
      import WebApp.CoordinationCase
      alias WebApp.{Agents, Coordination, Sessions}
      alias WebApp.Coordination.{Delivery, Message, Worker}
      alias WebApp.Data.Repo
    end
  end

  setup do
    :sys.replace_state(WebApp.Sessions.Registry, &%{&1 | creation_times: []})
    root = Path.join(System.tmp_dir!(), "coordination#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    executable = Path.join(root, "pi")
    File.cp!(Path.expand("../fixtures/coordination_pi.py", __DIR__), executable)
    File.chmod!(executable, 0o755)
    old_path = System.fetch_env!("PATH")
    old_storage = Application.fetch_env!(:web_app, :automation_storage_path)
    old_sessions = Application.fetch_env!(:web_app, :session_dir)
    System.put_env("PATH", "#{root}:#{old_path}")
    Application.put_env(:web_app, :automation_storage_path, root)
    Application.put_env(:web_app, :session_dir, root)
    {:ok, sender} = Agents.create(%{name: "Sender#{System.unique_integer([:positive])}"})
    {:ok, recipient} = Agents.create(%{name: "Recipient#{System.unique_integer([:positive])}"})
    {:ok, source} = Sessions.create_general(%{agent_id: sender.id})
    Sessions.subscribe_agent(source)
    Sessions.command(source, %{"type" => "prompt", "message" => "hold"})
    assert_receive {:agent_update, ^source, _, {:event, %{"type" => "agent_start"}}}

    on_exit(fn ->
      unless Process.whereis(Worker), do: Supervisor.restart_child(WebApp.Supervisor, Worker)
      :sys.get_state(Worker)
      Repo.delete_all(from(m in Message, where: m.recipient_id in ^[sender.id, recipient.id]))

      for bot <- [sender, recipient] do
        for session <- Sessions.list_for_agent(bot.id) do
          Sessions.stop(session["id"])
          Sessions.delete(session["id"])
        end

        Repo.delete!(bot)
      end

      System.put_env("PATH", old_path)
      Application.put_env(:web_app, :automation_storage_path, old_storage)
      Application.put_env(:web_app, :session_dir, old_sessions)
      File.rm_rf!(root)
      :sys.replace_state(WebApp.Sessions.Registry, &%{&1 | creation_times: []})
    end)

    %{source: source, sender: sender, recipient: recipient, root: root}
  end

  def await_status(id, status), do: await_field(id, :status, status)
  def await_completed(id), do: await_status(id, "completed")
  def await_running(id), do: await_field(id, :started, true)
  def await_delivery(id, status), do: await_field(id, :delivery_status, status)

  defp await_field(id, field, expected, attempts \\ 100)

  defp await_field(id, field, expected, 0),
    do: flunk("#{field} did not reach #{inspect(expected)}: #{inspect(Repo.get!(Message, id))}")

  defp await_field(id, field, expected, attempts) do
    if Map.fetch!(Repo.get!(Message, id), field) == expected do
      :ok
    else
      receive do
      after
        50 -> await_field(id, field, expected, attempts - 1)
      end
    end
  end

  def commands(c) do
    Path.join(c.root, "commands")
    |> File.read!()
    |> String.split("\n", trim: true)
    |> Enum.map(&Jason.decode!/1)
  end

  def result_prompts(c) do
    Enum.filter(
      commands(c),
      &String.contains?(Map.get(&1, "message", ""), "Harness coordination result")
    )
  end

  def recovery_root(c) do
    Repo.insert!(%Message{
      id: Ecto.UUID.generate(),
      source_session_id: c.source,
      recipient_id: c.sender.id,
      generation: "recovery",
      message: "",
      status: "running",
      delivery_status: "disabled"
    })
  end

  def recovery_leaf(c, parent_id, attrs \\ []) do
    %Message{
      id: Ecto.UUID.generate(),
      parent_id: parent_id,
      source_session_id: c.source,
      recipient_id: c.recipient.id,
      generation: "recovery",
      message: "Recovered leaf",
      status: "running",
      thread_mode: "standing",
      delivery_status: "disabled"
    }
    |> Ecto.Changeset.change(attrs)
    |> Repo.insert!()
  end
end
