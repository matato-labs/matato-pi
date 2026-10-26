defmodule WebApp.Channels.OperationsTest do
  use ExUnit.Case, async: false
  alias WebApp.Channels
  alias WebApp.Channels.{Attempt, Binding, Connection, Delivery, Event, Part, Worker}
  alias WebApp.Data.Repo

  setup do
    clear()
    Application.put_env(:web_app, :discord_req_options, plug: {Req.Test, __MODULE__})
    Application.put_env(:web_app, :discord_native_req_options, plug: {Req.Test, __MODULE__})
    Req.Test.stub(__MODULE__, fn conn -> Req.Test.json(conn, %{id: "123"}) end)
    Req.Test.set_req_test_to_shared()
    WebApp.Settings.put_secret(%{"key" => "channels.operations", "value" => "private"})

    {:ok, c} =
      Channels.configure_connection(%{
        "provider" => "discord",
        "label" => "Operations",
        "secret_ref" => "channels.operations",
        "mode" => "webhook",
        "allowed_sender_ids" => ["7"],
        "allowed_destination_ids" => ["9"],
        "config" => %{"native_actions" => ["edit", "react", "pin"]}
      })

    Worker.run(fn ->
      Channels.update(c, %{
        enabled: true,
        state: "connected",
        bot_id: "operationsBot",
        credential_fingerprint: WebApp.Channels.Credentials.fingerprint("private")
      })
    end)

    {:ok, e} =
      Channels.receive_event(c.id, c.epoch, %{
        event_key: "operation",
        kind: "message",
        actor_key: "7",
        channel_key: "9",
        text: "Hello"
      })

    Worker.run(fn -> Channels.update(e, %{state: "rejected"}) end)

    on_exit(fn ->
      Worker.flush()
      Application.delete_env(:web_app, :discord_req_options)
      Application.delete_env(:web_app, :discord_native_req_options)
      clear()
      WebApp.Settings.delete_secret("channels.operations")
    end)

    {:ok, binding_id: e.binding_id, connection_id: c.id}
  end

  defp clear do
    Worker.run(fn ->
      for schema <- [Attempt, Part, Delivery, Event, Binding, Connection],
          do: Repo.delete_all(schema)
    end)
  end

  test "automation admission fences the original binding epoch atomically", %{binding_id: id} do
    binding = Repo.get!(Binding, id)

    source = %{
      key: "automation:stable",
      purpose: "automation",
      expected_binding_epoch: binding.epoch
    }

    {:ok, reset} = Channels.reset_binding(id, binding.epoch)

    assert {:error, :stale_binding_epoch} = Channels.enqueue_delivery(source, reset.id, "Stale")
    assert Repo.aggregate(Delivery, :count) == 0
    assert Repo.aggregate(Part, :count) == 0

    assert {:ok, delivery} =
             Channels.enqueue_delivery(
               %{source | expected_binding_epoch: reset.epoch},
               reset.id,
               "Current"
             )

    assert delivery.binding_epoch == reset.epoch
    assert delivery.source_key == source.key
  end

  test "Discord parent-thread and direct-channel routes share a physical ordering fence", %{
    binding_id: id,
    connection_id: connection_id
  } do
    c = Channels.status(connection_id)
    Worker.run(fn -> Channels.update(c, %{allowed_destination_ids: ["9", "77"]}) end)

    {:ok, event} =
      Channels.receive_event(c.id, c.epoch, %{
        event_key: "thread",
        kind: "message",
        actor_key: "7",
        channel_key: "77",
        thread_key: "9",
        text: "Hello"
      })

    Worker.run(fn -> Channels.update(event, %{state: "rejected"}) end)
    {:ok, first} = Channels.enqueue_delivery(%{key: "uncertain", purpose: "test"}, id, "First")

    Worker.run(fn ->
      Channels.update(first, %{state: "uncertain"})
      Channels.update(Repo.get_by!(Part, delivery_id: first.id), %{state: "uncertain"})
    end)

    {:ok, second} =
      Channels.enqueue_delivery(%{key: "thread", purpose: "test"}, event.binding_id, "Next")

    refute first.destination == second.destination
    assert first.destination["physical_key"] == second.destination["physical_key"]
    Worker.scan()
    assert Repo.aggregate(Attempt, :count) == 0
    assert Channels.delivery_status(second.id).state == "pending"
  end

  test "operations reach the adapter with their persisted atom payload", %{binding_id: id} do
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      if conn.method == "PATCH" do
        {:ok, body, conn} = Plug.Conn.read_body(conn)
        send(owner, {:edit_body, Jason.decode!(body)})
        Req.Test.json(conn, %{id: "123"})
      else
        send(owner, {:reaction_path, conn.request_path})
        Plug.Conn.send_resp(conn, 204, "")
      end
    end)

    {:ok, edit} =
      Channels.enqueue_operation(%{key: "edit", purpose: "test"}, id, "edit", %{
        text: "Edited",
        external_message_key: "123"
      })

    {:ok, react} =
      Channels.enqueue_operation(%{key: "react", purpose: "test"}, id, "react", %{
        emoji: "ok",
        external_message_key: "123"
      })

    Worker.scan()
    assert_receive {:edit_body, %{"content" => "Edited", "allowed_mentions" => %{"parse" => []}}}
    Worker.scan()
    assert_receive {:reaction_path, "/api/v10/channels/9/messages/123/reactions/ok/@me"}
    Worker.scan()
    assert Channels.delivery_status(edit.id).state == "sent"
    assert Channels.delivery_status(react.id).state == "sent"
  end

  test "native pin aliases dispatch without text and revoked policy blocks queued actions", %{
    binding_id: id,
    connection_id: connection_id
  } do
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      send(owner, {:native_request, conn.method, conn.request_path})
      Plug.Conn.send_resp(conn, 204, "")
    end)

    {:ok, delivery} =
      Channels.enqueue_operation(%{key: "alias", purpose: "test"}, id, "pin_message", %{
        external_message_key: "123"
      })

    Worker.scan()
    Worker.scan()
    assert_receive {:native_request, "PUT", "/api/v10/channels/9/pins/123"}
    assert Channels.delivery_status(delivery.id).state == "sent"

    {:ok, denied} =
      Channels.enqueue_operation(%{key: "revoked", purpose: "test"}, id, "react", %{
        external_message_key: "123",
        emoji: "ok"
      })

    Worker.run(fn -> Channels.update(Channels.status(connection_id), %{config: %{}}) end)
    Worker.scan()
    assert Channels.delivery_status(denied.id).state == "rejected"
    refute_receive {:native_request, _, _}
  end

  test "outbox keeps bounded payloads and stable local deduplication", %{
    binding_id: id,
    connection_id: connection_id
  } do
    for {op, payload} <- [
          {"edit", %{text: "Edited", external_message_key: "123"}},
          {"react", %{emoji: "ok", external_message_key: "123"}},
          {"upload", %{artifact: "opaqueArtifactId", text: "File"}},
          {"pin_message", %{external_message_key: "123"}},
          {"unpin_message", %{external_message_key: "123"}},
          {"pin", %{external_message_key: "123"}},
          {"unpin", %{external_message_key: "123"}},
          {"delete_message", %{external_message_key: "123"}},
          {"create_thread", %{external_message_key: "123", name: "Topic"}},
          {"add_role", %{member_id: "7", role_id: "55"}},
          {"remove_role", %{member_id: "7", role_id: "55"}}
        ] do
      source = %{key: op, purpose: "test"}
      assert {:ok, d} = Channels.enqueue_operation(source, id, op, payload)
      assert {:ok, duplicate} = Channels.enqueue_operation(source, id, op, payload)
      assert d.id == duplicate.id
      assert d.operation == op

      assert Repo.get_by!(Part, delivery_id: d.id).payload ==
               Jason.decode!(Jason.encode!(payload))
    end

    assert {:error, :unsupported_operation} =
             Channels.enqueue_operation(%{key: "x", purpose: "test"}, id, "unsupported", %{})

    assert {:error, :invalid_or_oversized_payload} =
             Channels.enqueue_operation(%{key: "x", purpose: "test"}, id, "send", %{
               text: "x",
               token: "secret"
             })

    assert {:error, :invalid_or_oversized_payload} =
             Channels.enqueue_operation(%{key: "x", purpose: "test"}, id, "send", %{
               text: String.duplicate("x", 65_537)
             })

    # Prevent scanner dispatch: these assertions exercise durable admission only.
    Channels.disconnect(connection_id)
  end
end
