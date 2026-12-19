@backend
Feature: Native Matato MCP in the bot workspace
  Scenario: The real Pi worker manages a bot and an automation on its first turn
    Given a real Pi worker with a local model and no MCP configuration
    When the model requests a bot and a disabled automation and renames both
    Then the API shows both changes and the workspace still has no MCP configuration
