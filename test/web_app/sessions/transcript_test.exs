defmodule WebApp.Sessions.TranscriptTest do
  use ExUnit.Case, async: false

  alias WebApp.Sessions.{Agent, Store, Transcript}

  setup do
    root =
      Path.join(
        Application.fetch_env!(:web_app, :automation_storage_path),
        "sessions/automations"
      )

    File.mkdir_p!(root)
    path = Path.join(root, "transcript-#{System.unique_integer([:positive])}.jsonl")
    on_exit(fn -> File.rm(path) end)
    %{path: path}
  end

  test "loads messages and tool results from a monitored run", %{path: path} do
    entries = [
      %{"type" => "session", "version" => 3, "id" => "pi-run", "cwd" => "/tmp"},
      %{
        "type" => "message",
        "message" => %{"role" => "user", "content" => "Review it", "timestamp" => 1}
      },
      %{
        "type" => "message",
        "message" => %{
          "role" => "assistant",
          "content" => [
            %{
              "type" => "toolCall",
              "id" => "tool-1",
              "name" => "bash",
              "arguments" => %{"command" => "pwd"}
            }
          ],
          "timestamp" => 2
        }
      },
      %{
        "type" => "message",
        "message" => %{
          "role" => "toolResult",
          "toolCallId" => "tool-1",
          "toolName" => "bash",
          "content" => [%{"type" => "text", "text" => "/tmp"}],
          "isError" => false,
          "timestamp" => 3
        }
      },
      %{
        "type" => "message",
        "message" => %{
          "role" => "assistant",
          "content" => [%{"type" => "text", "text" => "Finished"}],
          "timestamp" => 4
        }
      }
    ]

    File.write!(path, Enum.map_join(entries, "\n", &Jason.encode!/1) <> "\n")

    assert {:ok, transcript} = Transcript.load(metadata(path, "settled"))
    assert transcript.status == :settled

    assert Enum.map(transcript.messages, & &1["role"]) == [
             "user",
             "assistant",
             "toolResult",
             "assistant"
           ]

    assert transcript.tools["tool-1"].result == %{
             "content" => [%{"type" => "text", "text" => "/tmp"}]
           }
  end

  test "rejects transcripts outside automation storage" do
    path = Path.join(System.tmp_dir!(), "outside-#{System.unique_integer([:positive])}.jsonl")
    File.write!(path, "{}\n")
    on_exit(fn -> File.rm(path) end)

    assert {:error, :unavailable} = Transcript.load(metadata(path, "failed"))
  end

  test "reads only the saved branch without starting Pi", %{path: path} do
    entries = [
      %{"type" => "session", "version" => 3, "id" => "pi-run"},
      entry("first", nil, "user", "Original request"),
      entry("abandoned", "first", "assistant", "Abandoned answer"),
      entry("alternative", "first", "assistant", "Selected answer"),
      %{
        "type" => "model_change",
        "id" => "model",
        "parentId" => "alternative",
        "provider" => "test",
        "modelId" => "test-model"
      }
    ]

    File.write!(path, Enum.map_join(entries, "\n", &Jason.encode!/1) <> "\n")
    id = saved_session(path)
    assert Agent.whereis(id) == nil
    assert {:ok, %{sequence: 0, view: view}} = Transcript.read_view(id)
    assert view.status == :stopped
    assert Enum.map(view.messages, & &1["content"]) == ["Original request", "Selected answer"]
    assert view.model == %{"provider" => "test", "id" => "test-model"}
    assert Agent.whereis(id) == nil
  end

  test "rejects broken branches and session identity mismatches", %{path: path} do
    id = saved_session(path)

    for entries <- [
          [%{"type" => "session", "version" => 3, "id" => "different-session"}],
          [
            %{"type" => "session", "version" => 3, "id" => "pi-run"},
            entry("child", "missing", "user", "Broken")
          ],
          [
            %{"type" => "session", "version" => 3, "id" => "pi-run"},
            entry("cycle", "cycle", "user", "Broken")
          ]
        ] do
      File.write!(path, Enum.map_join(entries, "\n", &Jason.encode!/1) <> "\n")
      assert {:error, _message} = Transcript.read_view(id)
      assert Agent.whereis(id) == nil
    end
  end

  test "missing explicit transcript stays mapped and is not replaced", %{path: path} do
    id = saved_session(path)
    File.rm(path)
    assert {:error, _message} = Transcript.read_view(id)
    assert Store.get(id)["session_file"] == path
    assert Agent.whereis(id) == nil
  end

  defp saved_session(path) do
    id = Base.url_encode64(:crypto.strong_rand_bytes(9), padding: false)

    {:ok, _metadata} =
      Store.create(%{
        id: id,
        name: "Saved conversation",
        project_path: Store.config_root!(),
        relative_project: ".",
        session_file: path,
        pi_session_id: "pi-run",
        source: "automation",
        status: "stopped"
      })

    on_exit(fn -> Store.delete(id) end)
    id
  end

  defp entry(id, parent, role, content) do
    %{
      "type" => "message",
      "id" => id,
      "parentId" => parent,
      "message" => %{"role" => role, "content" => content, "timestamp" => 1}
    }
  end

  defp metadata(path, status) do
    %{"source" => "automation", "session_file" => path, "status" => status}
  end
end
