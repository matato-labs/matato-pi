import { randomUUID } from 'node:crypto';

import type { Group, GroupSend, GroupsDependencies } from './types.js';

export class GroupsError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'GroupsError';
  }
}

export class GroupAdmission {
  constructor(readonly dependencies: GroupsDependencies) {}

  now(): string {
    return (this.dependencies.now?.() ?? new Date()).toISOString();
  }

  requireGroup(id: string): Group {
    const group = this.dependencies.repository.get(id);

    if (!group) throw new GroupsError(404, 'Group not found');

    return group;
  }

  activeAgent(id: number) {
    const agent = this.dependencies.agents.get(id);

    if (!agent || agent.archived_at) throw new GroupsError(422, 'Bot is missing or archived');

    return agent;
  }

  validateIds(ids: Array<number>, minimum: number): void {
    if (!Array.isArray(ids) || ids.length < minimum || ids.length > 100)
      throw new GroupsError(422, `Expected ${minimum} to 100 bot IDs`);

    if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0))
      throw new GroupsError(422, 'Bot IDs must be positive integers');

    if (new Set(ids).size !== ids.length)
      throw new GroupsError(422, 'Duplicate bot IDs are not allowed');
  }

  create(input: { name: string; agent_ids: Array<number> }): Group {
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 120)
      throw new GroupsError(422, 'Group name must contain 1 to 120 characters');

    this.validateIds(input.agent_ids, 2);

    return this.dependencies.repository.transaction(() => {
      input.agent_ids.forEach((id) => this.activeAgent(id));

      const now = this.now();
      const group = {
        id: randomUUID(),
        name: input.name.trim(),
        archived_at: null,
        inserted_at: now,
        updated_at: now,
      };

      this.dependencies.repository.insert(group, input.agent_ids);

      return this.requireGroup(group.id);
    });
  }

  validateSend(input: GroupSend): void {
    if (
      typeof input.request_key !== 'string' ||
      !input.request_key.trim() ||
      input.request_key.length > 200
    )
      throw new GroupsError(422, 'Request key must contain 1 to 200 characters');

    if (
      typeof input.message !== 'string' ||
      !input.message.trim() ||
      Buffer.byteLength(input.message, 'utf8') > 16_000
    )
      throw new GroupsError(422, 'Message must contain 1 to 16000 bytes');

    this.validateIds(input.recipient_ids, 1);
  }

  send(id: string, input: GroupSend): { message_id: string } {
    this.validateSend(input);

    const repository = this.dependencies.repository;

    return repository.transaction(() => {
      const group = this.requireGroup(id);
      const previous = repository.request(id, input.request_key);

      if (previous) {
        if (
          previous.message !== input.message ||
          JSON.stringify(previous.recipient_ids) !== JSON.stringify(input.recipient_ids)
        )
          throw new GroupsError(409, 'Request key already used for different content');

        return { message_id: previous.message_id };
      }

      if (group.archived_at) throw new GroupsError(409, 'Group is archived');

      const recipients = input.recipient_ids.map((agentId) => {
        if (!group.members.some((member) => member.agent_id === agentId))
          throw new GroupsError(422, 'Recipient is not a group member');

        return this.activeAgent(agentId);
      });
      const messageId = randomUUID();

      repository.insertMessage({
        id: messageId,
        group_id: id,
        role: 'user',
        agent_id: null,
        author_name: 'Human',
        text: input.message,
        reply_to_id: null,
        inserted_at: this.now(),
      });

      repository.insertRequest({ ...input, group_id: id, message_id: messageId });
      recipients.forEach((agent) =>
        repository.insertJob({
          id: randomUUID(),
          group_id: id,
          message_id: messageId,
          agent_id: agent.id,
          agent_name: agent.name,
          turn_id: null,
          status: 'queued',
          error: null,
          session_id: null,
          prepared_input: null,
        }),
      );

      return { message_id: messageId };
    });
  }
}
