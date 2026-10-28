defmodule WebApp.Sessions.ClaimConcurrencyTest do
  use ExUnit.Case, async: false

  alias WebApp.Data.Repo
  alias WebApp.Sessions.{Store, Turns}

  test "concurrent claims across pooled SQLite connections reserve one turn per session" do
    root = Path.join(System.tmp_dir!(), "claims#{System.unique_integer([:positive])}")
    File.mkdir_p!(root)
    on_exit(fn -> File.rm_rf!(root) end)

    database = Path.join(root, "claims.sqlite3")

    start_supervised!(
      {WebApp.MigrationRepo, database: database, pool_size: 1, journal_mode: :wal}
    )

    WebApp.MigrationRepo.query!("SELECT 1")
    assert :ok = stop_supervised(WebApp.MigrationRepo)

    repo =
      start_supervised!(
        {Repo,
         name: nil, database: database, pool_size: 5, journal_mode: :wal, busy_timeout: 5_000}
      )

    tasks = start_supervised!(Task.Supervisor)
    Repo.put_dynamic_repo(repo)

    migrations = [
      {20_260_411_000_000, WebApp.Repo.Migrations.CreatePersistenceTables},
      {20_260_717_000_000, WebApp.Repo.Migrations.CreateSessionTurns},
      {20_260_717_000_003, WebApp.Repo.Migrations.AddTurnStart}
    ]

    Ecto.Migrator.run(Repo, migrations, :up, all: true, dynamic_repo: repo, log: false)

    turns =
      for index <- 1..20, turn <- 1..2 do
        session = "claim-session-#{index}"

        if turn == 1 do
          {:ok, _} =
            Store.create(%{id: session, name: session, source: "general", status: "stopped"})
        end

        {:ok, receipt} =
          Turns.enqueue(session, %{"message" => "work"}, %{
            key: "#{session}:#{turn}",
            kind: "test"
          })

        receipt
      end

    results =
      Task.Supervisor.async_stream_nolink(
        tasks,
        turns,
        fn turn ->
          Repo.put_dynamic_repo(repo)
          Turns.claim(turn["id"])
        end,
        max_concurrency: 5,
        timeout: 10_000
      )
      |> Enum.to_list()

    assert Enum.count(results, &match?({:ok, {:ok, _}}, &1)) == 20
    assert Enum.count(results, &match?({:ok, {:error, :busy}}, &1)) == 20

    assert [[20]] =
             Repo.query!("SELECT COUNT(*) FROM session_turns WHERE status = 'dispatching'").rows

    assert [[20]] = Repo.query!("SELECT COUNT(*) FROM session_turns WHERE status = 'queued'").rows
  end
end
