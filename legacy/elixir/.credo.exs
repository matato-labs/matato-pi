%{
  configs: [
    %{
      name: "default",
      checks: %{
        disabled: [
          # This project allows camelCase function names.
          {Credo.Check.Readability.FunctionNames, []},
          # Module documentation is not required for internal application modules.
          {Credo.Check.Readability.ModuleDoc, []}
        ]
      }
    }
  ]
}
