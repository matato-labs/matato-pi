alias WebApp.Agents.Profile
alias WebApp.Data.Repo

now = DateTime.utc_now()

for {name, instructions} <- [
      {"Support", "Help with general questions and practical next steps."},
      {"Specialist",
       "Investigate technical questions carefully and explain your findings."}
    ] do
  Repo.insert!(
    %Profile{name: name, instructions: instructions, inserted_at: now, updated_at: now},
    on_conflict: :nothing,
    conflict_target: :name
  )
end
