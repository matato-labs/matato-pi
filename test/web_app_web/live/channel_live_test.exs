defmodule WebAppWeb.ChannelLiveTest do
  use WebAppWeb.ConnCase, async: false

  import Phoenix.LiveViewTest
  import Ecto.Query

  alias WebApp.{Channels, Settings}
  alias WebApp.Channels.{Binding, Connection, Delivery}
  alias WebApp.Data.Repo

  setup :authenticate_administrator

  setup do
    clean_connections()
    on_exit(&clean_connections/0)
    :ok = Settings.put_secret(%{key: "channels.testToken", value: "never-show-this-token"})
    on_exit(fn -> Settings.delete_secret("channels.testToken") end)
    :ok
  end

  test "administrator authentication is required" do
    assert {:error, {:redirect, %{to: "/login"}}} = live(build_conn(), "/settings/channels")
  end

  test "starts disabled and references only encrypted secret names", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings/channels")
    assert has_element?(view, "#channel-settings")
    assert has_element?(view, "#connections-empty")
    assert has_element?(view, "#bindings-empty")
    assert has_element?(view, "#deliveries-empty")
    assert has_element?(view, "#connection_secret_ref option[value='channels.testToken']")
    refute has_element?(view, "#channel-settings", "never-show-this-token")
    refute has_element?(view, "#connection_enabled[checked]")
    refute has_element?(view, "input[type=password]")

    view |> form("#channel-connection-form", connection: attrs()) |> render_submit()
    [connection] = Channels.list_connections()
    refute connection.enabled
    assert connection.provider == "telegram"
    assert connection.mode == "polling"
    assert connection.allowed_sender_ids == ["123", "456"]
    assert connection.allowed_destination_ids == ["-100"]
    assert has_element?(view, "#connect-#{connection.id}[disabled]")
    assert has_element?(view, "#health-#{connection.id}", "disconnected")
    assert has_element?(view, "#flash-info", "No live connection is implied")

    view |> element("#edit-#{connection.id}") |> render_click()
    assert has_element?(view, "#channel-editing")
    assert has_element?(view, "#connection_label[value='Private bot']")

    view
    |> form("#channel-connection-form", connection: %{label: "Renamed bot"})
    |> render_submit()

    assert [%{id: id, label: "Renamed bot"}] = Channels.list_connections()
    assert id == connection.id
  end

  test "empty policies and invalid configurations do not create connections", %{conn: conn} do
    {:ok, view, _} = live(conn, "/settings/channels")

    render_submit(view, "configure", %{
      "connection" => Map.put(attrs(), "allowed_sender_ids", " , \n")
    })

    assert has_element?(view, "#channel-form-error", "at least one exact sender")
    assert Channels.list_connections() == []

    view
    |> form("#channel-connection-form", connection: Map.put(attrs(), "allowed_sender_ids", "*"))
    |> render_submit()

    assert has_element?(view, "#channel-form-error", "not saved")
    assert has_element?(view, "#channel-connection-form .text-error")
    assert Channels.list_connections() == []
  end

  test "missing secrets prevent configuration and a connection error is not success", %{
    conn: conn
  } do
    {:ok, connection} = Channels.configure_connection(connection_attrs())
    :ok = Settings.delete_secret("channels.testToken")
    {:ok, view, _} = live(conn, "/settings/channels")
    assert has_element?(view, "#channel-secrets-empty")
    assert has_element?(view, "#save-channel-connection[disabled]")
    view |> element("#connect-#{connection.id}") |> render_click()
    assert has_element?(view, "#flash-error", "request failed")
    assert has_element?(view, "#health-#{connection.id}", "disconnected")
  end

  test "Discord uses Gateway only and editing preserves unrelated configuration", %{conn: conn} do
    {:ok, connection} =
      Channels.configure_connection(
        Map.merge(connection_attrs(), %{
          "provider" => "discord",
          "mode" => "gateway",
          "config" => %{
            "custom" => %{"enabled" => false},
            "id" => "not-a-connection-id",
            "public_key" => String.duplicate("ab", 32),
            "native_actions" => ["pin"]
          }
        })
      )

    {:ok, view, _} = live(conn, "/settings/channels")
    view |> element("#edit-#{connection.id}") |> render_click()
    assert has_element?(view, "#connection_id[value='#{connection.id}']")
    assert has_element?(view, "#connection_provider option[value='discord'][selected]")

    assert has_element?(
             view,
             "#connection_mode option[value='gateway'][selected]",
             "Discord Gateway"
           )

    assert has_element?(view, "#connection_mode option[value='polling']", "Telegram polling")
    assert has_element?(view, "#connection_native_actions", "pin")
    refute has_element?(view, "#connection_mode option[value='webhook']")
    refute has_element?(view, "#connection_public_key")
    refute has_element?(view, "#connection_webhook_secret_ref")

    view
    |> form("#channel-connection-form",
      connection: %{
        native_actions: "fetch_messages, edit",
        native_role_ids: "300",
        native_member_ids: "123"
      }
    )
    |> render_submit()

    assert has_element?(view, "#flash-info", "Configuration saved")
    refute has_element?(view, "#channel-editing")
    updated = Channels.status(connection.id)
    assert updated.provider == "discord"
    assert updated.mode == "gateway"
    assert updated.allowed_sender_ids == connection.allowed_sender_ids
    assert updated.allowed_destination_ids == connection.allowed_destination_ids
    config = updated.config
    refute Map.has_key?(config, "public_key")
    refute Map.has_key?(config, "webhook_secret_ref")
    assert config["native_actions"] == ["fetch_messages", "edit"]
    assert config["native_role_ids"] == ["300"]
    assert config["native_member_ids"] == ["123"]
    assert config["custom"] == %{"enabled" => false}
    assert config["id"] == "not-a-connection-id"
  end

  test "bindings reset with an epoch fence and delivery uncertainty is distinct from failure", %{
    conn: conn
  } do
    {:ok, connection} = Channels.configure_connection(connection_attrs())

    binding =
      Repo.insert!(%Binding{
        connection_id: connection.id,
        channel_key: "-100",
        scope_key: "private",
        epoch: 3
      })

    uncertain = delivery(connection.id, binding.id, "uncertain")
    failed = delivery(connection.id, binding.id, "failed")
    {:ok, view, _} = live(conn, "/settings/channels")
    assert has_element?(view, "#delivery-state-#{uncertain.id}.text-warning", "uncertain")
    assert has_element?(view, "#delivery-state-#{failed.id}.text-error", "failed")
    assert has_element?(view, "#deliveries-#{uncertain.id}", "Do not resend blindly")
    view |> element("#reset-binding-#{binding.id}") |> render_click()

    assert [%{id: old_id, state: "retired", epoch: 3}, %{id: new_id, state: "active", epoch: 4}] =
             Channels.list_bindings()

    assert old_id == binding.id
    render_click(view, "reset_binding", %{"id" => to_string(binding.id), "epoch" => "3"})
    assert has_element?(view, "#flash-error", "could not be reset")
    view |> element("#refresh-channels") |> render_click()
    assert has_element?(view, "#reset-binding-#{binding.id}[disabled]")
    assert has_element?(view, "#reset-binding-#{new_id}[phx-value-epoch='4']")
  end

  defp clean_connections do
    ids =
      Repo.all(from(c in Connection, where: c.secret_ref == "channels.testToken", select: c.id))

    Repo.delete_all(from(d in Delivery, where: d.connection_id in ^ids))
    Repo.delete_all(from(b in Binding, where: b.connection_id in ^ids))
    Repo.delete_all(from(c in Connection, where: c.id in ^ids))
  end

  defp attrs do
    %{
      "provider" => "telegram",
      "label" => "Private bot",
      "secret_ref" => "channels.testToken",
      "mode" => "polling",
      "allowed_sender_ids" => "123, 456\n123",
      "allowed_destination_ids" => "-100"
    }
  end

  defp connection_attrs do
    attrs()
    |> Map.merge(%{
      "enabled" => true,
      "allowed_sender_ids" => ["123"],
      "allowed_destination_ids" => ["-100"]
    })
  end

  defp delivery(connection_id, binding_id, state) do
    Repo.insert!(%Delivery{
      connection_id: connection_id,
      binding_id: binding_id,
      source_key: "test:#{state}",
      purpose: "reply",
      connection_epoch: 1,
      binding_epoch: 3,
      destination: %{"channel_key" => "-100"},
      state: state,
      error: "Provider diagnostic"
    })
  end
end
