defmodule WebApp.Coordination.Ledger do
  @moduledoc false
  import Ecto.Query, except: [update: 3]
  alias WebApp.{Agents, Coordination}
  alias WebApp.Coordination.{Event, Inbox}
  alias WebApp.Data.Repo

  def settle(a, status, result) do
    Repo.transaction(fn ->
      a = update(a, %{status: status, result: String.slice(result, 0, 24_000)}, status)

      if a.options["reply"] != "none" do
        now = DateTime.utc_now()

        Repo.insert_all(
          Inbox,
          [
            %{
              assignment_id: a.id,
              source_session_id: a.source_session_id,
              payload: Coordination.receipt(a),
              status: "pending",
              inserted_at: now,
              updated_at: now
            }
          ],
          on_conflict: :nothing
        )
      end
    end)
  end

  def inbox_status(id, status) do
    Repo.update_all(from(i in Inbox, where: i.id == ^id),
      set: [status: status, updated_at: DateTime.utc_now()]
    )
  end

  def available?(id) do
    case Agents.get(id) do
      nil -> false
      profile -> is_nil(profile.archived_at)
    end
  end

  def update(a, attrs, kind) do
    a = a |> Ecto.Changeset.change(attrs) |> Repo.update!()
    event(a, kind)
    a
  end

  def event(a, kind) do
    now = DateTime.utc_now()

    Repo.insert_all(Event, [
      %{assignment_id: a.id, kind: kind, data: %{}, inserted_at: now, updated_at: now}
    ])
  end
end
