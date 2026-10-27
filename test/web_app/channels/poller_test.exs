defmodule WebApp.Channels.PollerTest do
  use ExUnit.Case, async: false
  alias WebApp.Channels
  alias WebApp.Channels.{Attempt, Binding, Connection, Delivery, Event, Part, Worker}
  alias WebApp.Channels.Telegram.Poller
  alias WebApp.Data.Repo

  setup do
    clear()
    start_supervised!(WebApp.ChannelsIngress)
    Application.put_env(:web_app, :telegram_ingress, WebApp.ChannelsIngress)
    Application.put_env(:web_app, :telegram_req_options, plug: {Req.Test, __MODULE__})
    Req.Test.set_req_test_to_shared()
    WebApp.Settings.put_secret(%{"key" => "poller.test", "value" => "private"})

    on_exit(fn ->
      Worker.flush()
      clear()
      Application.delete_env(:web_app, :telegram_ingress)
      Application.delete_env(:web_app, :telegram_req_options)
      WebApp.Settings.delete_secret("poller.test")
    end)

    :ok
  end

  defp clear do
    Worker.run(fn ->
      for schema <- [Attempt, Part, Delivery, Event, Binding, Connection],
          do: Repo.delete_all(schema)
    end)
  end

  test "transient admission failure stops the batch and never acknowledges a higher offset" do
    owner = self()

    updates =
      Enum.map([100, 101], fn id ->
        %{
          update_id: id,
          message: %{from: %{id: 7}, chat: %{id: -9}, message_id: id, text: "/status"}
        }
      end)

    Req.Test.stub(__MODULE__, fn conn ->
      {:ok, body, conn} = Plug.Conn.read_body(conn)
      payload = Jason.decode!(body)
      assert payload["timeout"] == 10
      send(owner, {:fetch_offset, payload["offset"]})
      Req.Test.json(conn, %{ok: true, result: updates})
    end)

    {:ok, c} =
      Channels.configure_connection(%{
        "provider" => "telegram",
        "label" => "Polling",
        "secret_ref" => "poller.test",
        "mode" => "polling",
        "allowed_sender_ids" => ["7"],
        "allowed_destination_ids" => ["-9"]
      })

    {:ok, c} =
      Worker.run(fn ->
        Channels.update(c, %{
          enabled: true,
          state: "connected",
          bot_id: "pollerBot",
          credential_fingerprint: WebApp.Channels.Credentials.fingerprint("private")
        })
      end)

    poller = start_supervised!({Poller, c})
    assert_receive {:fetch_offset, 0}
    assert :sys.get_state(poller).offset == 0
    assert Channels.status(c.id).cursor == nil
    assert Agent.get(WebApp.ChannelsIngress, & &1) == ["telegram:100"]
    assert Repo.aggregate(Event, :count) == 0

    send(poller, :poll)
    assert_receive {:fetch_offset, 0}
    assert :sys.get_state(poller).offset == 102
    assert Channels.status(c.id).cursor == "102"

    assert Agent.get(WebApp.ChannelsIngress, & &1) == [
             "telegram:100",
             "telegram:100",
             "telegram:101"
           ]

    assert Repo.aggregate(Event, :count) == 2
    Channels.disconnect(c.id)
    stop_supervised!(Poller)
  end
end
