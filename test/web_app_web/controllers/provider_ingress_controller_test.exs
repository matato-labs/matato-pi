defmodule WebAppWeb.ProviderIngressControllerTest do
  use WebAppWeb.ConnCase, async: false

  alias WebApp.{Channels, Settings}
  alias WebApp.Data.Repo

  setup do
    label = "providerApi#{System.unique_integer([:positive])}"
    secret_ref = label <> ".token"
    :ok = Settings.put_secret(%{"key" => secret_ref, "value" => "webhookSecret"})
    {public, private} = :crypto.generate_key(:eddsa, :ed25519)

    connections =
      for provider <- ["telegram", "discord"] do
        {:ok, c} =
          Channels.configure_connection(%{
            "provider" => provider,
            "label" => label,
            "secret_ref" => secret_ref,
            "mode" => if(provider == "telegram", do: "polling", else: "webhook"),
            "enabled" => true,
            "allowed_sender_ids" => ["42"],
            "allowed_destination_ids" => ["123"],
            "config" => %{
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

  test "Telegram has no webhook callback route", c do
    assert c.conn
           |> put_req_header("x-telegram-bot-api-secret-token", "webhookSecret")
           |> post("/api/providers/#{c["telegram"].id}/telegram", %{update_id: 7})
           |> response(404)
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
