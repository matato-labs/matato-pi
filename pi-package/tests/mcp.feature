Feature: Matato MCP registration
  Scenario: Pi registers a private server for the current worker
    When Pi loads the shared package twice in a worker
    Then each registration uses the worker credentials and a distinct client ID

  Scenario Outline: Invalid worker configuration never registers a server
    When the worker has an invalid <variable>
    Then Pi does not register Matato

    Examples:
      | variable                |
      | PORT                    |
      | MATATO_PI_SESSION_ID    |
      | MATATO_PI_BRIDGE_TOKEN  |
