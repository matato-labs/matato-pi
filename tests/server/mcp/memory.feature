@localMemory
Feature: Native MCP memory mutations
  Background:
    Given a private MCP memory directory

  Scenario: Persist, edit and forget one fact
    When the bot stores a color preference
    Then memory contains the "blue" preference and the unrelated fact
    When the bot changes the preference to green
    Then memory contains the "green" preference and the unrelated fact
    When the bot forgets the entire memory
    Then the memory file is gone

  Scenario Outline: Concurrent changes have one winner
    When independent MCP workers race to <action> a memory
    Then only one private memory change succeeds
    Examples:
      | action |
      | create |
      | edit   |

  Scenario: Disjoint edits
    When independent MCP workers edit different facts
    Then both changes persist with literal replacement text

  Scenario: Lock contention
    When an external lock blocks the memory change
    Then the memory change completes only after release

  Scenario: Cancellation
    When an external lock blocks the memory change
    And the waiting memory change is cancelled
    Then the original memory remains editable

  Scenario: Invalid memory paths
    Given a memory with symlinks and foreign copies
    Then traversal, foreign bot edits and symlink edits cannot change any copy

  Scenario: Ambiguous edits
    When a bot tries to edit repeated memory text
    Then the conflict preserves both occurrences
