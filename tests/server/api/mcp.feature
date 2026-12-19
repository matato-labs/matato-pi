@backend
Feature: Native MCP tools for a Pi session
  Background:
    Given a Pi worker with a live MCP bridge credential

  Scenario: Stateless discovery preserves the Pi tool catalog
    When Pi initializes MCP protocol "2025-11-25" and sends initialized
    Then MCP discovery exposes these Pi tools with their required and optional arguments:
      | name                    | required                     | optional                                                                            |
      | automationList          |                              |                                                                                     |
      | automationCreate        | job_name schedule user_prompt | enabled can_overlap                                                                 |
      | automationGet           | id                           |                                                                                     |
      | automationUpdate        | id                           | job_name schedule user_prompt enabled can_overlap                                    |
      | automationDelete        | id                           |                                                                                     |
      | list_bots               |                              |                                                                                     |
      | create_bot              | name                         | role instructions model thinking_level avatar_ref bot_group_id is_main                                               |
      | update_bot              |                              | bot_id name role instructions avatar_ref model thinking_level bot_group_id is_main                       |
      | delete_bot              |                              | bot_id                                                                              |
      | send_bot_message        | bot_ids message              | group_id reason rework thread in_my_folder reply consult done_when                   |
      | bot_message_status      |                              | id wait_ms                                                                          |
      | list_threads            |                              |                                                                                     |
      | browser_navigate        | url                          |                                                                                     |
      | browser_snapshot        |                              |                                                                                     |
      | browser_take_screenshot |                              |                                                                                     |
      | browser_click           | target                       |                                                                                     |
      | browser_type            | target text                  | submit                                                                              |
      | browser_press_key       | key                          |                                                                                     |
      | browser_tabs            | action                       | index                                                                               |
      | channelStatus           |                              | id                                                                                  |
      | channelAction           | action                       | text external_message_key member_id role_id name query limit before                  |
      | messageDestinations     |                              |                                                                                     |
      | messageSend             | destination text             |                                                                                     |
      | messageStatus           | id                           |                                                                                     |
      | memoryMutate            | path oldText newText         |                                                                                     |
      | getSecret               | key                          |                                                                                     |
      | decide                  | question options             |                                                                                     |
      | pdf_text                | input                        | pages                                                                               |
      | pdf_merge               | inputs output                |                                                                                     |
      | pdf_split               | input output pages           |                                                                                     |
      | pdf_rotate              | input output degrees         | pages                                                                               |
      | pdf_watermark           | input output text            | pages                                                                               |
      | pdf_create              | output textPages             |                                                                                     |
      | pdf_fill                | input output fields          |                                                                                     |
      | pdf_encrypt             | input output passwordFile    |                                                                                     |
      | pdf_decrypt             | input output passwordFile    |                                                                                     |
      | webhookList             |                              |                                                                                     |
      | webhookCreate           | name instructions            | enabled                                                                             |
      | webhookUpdate           | id                           | name instructions enabled                                                           |
      | webhookDelete           | id                           |                                                                                     |
      | webhookRotate           | id                           |                                                                                     |
    And the Pi MCP extension automatically registers the discovered tools and can list bots

  Scenario: Rename a bot by the ID returned by MCP
    When Pi calls create_bot for "Navigator"
    And Pi calls update_bot to rename that bot to "Guide"
    Then list_bots contains the same bot named "Guide"

  Scenario: Manage an automation for the authenticated bot
    When Pi creates a disabled MCP automation
    Then automationGet returns that automation for the calling bot
    When Pi updates the MCP automation name to "Morning trip reminder"
    Then automationList contains only the edited automation
    When Pi deletes the MCP automation
    Then automationList is empty

  Scenario: A lost response does not cause a second webhook
    Then Pi cannot replay a webhook creation after losing its response

  Scenario: Tools enforce schemas and file scope
    Then MCP rejects unsafe arguments before dispatch

  Scenario: MCP rejects missing, spoofed and expired bridge identities
    Then MCP denies access without a bridge credential
    And MCP denies access with another bot's session header
    And MCP rejects automation creation with a forged agent ID
    When the backend restarts after accepting the MCP credential
    Then MCP denies access with the expired credential
