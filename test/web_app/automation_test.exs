defmodule WebApp.AutomationsTest do
  use ExUnit.Case, async: false

  import WebApp.AutomationFixtures

  alias WebApp.Automations
  alias WebApp.Automations.{Record, Runner, Scheduler}

  setup do
    :ok = clear_automations()
    sync_subscription()
    :ok
  end

  test "returns records from persistence APIs" do
    automation = automation_fixture(%{job_name: "stored", can_overlap: true})

    assert %Record{job_name: "stored", can_overlap: true} = automation
    assert [^automation] = Automations.list()
    assert Automations.get(automation.id) == automation

    assert {:ok, %Record{enabled: false} = updated} =
             Automations.update(automation.id, %{enabled: false})

    assert Automations.get(automation.id) == updated
    assert {:ok, %Record{id: id, enabled: false}} = Automations.delete(automation.id)
    assert id == automation.id
    assert Automations.get(automation.id) == nil
    assert {:error, :not_found} = Automations.update(automation.id, %{enabled: true})
    assert {:error, :not_found} = Automations.delete(automation.id)
  end

  test "rejects duplicate job names without changing existing automations" do
    existing = automation_fixture(%{job_name: "duplicate"})
    other = automation_fixture(%{job_name: "other"})
    sessions = WebApp.Sessions.list()

    assert {:error, changeset} =
             Automations.create(%{
               agent_id: existing.agent_id,
               job_name: "duplicate",
               schedule: "*/5 * * * *",
               user_prompt: "Run"
             })

    assert {"has already been taken", _} = changeset.errors[:job_name]
    assert WebApp.Sessions.list() == sessions

    assert {:error, changeset} =
             Automations.update(other.id, %{job_name: "duplicate", user_prompt: "Changed"})

    assert {"has already been taken", _} = changeset.errors[:job_name]
    assert Automations.list() == [existing, other]
  end

  test "rejects invalid schedules even when disabled without persisting partial changes" do
    existing = automation_fixture()
    sessions = WebApp.Sessions.list()

    assert {:error, changeset} =
             Automations.create(%{
               agent_id: existing.agent_id,
               job_name: "invalid",
               enabled: false,
               schedule: "invalid",
               user_prompt: "Run"
             })

    assert {"is invalid", _} = changeset.errors[:schedule]
    assert WebApp.Sessions.list() == sessions

    assert {:error, changeset} =
             Automations.update(existing.id, %{
               enabled: false,
               schedule: "invalid",
               user_prompt: "Changed"
             })

    assert {"is invalid", _} = changeset.errors[:schedule]
    assert Automations.list() == [existing]
  end

  test "validates every schedule before atomically replacing enabled jobs" do
    previous = automation_fixture(%{job_name: "previous", schedule: "*/5 * * * * *"})
    invalid_disabled = %{automation("disabled", "not a cron expression") | enabled: false}

    sync_subscription()
    assert Automations.get(previous.id) == previous

    assert {:error, "Invalid schedule for disabled: " <> _reason} =
             Scheduler.replace([automation("next", "* * * * * *"), invalid_disabled])

    assert [{_, job}] = Scheduler.jobs()
    assert {Runner, :run, [%{job_name: "previous"}]} = job.task
  end

  test "replaces schedules with enabled automations only" do
    disabled = %{automation("disabled", "* * * * *") | enabled: false}

    assert :ok = Scheduler.replace([automation("enabled", "* * * * *"), disabled])

    assert [{_, %{task: {Runner, :run, [%{job_name: "enabled"}]}}}] = Scheduler.jobs()
  end

  test "uses the seconds parser and overlap setting" do
    automation = %{automation("seconds", "*/5 * * * * *") | can_overlap: true}
    assert :ok = Scheduler.replace([automation])

    assert [{_, job}] = Scheduler.jobs()
    assert inspect(job.schedule) == "~e[*/5 * * * * * *]e"
    assert job.overlap
  end

  defp sync_subscription do
    {WebApp.Automations.Subscription, pid, _, _} =
      Enum.find(Supervisor.which_children(WebApp.Supervisor), fn {id, _, _, _} ->
        id == WebApp.Automations.Subscription
      end)

    _ = :sys.get_state(pid)
  end

  defp automation(job_name, schedule) do
    %Record{
      job_name: job_name,
      enabled: true,
      schedule: schedule,
      user_prompt: "Run it",
      can_overlap: false
    }
  end
end
