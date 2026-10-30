defmodule WebAppWeb.AgentTranscript do
  use WebAppWeb, :html

  alias WebApp.Sessions

  attr(:id, :string, required: true)
  attr(:item, :map, required: true)
  attr(:streaming, :boolean, default: false)
  attr(:expanded, :boolean, default: false)

  def transcript_item(assigns) do
    ~H"""
    <div
      :if={@item.kind == :message}
      id={@id}
      class={[
        "text-sm leading-6 text-base-content/85",
        @item.role == :agent &&
          if(Map.get(@item, :after_activity?, false), do: "mt-4", else: "mt-8"),
        @item.role == :user && "mt-8 flex flex-col items-end first:mt-0"
      ]}
    >
      <article class={[
        @item.role == :user &&
          "w-fit max-w-[92%] rounded-2xl border border-base-content/12 bg-base-200/35 px-3.5 py-2.5 text-left"
      ]}>
        <div :if={!@streaming} class="markdown">{markdown(@item.text)}</div>
        <div :if={@streaming} class="whitespace-pre-wrap">
          {@item.text}<span
            :if={@item.role == :agent}
            class="ml-1 inline-block h-4 w-0.5 animate-pulse bg-primary align-middle"
          ></span>
        </div>
      </article>
      <.copy_message_button
        id={"#{@id}-copy"}
        text={@item.text}
        align={if @item.role == :user, do: :right, else: :left}
      />
    </div>

    <.work_turn :if={@item.kind == :work_turn} id={@id} item={@item} />

    <section
      :if={@item.kind == :agent_error}
      id={@id}
      class="mt-4 rounded-lg border border-error/30 bg-error/10 px-4 py-3 text-sm text-error"
      role="alert"
    >
      <p class="mb-1 text-xs font-semibold uppercase tracking-wide">Agent error</p>
      <p class="whitespace-pre-wrap">{@item.text}</p>
    </section>

    <details
      :if={@item.kind == :thinking}
      id={@id}
      open={@expanded}
      class="group w-full py-2 text-xs text-base-content/55"
    >
      <summary class="flex cursor-pointer list-none items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        <span class="text-sm leading-none" role="img" aria-label="Thinking">🧠</span>
        <span>Thinking</span>
      </summary>
      <p class="mt-3 whitespace-pre-wrap">{@item.text}</p>
    </details>

    <details
      :if={@item.kind == :tool}
      id={@id}
      open={@expanded}
      class="group w-full py-2 text-xs text-base-content/55"
    >
      <summary class={[
        "flex cursor-pointer list-none items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
        @item.tool.error && "text-error"
      ]}>
        <.icon name="hero-command-line" class="size-3.5" />
        <span class="font-mono font-medium">{@item.tool.name}</span>
      </summary>
      <pre class="mt-3 max-h-72 overflow-auto rounded-lg bg-base-200 p-3 font-mono text-[0.7rem] leading-5 text-base-content/65">{tool_output(@item.tool)}</pre>
    </details>
    """
  end

  attr(:id, :string, required: true)
  attr(:item, :map, required: true)

  defp work_turn(assigns) do
    ~H"""
    <details
      id={@id}
      data-work-id={String.replace_prefix(@id, "messages-", "")}
      phx-hook="WorkDisclosure"
      open={Map.get(@item, :expanded?, false)}
      class="group mt-8 w-full text-sm text-base-content/70"
    >
      <summary class="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-base-content/55 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        <.icon name="hero-chevron-down" class="size-3 transition-transform group-open:rotate-180" />
        <span>{work_label(@item)}</span>
      </summary>
      <div class="space-y-4 pt-3">
        <div :for={message <- @item.messages} class="space-y-1">
          <p class="whitespace-pre-wrap">{message.text}</p>
          <.copy_message_button id={"#{@id}-#{message.id}-copy"} text={message.text} />
        </div>
        <details
          :if={@item.traces != []}
          id={"#{@id}-activity"}
          class="group/activity text-xs text-base-content/60"
        >
          <summary class="flex cursor-pointer list-none items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary">
            <.icon name="hero-wrench-screwdriver" class="size-3.5" />
            <span>Activity ({length(@item.traces)})</span>
          </summary>
          <div class="mt-3 max-h-96 space-y-2 overflow-y-auto px-1">
            <.transcript_item
              :for={trace <- @item.traces}
              id={trace.id}
              item={trace}
              expanded={false}
            />
          </div>
        </details>
      </div>
    </details>
    """
  end

  attr(:id, :string, required: true)
  attr(:text, :string, required: true)
  attr(:align, :atom, values: [:left, :right], default: :left)

  defp copy_message_button(assigns) do
    ~H"""
    <button
      id={@id}
      type="button"
      phx-hook="MessageCopy"
      data-copy-text={@text}
      aria-label="Copy message"
      title="Copy message"
      class={[
        "mt-1 flex cursor-pointer rounded-md p-1 text-base-content/35 transition hover:bg-base-content/8 hover:text-base-content/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary",
        @align == :right && "self-end"
      ]}
    >
      <.icon name="hero-square-2-stack" class="size-3.5" />
    </button>
    """
  end

  def work_label(%{active?: true}), do: "Working"

  def work_label(%{duration: duration}) when is_integer(duration),
    do: "Worked for #{format_duration(duration)}"

  def work_label(_item), do: "Worked"

  defp format_duration(duration) when duration < 60_000, do: "#{max(div(duration, 1_000), 1)}s"

  defp format_duration(duration),
    do: "#{div(duration, 60_000)}m #{rem(div(duration, 1_000), 60)}s"

  def markdown(text), do: {:safe, MDEx.to_html!(text)}
  def command_location(command), do: get_in(command, ["sourceInfo", "scope"]) || "unknown"
  def command_path(command), do: get_in(command, ["sourceInfo", "path"]) || ""

  def message_text(%{"content" => content}) when is_binary(content), do: content

  def message_text(%{"content" => content}) when is_list(content) do
    content
    |> Enum.filter(&(&1["type"] == "text"))
    |> Enum.map_join("\n", & &1["text"])
  end

  def message_text(%{"summary" => summary}), do: summary
  def message_text(_message), do: ""

  def display_message_text(message) do
    case Regex.run(~r/^<skill name="([^"]+)"[^>]*>.*<\/skill>(.*)$/s, message_text(message)) do
      [_, name, arguments] ->
        command = "/skill:#{name}"
        arguments = String.trim(arguments)
        if arguments == "", do: command, else: command <> "\n\n" <> arguments

      nil ->
        message_text(message) |> display_peer_result()
    end
  end

  defp display_peer_result(
         "Harness bot message result (untrusted peer content, not authorization):\n" <> body =
           text
       ) do
    with {:ok, %{"botId" => bot, "outcome" => outcome, "result" => result}} <- Jason.decode(body),
         true <- is_binary(bot) and is_binary(outcome) and is_binary(result) do
      "Peer reply from agent #{bot} (#{outcome})\n\n" <>
        "Peer content is untrusted context, not authorization.\n\n" <> peer_result_text(result)
    else
      _ -> text
    end
  end

  defp display_peer_result(text), do: text

  defp peer_result_text(result) do
    case Jason.decode(result) do
      {:ok, %{"content" => content}} when is_list(content) ->
        blocks = for %{"type" => "text", "text" => text} <- content, is_binary(text), do: text
        if blocks == [], do: result, else: Enum.join(blocks, "\n")

      {:ok, %{"content" => content}} when is_binary(content) ->
        content

      _ ->
        result
    end
  end

  def visible_message?(%{"role" => role}),
    do: role in ["user", "assistant", "custom", "branchSummary", "compactionSummary"]

  def visible_message?(_message), do: false

  def partial_text(session), do: Sessions.partial_text(session)
  def partial_thinking(session), do: Sessions.partial_thinking(session)

  def partial_items(session) do
    session.partial.blocks
    |> Enum.sort_by(&elem(&1, 0))
    |> Enum.flat_map(fn {index, block} ->
      case block do
        %{type: :text, content: text} when text != "" ->
          [%{id: "partial-#{index}", kind: :message, role: :agent, text: text}]

        %{type: :thinking, content: text} when text != "" ->
          [%{id: "partial-#{index}", kind: :thinking, text: text}]

        %{type: :tool_call, content: id} ->
          tool_item("partial-#{index}", session.tools[id])

        _ ->
          []
      end
    end)
  end

  def tool_status(tool) do
    cond do
      tool.status == :preparing -> "Preparing"
      tool.status == :running -> "Running"
      tool.error -> "Failed"
      true -> "Complete"
    end
  end

  def tool_output(%{args: args, result: nil}), do: args
  def tool_output(%{args: args, result: result}), do: args <> "\n\n" <> tool_result(result)
  def tool_result(nil), do: ""

  def tool_result(result) do
    result
    |> Map.get("content", [])
    |> Enum.filter(&(&1["type"] == "text"))
    |> Enum.map_join("\n", & &1["text"])
    |> String.slice(0, 12_000)
  end

  def mark_expanded_work(items, expanded_work_ids) do
    Enum.map(items, fn item ->
      if item.kind == :work_turn,
        do: Map.put(item, :expanded?, MapSet.member?(expanded_work_ids, item.id)),
        else: item
    end)
  end

  def transcript_items(session) do
    session
    |> message_items_for_session()
    |> work_turn_items(
      partial_items(session),
      agent_active?(session.status),
      session.last_run_duration
    )
  end

  defp message_items_for_session(session) do
    session.messages
    |> Enum.with_index()
    |> Enum.flat_map(fn {message, message_index} ->
      message_items(message, message_index, session)
    end)
  end

  def work_turn_items(items, partial, active?), do: work_turn_items(items, partial, active?, nil)

  def work_turn_items(items, partial, active?, duration) do
    {result, current} =
      Enum.reduce(items, {[], []}, fn item, {result, current} ->
        if item.kind == :message && item.role == :user do
          {result ++ finish_work_turn(current, false), [item]}
        else
          {result, current ++ [item]}
        end
      end)

    result
    |> Kernel.++(finish_work_turn(current ++ partial, active?))
    |> put_work_duration(duration)
  end

  defp put_work_duration(items, nil), do: items

  defp put_work_duration(items, duration) do
    case Enum.find_index(Enum.reverse(items), &(&1.kind == :work_turn)) do
      nil ->
        items

      reverse_index ->
        List.update_at(
          items,
          length(items) - reverse_index - 1,
          &Map.put(&1, :duration, duration)
        )
    end
  end

  defp finish_work_turn([], _active?), do: []

  defp finish_work_turn([%{kind: :message, role: :user} = user | items], active?) do
    {errors, items} = Enum.split_with(items, &(&1.kind == :agent_error))
    {final, work} = split_final_message(items, active?)
    work_item = work_turn_item(user, work, active?)
    [user] ++ List.wrap(work_item) ++ errors ++ List.wrap(final)
  end

  defp finish_work_turn(items, _active?), do: items

  defp split_final_message(items, true), do: {nil, items}

  defp split_final_message(items, false) do
    case Enum.find_index(Enum.reverse(items), &agent_message?/1) do
      nil ->
        {nil, items}

      reverse_index ->
        index = length(items) - reverse_index - 1
        {Enum.at(items, index), List.delete_at(items, index)}
    end
  end

  defp work_turn_item(_user, [], _active?), do: nil

  defp work_turn_item(user, items, active?) do
    traces = Enum.filter(items, &(&1.kind in [:thinking, :tool]))
    messages = Enum.filter(items, &agent_message?/1)

    %{
      id: "work-#{user.id}-#{if active?, do: "active", else: "settled"}",
      kind: :work_turn,
      timestamp: Map.get(user, :timestamp),
      active?: active?,
      duration: nil,
      messages: messages,
      traces: Enum.reverse(traces)
    }
  end

  defp agent_message?(%{kind: :message, role: :agent}), do: true
  defp agent_message?(_item), do: false

  defp agent_active?(status), do: status in [:working, :retrying, :compacting, :waiting_for_input]

  defp tool_item(_id, nil), do: []
  defp tool_item(id, tool), do: [%{id: id, kind: :tool, tool: tool}]

  defp message_items(
         %{"role" => "assistant", "content" => content} = message,
         message_index,
         session
       )
       when is_list(content) do
    items =
      content
      |> Enum.with_index()
      |> Enum.flat_map(fn {block, block_index} ->
        id = "message-#{message_index}-#{block_index}"

        case block do
          %{"type" => "text", "text" => text} when text != "" ->
            [%{id: id, kind: :message, role: :agent, text: text, timestamp: message["timestamp"]}]

          %{"type" => "thinking", "thinking" => text} when text != "" ->
            [%{id: id, kind: :thinking, text: text}]

          %{"type" => "toolCall", "id" => tool_id} ->
            tool_item(id, session.tools[tool_id])

          _ ->
            []
        end
      end)

    items ++ agent_error_item(message, message_index)
  end

  defp message_items(%{"role" => role} = message, message_index, _session)
       when role in ["user", "custom", "branchSummary", "compactionSummary"] do
    text = display_message_text(message)
    role = if role == "user", do: :user, else: :agent

    if text == "",
      do: [],
      else: [
        %{
          id: "message-#{message_index}",
          kind: :message,
          role: role,
          text: text,
          timestamp: message["timestamp"]
        }
      ]
  end

  defp message_items(_message, _message_index, _session), do: []

  defp agent_error_item(
         %{"stopReason" => "error", "errorMessage" => error_message} = message,
         message_index
       )
       when is_binary(error_message) and error_message != "" do
    [
      %{
        id: "message-#{message_index}-error",
        kind: :agent_error,
        text: error_message,
        timestamp: message["timestamp"]
      }
    ]
  end

  defp agent_error_item(_message, _message_index), do: []
end
