defmodule WebApp.Channels.Discord.Gateway do
  @moduledoc """
  Per-connection Nostrum supervisor. Nostrum owns Gateway identify, intents,
  heartbeat acknowledgements, reconnect and session resume. Terminating this
  child terminates its shards; reconnect uses the connection's new epoch.
  No global token configuration or auto-joining voice channels.
  """
  use Supervisor

  alias WebApp.Channels.Discord.Consumer

  def start_link(connection) do
    with true <- connection.enabled,
         {:ok, token} <- WebApp.Channels.Credentials.fetch(connection) do
      Supervisor.start_link(__MODULE__, {connection, fn -> token end})
    else
      false -> {:error, :connection_disabled}
      {:error, _} -> {:error, :credential_unavailable}
    end
  end

  @impl true
  def init({connection, wrapped_token}) do
    options = %{
      name: "channel:#{connection.id}",
      consumer: Consumer,
      wrapped_token: wrapped_token,
      intents: [
        :guilds,
        :guild_voice_states,
        :guild_messages,
        :direct_messages,
        :guild_message_reactions,
        :direct_message_reactions,
        :message_content
      ],
      channel_connection_id: connection.id,
      channel_connection_epoch: connection.epoch,
      voice_auto_connect: false,
      log_full_events: false,
      log_dispatch_events: false
    }

    voice =
      {DynamicSupervisor,
       name: WebApp.Channels.Discord.LiveVoice.supervisor_name(connection),
       strategy: :one_for_one,
       max_children: 4}

    Supervisor.init(
      [{WebApp.Channels.Discord.Interactions, connection}, {Nostrum.Bot, options}, voice],
      strategy: :rest_for_one
    )
  end

  def diagnostics do
    %{
      gateway: :supported,
      library: "nostrum",
      privileged_intents: [:message_content],
      required_permissions: [:view_channel, :send_messages, :read_message_history],
      optional_permissions: [:attach_files, :add_reactions, :send_messages_in_threads],
      notes:
        "Enable Message Content intent in the Discord developer portal; channel/thread overrides can deny access. 401 means invalid token; 403 means missing access or permissions.",
      live_voice: %{
        implemented: true,
        live_verified: false,
        activation: :explicit_policy_and_actions
      }
    }
  end
end
