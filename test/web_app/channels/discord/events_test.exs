defmodule WebApp.Channels.Discord.EventsTest do
  use ExUnit.Case, async: true
  alias WebApp.Channels.Discord.{Events, Gateway}

  test "message normalization preserves provider identity and stable create dedupe across sessions" do
    payload = %{
      "id" => "30",
      "channel_id" => "20",
      "guild_id" => "10",
      "author" => %{"id" => "40"},
      "content" => "hello",
      "mentions" => [%{"id" => "99"}],
      "thread_id" => "not-a-discord-message-field",
      "attachments" => [
        %{"id" => "50", "url" => "https://cdn.discordapp.com/attachments/1/2/a.ogg", "size" => 99}
      ]
    }

    assert {:ok, event} = Events.normalize(:MESSAGE_CREATE, payload, "session:1")
    assert event.actor_key == "40"
    assert event.channel_key == "20"
    assert event.source_channel_key == "20"
    assert event.thread_key == ""
    assert event.metadata.mentions == ["99"]
    assert event.guild_key == "10"
    assert event.kind == "message"
    assert [%{id: "50", size: 99}] = event.metadata.attachments
    assert {:ok, %{event_key: key}} = Events.normalize(:MESSAGE_CREATE, payload, "newsession:2")
    assert event.event_key == key

    assert {:ignore, :bot_message} =
             Events.normalize(:MESSAGE_CREATE, put_in(payload, ["author", "bot"], true))

    assert {:ignore, :webhook_message} =
             Events.normalize(:MESSAGE_CREATE, Map.put(payload, "webhook_id", "88"))
  end

  test "interactions derive actor and never persist the interaction token" do
    payload = %{
      "id" => "1",
      "channel_id" => "2",
      "type" => 2,
      "member" => %{"user" => %{"id" => "3"}},
      "token" => "must-not-persist",
      "data" => %{"name" => "ask", "options" => [%{"name" => "message", "value" => "hi"}]}
    }

    assert {:ok, event} = Events.normalize(:INTERACTION_CREATE, payload)
    assert event.actor_key == "3"
    assert event.text == "/ask message:\"hi\""
    refute inspect(event) =~ "must-not-persist"
  end

  test "edits and reactions have cursor-scoped dedupe, anonymous deletes fail closed" do
    payload = %{id: 3, channel_id: 2, author: %{id: 1}, content: "edit"}
    assert {:ok, first} = Events.normalize(:MESSAGE_UPDATE, {nil, payload}, "s:2")
    assert {:ok, second} = Events.normalize(:MESSAGE_UPDATE, {nil, payload}, "s:3")
    refute first.event_key == second.event_key
    assert first.kind == "edit"

    assert {:ok, %{kind: "reaction", actor_key: "1"}} =
             Events.normalize(
               :MESSAGE_REACTION_ADD,
               %{message_id: 3, channel_id: 2, user_id: 1, emoji: %{name: "👍"}},
               "s:4"
             )

    assert {:ignore, :actor_unavailable} =
             Events.normalize(:MESSAGE_DELETE, %{id: 3, channel_id: 2})

    assert {:error, :missing_provider_identity} =
             Events.normalize(:MESSAGE_CREATE, %{id: 3, channel_id: 2})
  end

  test "Gateway owns a supervisor lifecycle with connection-scoped options" do
    assert %{type: :supervisor, start: {Gateway, :start_link, [_]}} = Gateway.child_spec(%{id: 1})
    assert {:error, :connection_disabled} = Gateway.start_link(%{enabled: false})

    assert {:ok, {%{strategy: :rest_for_one}, [gate, child]}} =
             Gateway.init({%{id: 42, epoch: 7}, fn -> "MTIz.fake.signature" end})

    assert {WebApp.Channels.Discord.Interactions, :start_link, [_]} = gate.start
    assert {Nostrum.Bot, :init, [{options, _supervisor_options}]} = child.start
    assert options.channel_connection_id == 42
    assert options.channel_connection_epoch == 7
    assert options.name == "channel:42"
    assert :message_content in options.intents
    assert options.wrapped_token.() == "MTIz.fake.signature"

    assert %{privileged_intents: [:message_content]} = Gateway.diagnostics()
  end
end
