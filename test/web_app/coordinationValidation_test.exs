defmodule WebApp.CoordinationValidationTest do
  use ExUnit.Case, async: true

  alias WebApp.Coordination

  test "message bounds count original Unicode code points, including whitespace and combining marks" do
    for message <- ["x" <> String.duplicate(" ", 4000), String.duplicate("e\u0301", 2001)] do
      assert {:error, _reason} =
               Coordination.validate(%{"bot_ids" => ["1"], "message" => message})
    end

    for message <- [String.duplicate("x", 4000), String.duplicate("🙂", 4000)] do
      assert {:ok, _params} = Coordination.validate(%{"bot_ids" => ["1"], "message" => message})
    end
  end

  test "optional text permits empty strings but rejects null, wrong types and oversized raw text" do
    base = %{"bot_ids" => ["1"], "message" => "Question"}

    assert {:ok, _params} =
             Coordination.validate(Map.merge(base, %{"reason" => "", "done_when" => ""}))

    for {key, max} <- [{"reason", 200}, {"done_when", 1000}],
        value <- [nil, 1, %{}, "x" <> String.duplicate(" ", max)] do
      assert {:error, _reason} = Coordination.validate(Map.put(base, key, value))
    end
  end
end
