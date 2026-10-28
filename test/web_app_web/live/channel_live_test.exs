defmodule WebAppWeb.ChannelLiveTest do
  use WebAppWeb.ConnCase, async: false

  import Phoenix.LiveViewTest

  alias WebApp.{Channels, Settings}
  alias WebApp.Channels.{Binding, Connection, Delivery, Event, Worker}
  alias WebApp.Data.Repo

  setup :authenticate_administrator

  setup do
    clear()
    Application.put_env(:web_app, :telegram_req_options, plug: {Req.Test, __MODULE__})
    Req.Test.set_req_test_to_shared()

    Req.Test.stub(__MODULE__, fn conn ->
      case Path.basename(conn.request_path) do
        "getMe" -> Req.Test.json(conn, %{ok: true, result: %{id: 123, is_bot: true}})
        "getUpdates" -> Req.Test.json(conn, %{ok: true, result: []})
      end
    end)

    on_exit(fn ->
      for c <- Channels.list_connections(), do: Channels.disconnect(c.id)
      Worker.flush()
      clear()
      Settings.delete_secret("channels.telegram.botToken")
      Application.delete_env(:web_app, :telegram_req_options)
    end)

    :ok
  end

  test "administrator authentication is required" do
    assert {:error, {:redirect, %{to: "/login"}}} = live(build_conn(), "/settings/channels")
  end

  test "integration menu shows only a token and allow list and keeps provider forms separate", %{
    conn: conn
  } do
    {:ok, view, _} = live(conn, "/settings/channels")
    assert has_element?(view, "#integration-telegram[aria-current=page]")
    assert has_element?(view, "#connection_bot_token[type=password][required]")
    assert has_element?(view, "#connection_allow_list")

    assert view
           |> element("#channel-connection-form")
           |> render()
           |> LazyHTML.from_fragment()
           |> LazyHTML.query("input, textarea, select")
           |> Enum.count() == 2

    refute has_element?(view, "#channel-provider-options")
    refute has_element?(view, "#channel-bindings")
    refute has_element?(view, "#channel-deliveries")

    view
    |> form("#channel-connection-form",
      connection: %{bot_token: "private-token", allow_list: "123, 456\n123"}
    )
    |> render_submit()

    [connection] = Channels.list_connections()
    assert connection.provider == "telegram"
    assert connection.allowed_sender_ids == ["123", "456"]
    assert connection.state == "connected"
    assert has_element?(view, "#integration-status", "Connected")
    assert has_element?(view, "#connection_bot_token[value='']")
    refute has_element?(view, "#channel-settings", "private-token")

    view |> element("#integration-discord") |> render_click()
    assert_patch(view, "/settings/channels?integration=discord")
    assert has_element?(view, "#integration-discord[aria-current=page]")
    assert has_element?(view, "#integration-heading", "Discord")
    assert has_element?(view, "#connection_bot_token[required]")
    refute has_element?(view, "#connection_allow_list", "123")

    view |> element("#integration-telegram") |> render_click()
    assert has_element?(view, "#connection_allow_list", "123")
    refute has_element?(view, "#connection_bot_token[required]")
    view |> form("#channel-connection-form", connection: %{allow_list: "789"}) |> render_submit()
    assert [%{id: id, allowed_sender_ids: ["789"]}] = Channels.list_connections()
    assert id == connection.id
    assert {:ok, "private-token"} = Settings.fetch_secret(connection.secret_ref)
  end

  test "invalid IDs and missing tokens do not save and never echo the token", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings/channels")

    for ids <- [" , \n", "*"] do
      view
      |> form("#channel-connection-form",
        connection: %{bot_token: "private-token", allow_list: ids}
      )
      |> render_submit()

      assert has_element?(view, "#channel-form-error", "exact user ID"),
             render(element(view, "#channel-form-error"))

      assert has_element?(view, "#connection_bot_token[value='']")
      assert Channels.list_connections() == []
    end

    render_submit(view, "configure", %{
      "connection" => %{"bot_token" => "", "allow_list" => "123"}
    })

    assert has_element?(view, "#channel-form-error", "Enter a bot token")
    assert Channels.list_connections() == []
  end

  defp clear do
    Worker.run(fn ->
      for schema <- [Delivery, Event, Binding, Connection], do: Repo.delete_all(schema)
    end)
  end
end
