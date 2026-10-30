defmodule WebAppWeb.MessageControllerTest do
  use WebAppWeb.ConnCase, async: false
  import Ecto.Query
  alias WebApp.{Bridge, Channels}
  alias WebApp.Channels.{Binding, Connection, Delivery, Worker}
  alias WebApp.Data.Repo

  setup do
    Req.Test.set_req_test_to_shared()

    for provider <- [:telegram_req_options, :discord_req_options],
        do: Application.put_env(:web_app, provider, plug: {Req.Test, __MODULE__})

    secret = "explicit#{System.unique_integer([:positive])}"
    :ok = WebApp.Settings.put_secret(%{key: secret, value: "explicitToken"})

    connections =
      for provider <- ["telegram", "discord"] do
        Repo.insert!(%Connection{
          provider: provider,
          label: provider,
          secret_ref: secret,
          bot_id: secret <> provider,
          mode: if(provider == "telegram", do: "polling", else: "gateway"),
          enabled: true,
          state: "connected",
          next_attempt_at: DateTime.add(DateTime.utc_now(), 60),
          allowed_destination_ids: ["chat"],
          credential_fingerprint: Channels.Credentials.fingerprint("explicitToken")
        })
      end

    for c <- connections do
      Repo.insert!(%Binding{connection_id: c.id, channel_key: "chat", scope_key: "actor"})
    end

    on_exit(fn ->
      for c <- connections do
        Channels.disconnect(c.id)
        Worker.flush()

        Worker.run(fn ->
          Repo.delete_all(from(d in Delivery, where: d.connection_id == ^c.id))
          Repo.delete_all(from(b in Binding, where: b.connection_id == ^c.id))
          Repo.delete!(Repo.get!(Connection, c.id))
        end)
      end

      WebApp.Settings.delete_secret(secret)

      for provider <- [:telegram_req_options, :discord_req_options],
          do: Application.delete_env(:web_app, provider)
    end)

    %{
      token: Bridge.issue(nil),
      telegram: hd(connections),
      discord: List.last(connections),
      secret: secret
    }
  end

  test "standalone bridge discovers observed routes and scopes idempotency and receipts",
       c do
    destinations = auth(c) |> get("/api/internal/message-destinations") |> json_response(200)
    assert length(destinations["destinations"]) == 2
    refute inspect(destinations) =~ "explicitToken"
    assert Enum.all?(destinations["destinations"], &(not Map.has_key?(&1, "binding_id")))

    params = message(c.telegram.id)
    receipt = auth(c) |> post("/api/internal/message-send", params) |> json_response(200)
    assert Map.keys(receipt) |> Enum.sort() == ["id", "state"]
    assert receipt == auth(c) |> post("/api/internal/message-send", params) |> json_response(200)

    assert %{"error" => "idempotency_conflict"} =
             auth(c)
             |> post("/api/internal/message-send", %{params | text: "different"})
             |> json_response(409)

    assert auth(c)
           |> post("/api/internal/message-send", put_in(params.destination.channel_key, "other"))
           |> json_response(409)

    assert receipt ==
             auth(c)
             |> get("/api/internal/message-status?id=#{receipt["id"]}")
             |> json_response(200)

    other = %{c | token: Bridge.issue(nil)}

    assert auth(other)
           |> get("/api/internal/message-status?id=#{receipt["id"]}")
           |> json_response(422)

    assert auth(other) |> post("/api/internal/message-send", params) |> json_response(200)
    delivery = Channels.delivery_status(receipt["id"])
    assert is_nil(delivery.binding_id) and is_nil(delivery.binding_epoch)
  end

  test "worker delivers Telegram topics and observed Discord threads using the existing outbox",
       c do
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      send(owner, {:provider, conn.request_path, Jason.decode!(body)})

      if String.contains?(conn.request_path, "api/v10"),
        do: Req.Test.json(conn, %{id: "77"}),
        else: Req.Test.json(conn, %{ok: true, result: %{message_id: 88}})
    end)

    Repo.insert!(%Binding{
      connection_id: c.telegram.id,
      channel_key: "chat",
      thread_key: "123",
      scope_key: "actor"
    })

    binding =
      Repo.insert!(%Binding{
        connection_id: c.discord.id,
        channel_key: "chat",
        thread_key: "900",
        guild_key: "guild",
        scope_key: "actor"
      })

    discovered = auth(c) |> get("/api/internal/message-destinations") |> json_response(200)

    assert Enum.any?(
             discovered["destinations"],
             &(&1["thread_key"] == "900" and &1["guild_key"] == "guild")
           )

    discord = message(c.discord.id, %{thread_key: "900", guild_key: "guild"})
    telegram = %{message(c.telegram.id, %{thread_key: "123"}) | request_key: "telegramCall"}
    dr = auth(c) |> post("/api/internal/message-send", discord) |> json_response(200)
    tr = auth(c) |> post("/api/internal/message-send", telegram) |> json_response(200)
    assert {:ok, _} = Channels.reset_binding(binding.id, binding.epoch)

    Worker.run(fn ->
      for connection <- [c.telegram, c.discord],
          do: Channels.update(Repo.get!(Connection, connection.id), %{next_attempt_at: nil})
    end)

    for _ <- 1..3, do: Worker.scan()
    assert_receive {:provider, "/api/v10/channels/900/messages", %{"content" => "hello"}}

    assert_receive {:provider, _,
                    %{"chat_id" => "chat", "message_thread_id" => "123", "text" => "hello"}}

    for receipt <- [dr, tr] do
      delivery = Channels.delivery_status(receipt["id"])
      assert delivery.state == "sent"
      assert hd(delivery.parts).history |> hd() |> Map.fetch!(:state) == "sent"
    end
  end

  test "permissions, changed credentials, disconnect and stale connection epochs fail closed",
       c do
    for destination <- [
          %{channel_key: "other"},
          %{thread_key: "unobserved"},
          %{guild_key: "arbitrary"}
        ] do
      assert auth(c)
             |> post("/api/internal/message-send", message(c.discord.id, destination))
             |> json_response(422)
    end

    receipt =
      auth(c) |> post("/api/internal/message-send", message(c.telegram.id)) |> json_response(200)

    assert :ok = Channels.disconnect(c.telegram.id)
    Worker.scan()
    assert Channels.delivery_status(receipt["id"]).state == "cancelled"

    assert auth(c)
           |> post("/api/internal/message-send", %{message(c.telegram.id) | request_key: "new"})
           |> json_response(422)

    :ok = WebApp.Settings.put_secret(%{key: c.secret, value: "changed"})

    assert auth(c)
           |> post("/api/internal/message-send", %{
             message(c.discord.id)
             | request_key: "changedCredential"
           })
           |> json_response(422)

    assert %{"destinations" => []} =
             auth(c) |> get("/api/internal/message-destinations") |> json_response(200)
  end

  test "send-time authorization cancels retired routes and stale epochs", c do
    Worker.run(fn ->
      Channels.update(Repo.get!(Connection, c.telegram.id), %{
        next_attempt_at: DateTime.add(DateTime.utc_now(), 60)
      })

      Channels.update(Repo.get!(Connection, c.discord.id), %{
        next_attempt_at: DateTime.add(DateTime.utc_now(), 60)
      })
    end)

    telegram =
      auth(c) |> post("/api/internal/message-send", message(c.telegram.id)) |> json_response(200)

    discord =
      auth(c)
      |> post("/api/internal/message-send", %{message(c.discord.id) | request_key: "discord"})
      |> json_response(200)

    Worker.run(fn ->
      Repo.update_all(from(b in Binding, where: b.connection_id == ^c.telegram.id),
        set: [state: "retired"]
      )

      Channels.update(Repo.get!(Connection, c.discord.id), %{epoch: c.discord.epoch + 1})
    end)

    Worker.scan()

    for receipt <- [telegram, discord],
        do: assert(Channels.delivery_status(receipt["id"]).state == "cancelled")
  end

  test "legacy allowlists grant no route; observed Discord threads cannot claim an arbitrary guild",
       c do
    Worker.run(fn ->
      Channels.update(Repo.get!(Connection, c.discord.id), %{
        allowed_destination_ids: ["900"],
        next_attempt_at: DateTime.add(DateTime.utc_now(), 60)
      })
    end)

    assert auth(c)
           |> post(
             "/api/internal/message-send",
             message(c.discord.id, %{thread_key: "900", guild_key: "forged"})
           )
           |> json_response(422)

    assert auth(c)
           |> post("/api/internal/message-send", message(c.discord.id, %{channel_key: "900"}))
           |> json_response(422)

    Repo.insert!(%Binding{connection_id: c.discord.id, channel_key: "900", scope_key: "actor"})
    discovered = auth(c) |> get("/api/internal/message-destinations") |> json_response(200)

    destination =
      discovered["destinations"]
      |> Enum.find(&(&1["connection_id"] == c.discord.id and &1["channel_key"] == "900"))
      |> Map.take(~w(connection_id channel_key guild_key thread_key))

    receipt =
      auth(c)
      |> post("/api/internal/message-send", %{
        destination: destination,
        text: "hello",
        request_key: "directThread"
      })
      |> json_response(200)

    assert is_nil(Channels.delivery_status(receipt["id"]).binding_id)
    owner = self()

    Req.Test.stub(__MODULE__, fn conn ->
      send(owner, {:direct_thread, conn.request_path})
      Req.Test.json(conn, %{id: "77"})
    end)

    Worker.run(fn ->
      Channels.update(Repo.get!(Connection, c.discord.id), %{next_attempt_at: nil})
    end)

    for _ <- 1..3, do: Worker.scan()
    assert_receive {:direct_thread, "/api/v10/channels/900/messages"}
    assert Channels.delivery_status(receipt["id"]).state == "sent"
  end

  test "HTTP trust boundary rejects unauthenticated and malformed requests", c do
    assert c.conn |> get("/api/internal/message-destinations") |> json_response(401)

    assert c.conn
           |> WebApp.AccountsFixtures.api_conn()
           |> get("/api/internal/message-destinations")
           |> json_response(403)

    for params <- [
          message(-1),
          message("1"),
          %{message(c.telegram.id) | text: ""},
          %{message(c.telegram.id) | text: String.duplicate("é", 8001)},
          %{message(c.telegram.id) | request_key: ""},
          Map.put(message(c.telegram.id), :binding_id, 1),
          %{message(c.telegram.id) | destination: []}
        ] do
      assert auth(c) |> post("/api/internal/message-send", params) |> json_response(422)
    end

    assert auth(c) |> get("/api/internal/message-status?id[]=1") |> json_response(422)
  end

  defp message(id, destination \\ %{}),
    do: %{
      destination: Map.merge(%{connection_id: id, channel_key: "chat"}, destination),
      text: "hello",
      request_key: "toolCall"
    }

  defp auth(c), do: c.conn |> put_req_header("authorization", "Bearer #{c.token}")
end
