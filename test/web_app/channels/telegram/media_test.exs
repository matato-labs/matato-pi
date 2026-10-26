defmodule WebApp.Channels.Telegram.MediaTest do
  use ExUnit.Case, async: true
  alias WebApp.Channels.Telegram.Media

  test "largest photo, exact message/chat identities, caption handled separately, album ID only" do
    message = %{
      "chat" => %{"id" => -20},
      "message_id" => 30,
      "caption" => "caption",
      "media_group_id" => "album",
      "photo" => [
        %{"file_id" => "small", "width" => 10, "height" => 10},
        %{"file_id" => "large", "width" => 100, "height" => 100}
      ]
    }

    assert %{
             "media_group_id" => "album",
             "attachments" => [
               %{
                 "file_id" => "large",
                 "kind" => "photo",
                 "channel_id" => "-20",
                 "message_id" => "30"
               }
             ]
           } = Media.metadata(message)

    refute Map.has_key?(Media.metadata(message), "caption")
  end

  test "all Telegram media kinds are projected without paths, URLs, or duplicate animation documents" do
    for kind <- ["document", "animation", "sticker", "video", "video_note", "audio", "voice"] do
      message = %{
        "chat" => %{"id" => 20},
        "message_id" => 30,
        kind => %{"file_id" => "opaque", "file_path" => "/unsafe", "url" => "https://unsafe"}
      }

      assert %{"attachments" => [%{"file_id" => "opaque", "kind" => ^kind} = item]} =
               Media.metadata(message)

      refute Map.has_key?(item, "file_path")
      refute Map.has_key?(item, "url")
    end

    both = %{"animation" => %{"file_id" => "same"}, "document" => %{"file_id" => "same"}}
    assert %{"attachments" => [%{"kind" => "animation"}]} = Media.metadata(both)
    assert %{"attachments" => []} = Media.metadata(%{})
  end
end
