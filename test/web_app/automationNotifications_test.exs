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
        "mode" => "webhook",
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

  test "bridge API hides foreign notification jobs and rejects destination reassignment", %{
    binding: binding
  } do
    {:ok, job} =
      Automations.create(%{
        job_name: "privateApiNotification",
        enabled: false,
        schedule: "0 9 * * *",
        user_prompt: "private",
        notification_binding_id: binding.id
      })

    token = WebApp.Bridge.issue(nil, "foreignApiSession")
    request = fn -> build_conn() |> put_req_header("authorization", "Bearer #{token}") end
    assert %{"automations" => jobs} = request.() |> get("/api/automations") |> json_response(200)
    refute Enum.any?(jobs, &(&1["id"] == job.id))
    assert request.() |> get("/api/automations/#{job.id}") |> json_response(404)

    assert request.()
           |> patch("/api/automations/#{job.id}", %{notification_binding_id: nil})
           |> json_response(404)

    assert request.() |> delete("/api/automations/#{job.id}") |> json_response(404)

    assert request.()
           |> post("/api/automations", %{
             job_name: "apiExfiltrate",
             schedule: "0 9 * * *",
             user_prompt: "secret",
             notification_binding_id: binding.id
           })
           |> json_response(422)

    admin = WebApp.AccountsFixtures.api_conn(build_conn())

    assert %{"automation" => %{"notification_binding_id" => id}} =
             admin |> get("/api/automations/#{job.id}") |> json_response(200)

    assert id == binding.id
  end

  test "a bridge principal can configure only its current active session binding", %{
    binding: binding
  } do
    parent = self()

    start_supervised!(
      {Task,
       fn ->
         {:ok, _} = Registry.register(WebApp.Sessions.ProcessRegistry, binding.session_id, nil)
         send(parent, :notification_context_ready)
         context_loop()
       end}
    )

    assert_receive :notification_context_ready
    principal = %{session_id: binding.session_id, execution_identity: nil}

    attributes = %{
      job_name: "ownNotification",
      enabled: false,
      schedule: "0 9 * * *",
      user_prompt: "private",
      notification_binding_id: binding.id
    }

    assert {:ok, job} = Automations.create(attributes, principal)
    assert Automations.get(job.id, principal).id == job.id
    assert {:ok, _} = Automations.update(job.id, %{user_prompt: "updated"}, principal)
    assert {:ok, _} = Channels.reset_binding(binding.id, binding.epoch)
    refute Automations.get(job.id, principal)
    assert {:error, :not_found} = Automations.delete(job.id, principal)
  end

  defp context_loop do
    receive do
      {:"$gen_call", from, :peer_context} ->
        GenServer.reply(from, {:ok, %{agent_id: nil, generation: "fakeGeneration"}})
        context_loop()
    end
  end

  test "foreign route cannot read or mutate notification jobs", %{binding: binding} do
    {:ok, job} =
      Automations.create(%{
        job_name: "privateNotification",
        enabled: false,
        schedule: "0 9 * * *",
        user_prompt: "private",
        notification_binding_id: binding.id
      })

    principal = %{session_id: "anotherSession", execution_identity: nil}
    refute Automations.get(job.id, principal)
    refute Enum.any?(Automations.list(principal), &(&1.id == job.id))

    assert {:error, :not_found} =
             Automations.update(job.id, %{notification_binding_id: nil}, principal)

    assert {:error, :not_found} = Automations.delete(job.id, principal)

    assert {:error, changeset} =
             Automations.create(
               %{
                 job_name: "exfiltrate",
                 schedule: "0 9 * * *",
                 user_prompt: "secret",
                 notification_binding_id: binding.id
               },
               principal
             )

    assert changeset.errors[:notification_binding_id]
  end
end
