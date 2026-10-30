defmodule WebApp.Channels.Discord.Events do
  @moduledoc "Normalizes authenticated Gateway dispatches; actor identity comes from Discord, never command text."

  def normalize(name, payload, sequence \\ nil)

  def normalize(:MESSAGE_UPDATE, {_old, updated}, sequence),
    do: normalize(:MESSAGE_UPDATE, updated, sequence)

  def normalize(name, payload, sequence) when name in [:MESSAGE_CREATE, :MESSAGE_UPDATE] do
    author = field(payload, :author) || %{}

    cond do
      field(author, :bot) == true ->
        {:ignore, :bot_message}

      not is_nil(field(payload, :webhook_id)) ->
        {:ignore, :webhook_message}

      true ->
        event(
          name,
          payload,
          %{
            actor_key: stringify(field(author, :id)),
            external_message_key: stringify(field(payload, :id)),
            text: field(payload, :content) || "",
            metadata: %{
              mentions: Enum.map(field(payload, :mentions) || [], &stringify(field(&1, :id))),
              attachments: attachments(field(payload, :attachments) || [], payload)
            }
          },
          sequence
        )
    end
  end

  def normalize(:INTERACTION_CREATE, payload, sequence) do
    member = field(payload, :member) || %{}
    actor = field(payload, :user) || field(member, :user) || %{}
    data = field(payload, :data) || %{}
    # Interaction tokens are credentials and must not enter persisted event metadata.
    event(
      :INTERACTION_CREATE,
      payload,
      %{
        actor_key: stringify(field(actor, :id)),
        external_message_key: stringify(field(payload, :id)),
        text: interaction_text(data, field(payload, :type)),
        metadata: %{
          interaction_id: stringify(field(payload, :id)),
          interaction_type: field(payload, :type)
        }
      },
      sequence
    )
  end

  def normalize(name, payload, sequence)
      when name in [:MESSAGE_REACTION_ADD, :MESSAGE_REACTION_REMOVE] do
    emoji = field(payload, :emoji) || %{}

    event(
      name,
      payload,
      %{
        actor_key: stringify(field(payload, :user_id)),
        external_message_key: stringify(field(payload, :message_id)),
        text: "",
        metadata: %{
          emoji: field(emoji, :name),
          emoji_id: stringify(field(emoji, :id)),
          removed: name == :MESSAGE_REACTION_REMOVE
        }
      },
      sequence
    )
  end

  # Discord delete dispatches contain no authenticated actor. Do not invent one.
  def normalize(:MESSAGE_DELETE, _, _), do: {:ignore, :actor_unavailable}
  def normalize(_, _, _), do: {:ignore, :unsupported_event}

  defp event(name, payload, attrs, sequence) do
    channel = stringify(field(payload, :channel_id))

    if "" in [channel, attrs.actor_key, attrs.external_message_key] do
      {:error, :missing_provider_identity}
    else
      kind =
        case name do
          :MESSAGE_CREATE -> "message"
          :MESSAGE_UPDATE -> "edit"
          :INTERACTION_CREATE -> "interaction"
          _ -> "reaction"
        end

      fingerprint =
        :crypto.hash(
          :sha256,
          :erlang.term_to_binary(
            {name, attrs,
             if(name in [:INTERACTION_CREATE, :MESSAGE_CREATE], do: nil, else: sequence)}
          )
        )
        |> Base.url_encode64(padding: false)

      {:ok,
       Map.merge(attrs, %{
         event_key:
           "discord:#{name}:#{if name == :MESSAGE_CREATE, do: attrs.external_message_key, else: fingerprint}",
         kind: kind,
         channel_key: channel,
         source_channel_key: channel,
         guild_key: stringify(field(payload, :guild_id)),
         thread_key: "",
         cursor: stringify(sequence)
       })}
    end
  end

  defp interaction_text(data, type) do
    name = field(data, :name) || field(data, :custom_id) || ""
    name = if type == 2, do: "/" <> name, else: name
    options = field(data, :options) || []

    Enum.reduce(options, name, fn option, text ->
      text <> " " <> (field(option, :name) || "") <> ":" <> Jason.encode!(field(option, :value))
    end)
  end

  defp attachments(items, payload) do
    Enum.take(items, 10)
    |> Enum.map(fn item ->
      %{
        provider: "discord",
        channel_id: stringify(field(payload, :channel_id)),
        message_id: stringify(field(payload, :id)),
        id: stringify(field(item, :id)),
        url: field(item, :url),
        filename: field(item, :filename),
        size: field(item, :size),
        content_type: field(item, :content_type)
      }
    end)
  end

  defp field(map, key), do: Map.get(map, key, Map.get(map, Atom.to_string(key)))
  defp stringify(nil), do: ""
  defp stringify(value), do: to_string(value)
end
