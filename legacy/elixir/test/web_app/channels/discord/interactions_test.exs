defmodule WebApp.Channels.Discord.InteractionsTest do
  use ExUnit.Case, async: false
  alias WebApp.Channels.Discord.{Consumer, Interactions}
  @base 1_700_000_000_000
  @epoch 1_420_070_400_000

  setup_all do
    Application.ensure_all_started(:req)
    :ok
  end

  setup do
    clock = start_supervised!({Agent, fn -> @base end})

    receiver = fn id, epoch, event ->
      assert_receive :acknowledged_before_admission
      send(self(), {:admitted, id, epoch, event})
      {:ok, :admitted}
    end

    values = [
      discord_interaction_req_options: [plug: {Req.Test, __MODULE__}],
      discord_interaction_clock: fn -> Agent.get(clock, & &1) end,
      discord_interaction_receiver: receiver
    ]

    previous = Map.new(values, fn {key, _} -> {key, Application.get_env(:web_app, key)} end)
    for {key, value} <- values, do: Application.put_env(:web_app, key, value)

    on_exit(fn ->
      for {key, value} <- previous do
        if value,
          do: Application.put_env(:web_app, key, value),
          else: Application.delete_env(:web_app, key)
      end
    end)

    c = %{
      id: System.unique_integer([:positive]),
      epoch: 7,
      enabled: true,
      allowed_sender_ids: ["42"],
      allowed_destination_ids: ["20"]
    }

    gate = start_supervised!({Interactions, c})
    Agent.update(clock, fn _ -> @base + 1 end)
    options = %{channel_connection_id: c.id, channel_connection_epoch: c.epoch}
    %{connection: c, clock: clock, gate: gate, options: options}
  end

  defp payload(name \\ "status") do
    %{
      "id" => to_string(Bitwise.bsl(@base + 1 - @epoch, 22)),
      "channel_id" => "20",
      "member" => %{"user" => %{"id" => "42"}},
      "token" => "private-interaction-token",
      "type" => 2,
      "data" => %{"name" => name}
    }
  end

  test "Gateway ACK precedes admission; /status is normalized and tokens never enter ledger or ingress",
       %{options: options, gate: gate, connection: c} do
    p = payload()

    Req.Test.expect(__MODULE__, fn conn ->
      assert conn.request_path ==
               "/api/v10/interactions/#{p["id"]}/private-interaction-token/callback"

      {:ok, body, conn} = Plug.Conn.read_body(conn)
      assert %{"type" => 4, "data" => %{"flags" => 64}} = Jason.decode!(body)
      send(self(), :acknowledged_before_admission)
      Plug.Conn.send_resp(conn, 204, "")
    end)

    assert {:ok, :admitted} =
             Consumer.handle_event({:INTERACTION_CREATE, p, %{bot_options: options}})

    assert_receive {:admitted, id, 7, event}
    assert id == c.id
    assert event.text == "/status"
    assert event.metadata.gateway_ack_state == "answered"
    refute inspect(event) =~ "private-interaction-token"
    refute inspect(:sys.get_state(gate)) =~ "private-interaction-token"
    assert {:error, {:interaction_already_attempted, :ok}} = Interactions.handle(options, p)
    Req.Test.verify!(__MODULE__)
  end

  test "unsupported commands ACK ephemerally without waiting on or admitting a turn", %{
    options: options
  } do
    Req.Test.expect(__MODULE__, fn conn ->
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      assert %{"type" => 4, "data" => %{"flags" => 64, "content" => text}} = Jason.decode!(body)
      assert text =~ "Unsupported interaction"
      Plug.Conn.send_resp(conn, 204, "")
    end)

    assert {:ok, :unsupported_interaction_acknowledged} =
             Interactions.handle(options, payload("unknown"))

    refute_receive {:admitted, _, _, _}
    Req.Test.verify!(__MODULE__)
  end

  test "allowed senders can interact in destinations outside the legacy allow list", %{
    options: options
  } do
    Req.Test.expect(__MODULE__, fn conn ->
      send(self(), :acknowledged_before_admission)
      Plug.Conn.send_resp(conn, 204, "")
    end)

    assert {:ok, :admitted} = Interactions.handle(options, %{payload() | "channel_id" => "999"})
    assert_receive {:admitted, _, _, %{channel_key: "999"}}
    Req.Test.verify!(__MODULE__)
  end

  test "ambiguous ACK never retries or claims admission", %{options: options} do
    Req.Test.expect(__MODULE__, fn conn ->
      Plug.Conn.send_resp(conn, 503, "secret provider details")
    end)

    assert {:error, :interaction_ack_uncertain} = Interactions.handle(options, payload())

    assert {:error, {:interaction_already_attempted, {:error, :interaction_ack_uncertain}}} =
             Interactions.handle(options, payload())

    refute_receive {:admitted, _, _, _}
    Req.Test.verify!(__MODULE__)
  end

  test "sender restrictions, expiration and restart ambiguity fail before callback",
       %{options: options, clock: clock, gate: gate} do
    p = payload()

    assert {:error, :interaction_forbidden} =
             Interactions.handle(options, put_in(p, ["member", "user", "id"], "999"))

    old = %{p | "id" => to_string(Bitwise.bsl(@base - @epoch, 22))}
    assert {:error, :interaction_expired_or_restart_uncertain} = Interactions.handle(options, old)
    Agent.update(clock, fn _ -> @base + 3001 end)
    assert {:error, :interaction_expired_or_restart_uncertain} = Interactions.handle(options, p)
    assert :sys.get_state(gate).attempts == %{}
  end
end
