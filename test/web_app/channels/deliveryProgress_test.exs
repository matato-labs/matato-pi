defmodule WebApp.Channels.DeliveryProgressTest do
  use ExUnit.Case, async: false
  import Ecto.Query, only: [from: 2]

  alias WebApp.Channels
  alias WebApp.Channels.{Binding, Connection, Delivery, Worker}
  alias WebApp.Data.Repo

  setup do
    Req.Test.set_req_test_to_shared()
    Application.put_env(:web_app, :telegram_req_options, plug: {Req.Test, __MODULE__})
    secret = "deliveryProgress#{System.unique_integer([:positive])}"
    :ok = WebApp.Settings.put_secret(%{key: secret, value: "test-token"})

    connection =
      Repo.insert!(%Connection{
        provider: "telegram",
        label: "Progress",
        secret_ref: secret,
        bot_id: "progress",
        mode: "polling",
        enabled: true,
        state: "connected",
        credential_fingerprint: Channels.Credentials.fingerprint("test-token")
      })

    binding =
      Repo.insert!(%Binding{
        connection_id: connection.id,
        channel_key: "chat",
        scope_key: "actor"
      })

    on_exit(fn ->
      Channels.disconnect(connection.id)
      Worker.flush()

      Worker.run(fn ->
        Repo.delete_all(from(d in Delivery, where: d.binding_id == ^binding.id))
        Repo.get!(Binding, binding.id) |> Repo.delete!()
        Repo.get!(Connection, connection.id) |> Repo.delete!()
      end)

      WebApp.Settings.delete_secret(secret)
      Application.delete_env(:web_app, :telegram_req_options)
    end)

    %{connection: connection, binding: binding}
  end

  test "multipart progress and attempt history survive recovery after a rate limit", %{
    connection: connection,
    binding: binding
  } do
    requests = start_supervised!({Agent, fn -> [] end})

    Req.Test.stub(__MODULE__, fn conn ->
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      text = Jason.decode!(body)["text"]
      count = Agent.get_and_update(requests, fn texts -> {length(texts) + 1, texts ++ [text]} end)

      if count == 2 do
        conn
        |> Plug.Conn.put_status(429)
        |> Req.Test.json(%{ok: false, parameters: %{retry_after: 60}})
      else
        Req.Test.json(conn, %{ok: true, result: %{message_id: count}})
      end
    end)

    first = String.duplicate("a", 2_000)
    second = String.duplicate("b", 2_000)

    {:ok, delivery} =
      Channels.enqueue_delivery(
        %{key: "resume-parts", purpose: "test"},
        binding.id,
        first <> second <> "c"
      )

    Worker.scan()
    Worker.scan()
    saved = Repo.get!(Delivery, delivery.id)
    assert saved.current_part == 1
    assert Enum.map(saved.parts, & &1.state) == ["sent", "pending", "pending"]
    assert hd(saved.parts).message_key == "1"

    Worker.run(fn ->
      Worker.recover()
      Channels.update(Repo.get!(Connection, connection.id), %{next_attempt_at: nil})
    end)

    for _ <- 1..3, do: Worker.scan()
    completed = Repo.get!(Delivery, delivery.id)
    assert completed.state == "sent"
    assert completed.current_part == 3
    assert Enum.map(completed.parts, & &1.message_key) == ["1", "3", "4"]
    assert Enum.map(Enum.at(completed.parts, 1).history, & &1.state) == ["rate_limited", "sent"]
    assert Agent.get(requests, & &1) == [first, second, second, "c"]

    for part <- completed.parts do
      assert DateTime.compare(part.updated_at, part.inserted_at) == :gt

      for attempt <- part.history do
        assert DateTime.compare(attempt.updated_at, attempt.inserted_at) == :gt
      end
    end
  end
end
