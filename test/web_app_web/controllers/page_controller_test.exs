defmodule WebAppWeb.PageControllerTest do
  use WebAppWeb.ConnCase

  setup :authenticate_administrator

  test "home offers a conversation without project selection", %{conn: conn} do
    document = conn |> get(~p"/") |> html_response(200) |> LazyHTML.from_document()
    refute Enum.empty?(LazyHTML.query(document, "#start-general-button"))
    assert Enum.empty?(LazyHTML.query(document, "#start-session-form"))
    assert Enum.empty?(LazyHTML.query(document, "select[name='session[project]']"))
  end
end
