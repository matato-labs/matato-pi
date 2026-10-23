alias WebApp.Agents.Profile
alias WebApp.Data.Repo

now = DateTime.utc_now()

for {key, name, instructions} <- [
      {"support", "Support", "Help with general questions and practical next steps."},
      {"specialist", "Specialist",
       "Investigate technical questions carefully and explain your findings."}
    ] do
  Repo.insert!(
    %Profile{key: key, name: name, instructions: instructions, inserted_at: now, updated_at: now},
    on_conflict: :nothing,
    conflict_target: :key
  )
end
