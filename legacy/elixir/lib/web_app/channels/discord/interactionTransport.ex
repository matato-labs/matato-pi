defmodule WebApp.Channels.Discord.InteractionTransport do
  @moduledoc """
  One-shot documented interaction callback. No Gateway HTTP signature is invented.
  Uses Nostrum's endpoint constant, not its Ratelimiter: the pinned Ratelimiter
  requeues abnormal closes and logs request.route (which contains the interaction
  token). Neither behavior is safe for this credential-bearing, single-use ACK.
  """
  def respond(id, token, response) do
    options = Application.get_env(:web_app, :discord_interaction_req_options, [])

    case Req.post(
           Keyword.merge(options,
             url:
               "https://discord.com/api/v10" <> Nostrum.Constants.interaction_callback(id, token),
             json: response,
             retry: false,
             redirect: false,
             receive_timeout: 2000,
             connect_options: [timeout: 1000]
           )
         ) do
      {:ok, %{status: status}} when status in [200, 204] -> :ok
      {:ok, %{status: status}} when status in 400..499 -> {:error, :interaction_ack_rejected}
      _ -> {:error, :interaction_ack_uncertain}
    end
  rescue
    _ -> {:error, :interaction_ack_uncertain}
  end
end
