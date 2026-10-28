defmodule WebApp.Channels.NativeTest do
  use ExUnit.Case, async: true
  alias WebApp.Channels.Native

  test "legacy configuration cannot enable native actions or role changes" do
    connection = %{
      provider: "discord",
      config: %{
        "native_actions" => ~w(channel_info edit pin add_role remove_role),
        "native_role_ids" => ["55"],
        "native_member_ids" => ["7"]
      }
    }

    assert Native.capabilities(connection) == []
    assert Native.capabilities(connection, %{guild_key: "42"}) == []

    for action <- ~w(channel_info member_info search_members edit pin add_role remove_role) do
      assert {:error, :unsupported_action} = Native.perform(%{}, %{"action" => action})

      assert {:error, {:rejected, :unsupported_action}} =
               Native.send(connection, %{channel_key: "9"}, action, %{})
    end
  end
end
