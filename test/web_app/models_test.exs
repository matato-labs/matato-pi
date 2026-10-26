defmodule WebApp.ModelsTest do
  use ExUnit.Case, async: true

  alias WebApp.Sessions.Models

  @model %{"id" => "model-a", "provider" => "provider-a", "name" => "Model A"}

  test "preserves the current model without duplicating available models" do
    assert Models.with_current([@model], nil) == [@model]
    assert Models.with_current([@model], @model) == [@model]
    current = %{@model | "provider" => "provider-b"}
    assert Models.with_current([@model], current) == [current, @model]
  end

  test "discovers models with the same RPC command without creating a session" do
    executable = Path.join(System.tmp_dir!(), "pi-models-#{System.unique_integer([:positive])}")
    on_exit(fn -> File.rm(executable) end)

    File.write!(executable, """
    #!/usr/bin/env python3
    import json, sys
    assert sys.argv[1:] == ["--mode", "rpc", "--no-session"]
    command = json.loads(sys.stdin.buffer.readline())
    assert command["type"] == "get_available_models"
    response = {"id": command["id"], "type": "response", "success": True,
                "data": {"models": [#{Jason.encode!(@model)}]}}
    sys.stdout.write(json.dumps({"type": "session_start"}) + "\\n")
    sys.stdout.write(json.dumps(response) + "\\n")
    sys.stdout.flush()
    sys.stdin.buffer.read()
    """)

    File.chmod!(executable, 0o700)
    assert Models.discover(executable) == {:ok, %{"models" => [@model]}}
  end

  test "reports missing and invalid executables" do
    assert {:error, _} = Models.discover(nil)
    assert {:error, _} = Models.discover("/missing/pi")
  end
end
