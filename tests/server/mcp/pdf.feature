@localPdf
Feature: Native MCP PDF tools
  Background:
    Given a private MCP PDF workspace

  Scenario: Transform selected pages
    Given a two-page source PDF
    When the bot splits, merges, rotates and watermarks selected pages
    Then the resulting PDF contains the selected text and rotations
    And invalid ranges and overwrites leave the original PDF intact

  Scenario: Limit PDF text responses
    Given PDF documents that exceed the byte and line limits
    Then extracted PDF text includes a warning within both limits

  Scenario: Password files
    Given a PDF and two private password files
    When the bot encrypts a PDF copy
    Then reading without a password or with a wrong password fails privately
    And the correct password unlocks a new readable PDF without revealing the password

  Scenario: Fill and clear fields
    Given a PDF form with text and checkbox fields
    When the bot fills the PDF form
    Then the PDF contains the customer and approval
    When the bot clears the PDF form
    Then the PDF fields are empty

  Scenario: Unsafe or cancelled operations
    Given a symlink to a PDF workspace directory
    When the bot tries traversal, symlinks and a cancelled PDF write
    Then no PDF output is published
