defmodule WebApp.AutomationNotificationsTest do
  use WebAppWeb.ConnCase, async: false

  alias WebApp.{Automations, Channels}
  alias WebApp.Automations.{Notification, Notifications, Runner}
  alias WebApp.Data.Repo

  alias WebApp.Automations.TestRuntime, as: Runtime

  setup do
    start_supervised!(%{
      id: Runtime,
      start: {Agent, :start_link, [fn -> %{} end, [name: Runtime]]}
    })

    Application.put_env(:web_app, :automation_runtime, Runtime)

    Application.put_env(:web_app, :telegram_req_options,
      plug: fn conn -> Req.Test.json(conn, %{ok: true, result: %{message_id: 42}}) end
    )

    :ok = WebApp.Settings.put_secret(%{key: "automationFake", value: "automationFakeToken"})

    {:ok, connection} =
      Channels.configure_connection(%{
        "provider" => "telegram",
        "label" => "Automation test",
        "secret_ref" => "automationFake",
        "mode" => "polling",
        "allowed_sender_ids" => ["actor"],
        "allowed_destination_ids" => ["destination"]
      })

    Repo.query!(
      "UPDATE channel_connections SET enabled = 1, state = 'connected', credential_fingerprint = ?, bot_id = ? WHERE id = ?",
      [
        WebApp.Channels.Credentials.fingerprint("automationFakeToken"),
        "fixture#{connection.id}",
        connection.id
      ]
    )

    Repo.query!(
      "INSERT INTO channel_bindings (connection_id, channel_key, guild_key, thread_key, scope_key, session_id, state, epoch, inserted_at, updated_at) VALUES (?, 'destination', '', '', 'actor', 'notificationSession', 'active', 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      [connection.id]
    )

    binding = Enum.find(Channels.list_bindings(), &(&1.connection_id == connection.id))

    on_exit(fn ->
      Application.delete_env(:web_app, :automation_runtime)
      Application.delete_env(:web_app, :telegram_req_options)
      Repo.query!("DELETE FROM automations WHERE notification_binding_id = ?", [binding.id])
      Repo.query!("DELETE FROM automation_notifications WHERE binding_id = ?", [binding.id])

      Repo.query!(
        "DELETE FROM channel_attempts WHERE part_id IN (SELECT id FROM channel_parts WHERE delivery_id IN (SELECT id FROM channel_deliveries WHERE binding_id = ?))",
        [binding.id]
      )

      Repo.query!(
        "DELETE FROM channel_parts WHERE delivery_id IN (SELECT id FROM channel_deliveries WHERE binding_id = ?)",
        [binding.id]
      )

      Repo.query!("DELETE FROM channel_deliveries WHERE binding_id = ?", [binding.id])
      Repo.query!("DELETE FROM channel_bindings WHERE connection_id = ?", [connection.id])
      Repo.query!("DELETE FROM channel_connections WHERE id = ?", [connection.id])
      WebApp.Settings.delete_secret("automationFake")
    end)

    %{binding: binding}
  end

  defp automation(binding) do
    %WebApp.Automations.Record{
      notification_binding_id: binding.id,
      agent_id: 1,
      job_name: "notification",
      user_prompt: "work"
    }
  end

  test "profile execution persists its intent first and final result before enqueue", %{
    binding: binding
  } do
    assert {:ok, saved} = Runner.run(automation(binding))
    assert saved.state == "enqueued"
    assert saved.result == %{"text" => "Complete output"}
    assert Agent.get(Runtime, & &1[:executed]) == saved.source_key

    assert [%{source_key: key, purpose: "automation", binding_epoch: 1}] =
             Enum.filter(Channels.list_deliveries(), &(&1.binding_id == binding.id))

    assert key == saved.source_key
  end

  test "an ambiguous runtime timeout is uncertain and reconciles without replay", %{
    binding: binding
  } do
    Agent.update(Runtime, &Map.put(&1, :timeout, true))
    assert {:ok, intent} = Runner.run(automation(binding))
    assert intent.state == "uncertain"
    assert intent.error == ":timeout"

    Agent.update(
      Runtime,
      &Map.put(&1, intent.source_key, %{
        "status" => "completed",
        "result" => %{"text" => "Late completion"}
      })
    )

    Notifications.reconcile()
    assert Repo.get!(Notification, intent.id).state == "enqueued"
    assert Agent.get(Runtime, & &1[:executed]) == intent.source_key
    assert Enum.count(Channels.list_deliveries(), &(&1.binding_id == binding.id)) == 1
  end

  test "completed runtime recovery is idempotent and never executes a job", %{binding: binding} do
    {:ok, intent} = Notifications.begin(automation(binding))
    Notifications.recover_interrupted()

    Agent.update(
      Runtime,
      &Map.put(&1, intent.source_key, %{
        "status" => "completed",
        "result" => %{"text" => "Recovered"}
      })
    )

    Notifications.reconcile()
    Notifications.reconcile()
    assert Repo.get!(Notification, intent.id).state == "enqueued"
    assert Enum.count(Channels.list_deliveries(), &(&1.binding_id == binding.id)) == 1
    refute Agent.get(Runtime, &Map.has_key?(&1, :executed))
  end

  test "completed result survives outbox failure and recovery never reexecutes", %{
    binding: binding
  } do
    {:ok, intent} = Notifications.begin(automation(binding))

    Repo.query!("UPDATE channel_connections SET state = 'disconnected' WHERE id = ?", [
      binding.connection_id
    ])

    result = %{
      "role" => "assistant",
      "content" => [%{"type" => "text", "text" => "Durable result"}],
      "usage" => %{"totalTokens" => 3}
    }

    assert {:ok, saved} = Notifications.complete(intent, {:ok, result})
    assert saved.state == "completed"
    assert saved.result == result
    assert saved.error =~ "inactive_binding"

    Repo.query!("UPDATE channel_connections SET state = 'connected' WHERE id = ?", [
      binding.connection_id
    ])

    Notifications.reconcile()
    Notifications.reconcile()
    saved = Repo.get!(Notification, intent.id)
    assert saved.state == "enqueued"
    assert saved.result == result
    assert Enum.count(Channels.list_deliveries(), &(&1.binding_id == binding.id)) == 1
    refute Agent.get(Runtime, &Map.has_key?(&1, :executed))
  end

  test "a binding reset cannot retarget a completed intent", %{binding: binding} do
    {:ok, intent} = Notifications.begin(automation(binding))

    assert {:ok, replacement} = Channels.reset_binding(binding.id, binding.epoch)
    assert replacement.id != binding.id
    assert replacement.epoch == 2

    assert {:ok, saved} = Notifications.complete(intent, {:ok, %{"text" => "Private result"}})
    assert saved.state == "stale"
    assert saved.result == %{"text" => "Private result"}
    refute Enum.any?(Channels.list_deliveries(), &(&1.binding_id == binding.id))
  end

  test "interrupted legacy execution remains uncertain without replay", %{binding: binding} do
    {:ok, intent} = Notifications.begin(%{automation(binding) | agent_id: nil})
    Notifications.recover_interrupted()
    Notifications.reconcile()
    assert Repo.get!(Notification, intent.id).state == "uncertain"
    refute Agent.get(Runtime, &Map.has_key?(&1, :executed))
  end

  test "different bot sessions share notification-bound jobs through the API", %{binding: binding} do
    {:ok, owner} = WebApp.Agents.create(%{name: "Notification owner"})
    {:ok, other} = WebApp.Agents.create(%{name: "Notification collaborator"})

    on_exit(fn ->
      Repo.query!("DELETE FROM automations WHERE agent_id = ?", [owner.id])
      Repo.delete!(owner)
      Repo.delete!(other)
    end)

    owner_token = WebApp.Bridge.issue(owner, "ownerSession")
    other_token = WebApp.Bridge.issue(other, "otherSession")
    request = fn token -> build_conn() |> put_req_header("authorization", "Bearer #{token}") end
    binding_id = binding.id

    attributes = %{
      agent_id: owner.id,
      job_name: "sharedNotification",
      enabled: false,
      schedule: "0 9 * * *",
      user_prompt: "shared",
      notification_binding_id: binding_id
    }

    assert %{"automation" => %{"id" => id}} =
             request.(owner_token) |> post("/api/automations", attributes) |> json_response(201)

    assert %{"automations" => jobs} =
             request.(other_token) |> get("/api/automations") |> json_response(200)

    assert Enum.any?(jobs, &(&1["id"] == id))

    assert %{"automation" => %{"id" => ^id, "notification_binding_id" => ^binding_id}} =
             request.(other_token) |> get("/api/automations/#{id}") |> json_response(200)

    assert %{"automation" => %{"user_prompt" => "updated"}} =
             request.(other_token)
             |> patch("/api/automations/#{id}", %{user_prompt: "updated"})
             |> json_response(200)

    assert %{"automation" => %{"id" => other_id, "notification_binding_id" => ^binding_id}} =
             request.(other_token)
             |> post("/api/automations", %{attributes | job_name: "anotherNotification"})
             |> json_response(201)

    assert request.(other_token) |> delete("/api/automations/#{id}") |> response(204)
    assert request.(owner_token) |> delete("/api/automations/#{other_id}") |> response(204)
  end

  test "binding reset leaves stored jobs visible and deletable but rejects retired targets", %{
    binding: binding
  } do
    attributes = %{
      job_name: "resetNotification",
      enabled: false,
      schedule: "0 9 * * *",
      user_prompt: "work",
      notification_binding_id: binding.id
    }

    {:ok, job} = Automations.create(attributes)
    {:ok, replacement} = Channels.reset_binding(binding.id, binding.epoch)
    assert Automations.get(job.id) == job
    assert Enum.any?(Automations.list(), &(&1.id == job.id))

    token = WebApp.Bridge.issue(nil, "anotherSession")
    request = fn -> build_conn() |> put_req_header("authorization", "Bearer #{token}") end

    assert %{"automation" => %{"id" => id}} =
             request.() |> get("/api/automations/#{job.id}") |> json_response(200)

    assert id == job.id
    assert %{"automations" => jobs} = request.() |> get("/api/automations") |> json_response(200)
    assert Enum.any?(jobs, &(&1["id"] == job.id))

    assert %{"errors" => %{"notification_binding_id" => [_]}} =
             request.()
             |> patch("/api/automations/#{job.id}", %{user_prompt: "invalid"})
             |> json_response(422)

    assert Automations.get(job.id) == job
    assert {:error, changeset} = Automations.create(%{attributes | job_name: "retiredTarget"})
    assert changeset.errors[:notification_binding_id]

    assert {:ok, repaired} =
             Automations.update(job.id, %{notification_binding_id: replacement.id})

    assert repaired.notification_binding_id == replacement.id
    assert request.() |> delete("/api/automations/#{job.id}") |> response(204)
  end

  test "missing and disconnected notification targets remain invalid", %{binding: binding} do
    attributes = %{
      job_name: "invalidNotification",
      enabled: false,
      schedule: "0 9 * * *",
      user_prompt: "work",
      notification_binding_id: binding.id
    }

    {:ok, job} = Automations.create(attributes)
    token = WebApp.Bridge.issue(nil, "anotherSession")
    request = fn -> build_conn() |> put_req_header("authorization", "Bearer #{token}") end

    Repo.query!("UPDATE channel_connections SET state = 'disconnected' WHERE id = ?", [
      binding.connection_id
    ])

    for target <- [binding.id, -1] do
      assert %{"errors" => %{"notification_binding_id" => [_]}} =
               request.()
               |> post("/api/automations", %{attributes | notification_binding_id: target})
               |> json_response(422)

      assert %{"errors" => %{"notification_binding_id" => [_]}} =
               request.()
               |> patch("/api/automations/#{job.id}", %{notification_binding_id: target})
               |> json_response(422)

      assert Automations.get(job.id) == job
    end

    assert %{"automation" => %{"notification_binding_id" => nil}} =
             request.()
             |> patch("/api/automations/#{job.id}", %{notification_binding_id: nil})
             |> json_response(200)

    assert request.() |> delete("/api/automations/#{job.id}") |> response(204)
  end
end
