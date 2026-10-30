defmodule WebApp.Channels.Telegram.TextTest do
  use ExUnit.Case, async: true
  alias WebApp.Channels.Telegram.{Client, Poller, Render}

  test "plain text rendering respects UTF16 and normalization trusts actual sender only" do
    text = String.duplicate("😀<&", 2_001)
    assert Enum.join(Render.parts(text)) == text

    assert Enum.all?(
             Render.parts(text),
             &(byte_size(:unicode.characters_to_binary(&1, :utf8, {:utf16, :little})) <= 8_192)
           )

    assert {:ok, event} =
             Poller.normalize(%{
               "update_id" => 11,
               "message" => %{
                 "from" => %{"id" => 7},
                 "forward_from" => %{"id" => 99},
                 "chat" => %{"id" => -9},
                 "message_id" => 22,
                 "text" => "<unescaped>",
                 "message_thread_id" => 8
               }
             })

    assert event.actor_key == "7"
    assert event.thread_key == "8"
    assert event.cursor == "12"
    assert {:error, {:rejected, :unsupported_operation}} = Client.send(%{}, %{}, "upload", %{})
  end
end
