defmodule WebAppWeb.ProviderIngressControllerTest do
  use WebAppWeb.ConnCase, async: false

  alias WebApp.{Channels, Settings}
  alias WebApp.Data.Repo

  setup do
    label = "providerApi#{System.unique_integer([:positive])}"
    secret_ref = label <> ".webhook"
    :ok = Settings.put_secret(%{"key" => secret_ref, "value" => "webhookSecret"})
    {public, private} = :crypto.generate_key(:eddsa, :ed25519)

    connections =
      for provider <- ["telegram", "discord"] do
        {:ok, c} =
          Channels.configure_connection(%{
            "provider" => provider,
            "label" => label,
            "secret_ref" => secret_ref,
            "mode" => "webhook",
            "enabled" => true,
            "allowed_sender_ids" => ["42"],
            "allowed_destination_ids" => ["123"],
            "config" => %{
              "webhook_secret_ref" => secret_ref,
              "public_key" => Base.encode16(public)
            }
          })

        Repo.query!(
          "UPDATE channel_connections SET state = 'connected', credential_fingerprint = ?, bot_id = ? WHERE id = ?",
          [WebApp.Channels.Credentials.fingerprint("webhookSecret"), "fixture#{c.id}", c.id]
        )

        {provider, c}
      end
      |> Map.new()

    on_exit(fn ->
      for {_provider, c} <- connections do
        Repo.query!("DELETE FROM channel_events WHERE connection_id = ?", [c.id])
        Repo.query!("DELETE FROM channel_bindings WHERE connection_id = ?", [c.id])
        Repo.query!("DELETE FROM channel_connections WHERE id = ?", [c.id])
      end

      Settings.delete_secret(secret_ref)
    end)

    Map.merge(connections, %{private: private})
  end

  test "Discord verifies exact bytes before accepting PING, rejects altered body and stale signatures",
       c do
    path = "/api/providers/#{c["discord"].id}/discord"
    body = "{ \"type\": 1 }"
    conn = signed(c.conn, body, c.private)
    assert %{"type" => 1} = post(conn, path, body) |> json_response(200)
    assert post(conn, path, "{\"type\":1}") |> json_response(401)
    assert post(signed(c.conn, "{}", c.private), path <> "?type=1", "{}") |> json_response(401)

    assert post(signed(c.conn, body, c.private, System.system_time(:second) - 301), path, body)
           |> json_response(401)

    assert post(put_req_header(c.conn, "content-type", "application/json"), path, body)
           |> json_response(401)

    assert c.conn
           |> put_req_header("content-type", "application/json")
           |> put_req_header("x-signature-ed25519", "zz")
           |> put_req_header("x-signature-timestamp", to_string(System.system_time(:second)))
           |> post(path, body)
           |> json_response(401)
  end

  test "provider raw bodies have a strict size bound", c do
    body = Jason.encode!(%{type: 1, padding: String.duplicate("x", 262_144)})

    assert_raise Plug.Parsers.RequestTooLargeError, fn ->
      signed(c.conn, body, c.private)
      |> post("/api/providers/#{c["discord"].id}/discord", body)
    end
  end

  test "disabled connections and provider mismatch reject otherwise valid signatures", c do
    body = "{\"type\":1}"
    discord = c["discord"]
    Repo.query!("UPDATE channel_connections SET enabled = 0 WHERE id = ?", [discord.id])

    assert signed(c.conn, body, c.private)
           |> post("/api/providers/#{discord.id}/discord", body)
           |> json_response(401)

    assert signed(c.conn, body, c.private)
           |> post("/api/providers/#{c["telegram"].id}/discord", body)
           |> json_response(401)
  end

  test "Telegram authenticates secret header before idempotent admission and enforces route actor",
       c do
    connection = c["telegram"]
    path = "/api/providers/#{connection.id}/telegram"
    # A completed duplicate exercises admission without launching Pi or contacting a provider.
    Repo.query!(
      "INSERT INTO channel_events (connection_id, event_key, connection_epoch, binding_epoch, payload, state, inserted_at, updated_at) VALUES (?, 'telegram:7', 1, 1, '{}', 'completed', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)",
      [connection.id]
    )

    payload = %{
      update_id: 7,
      message: %{message_id: 8, chat: %{id: 123}, from: %{id: 42}, text: "hello"}
    }

    assert post(c.conn, path, payload) |> json_response(401)

    assert c.conn
           |> put_req_header("x-telegram-bot-api-secret-token", "wrong")
           |> post(path, payload)
           |> json_response(401)

    authenticated = put_req_header(c.conn, "x-telegram-bot-api-secret-token", "webhookSecret")
    assert %{"ok" => true} = post(authenticated, path, payload) |> json_response(200)

    assert post(authenticated, path <> "?message[from][id]=42", Map.delete(payload, :message))
           |> json_response(401)

    denied = put_in(payload, [:message, :from, :id], 99)
    assert post(authenticated, path, denied) |> json_response(401)
  end

  defp signed(conn, body, private, seconds \\ System.system_time(:second)) do
    timestamp = to_string(seconds)
    signature = :crypto.sign(:eddsa, :none, timestamp <> body, [private, :ed25519])

    conn
    |> put_req_header("content-type", "application/json")
    |> put_req_header("x-signature-timestamp", timestamp)
    |> put_req_header("x-signature-ed25519", Base.encode16(signature))
  end
end
