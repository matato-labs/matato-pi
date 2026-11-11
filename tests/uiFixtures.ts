import { vi } from 'vitest';

import { api } from '../src/ui/api.ts';
import { type Agent, type SessionRecord, type SessionView } from '../src/ui/apiTypes.ts';

import { socketReads, TestSocket } from './socketFixtures.ts';

export { socketReads, TestSocket } from './socketFixtures.ts';

export const agent: Agent = {
  id: 1,
  bot_group_id: null,
  is_main: false,
  name: 'Support Agent',
  instructions: 'Help carefully',
  avatar_ref: null,
  model: null,
  thinking_level: null,
  archived_at: null,
  deleted_at: null,
};
export const session: SessionRecord = {
  id: 'chat',
  name: 'Review',
  agent_id: 1,
  status: 'stopped',
  pinned_at: null,
  archived_at: null,
};
/**
 * Builds a stopped conversation view with a prompt and reply.
 * @param value - Fields that replace the default view.
 * @returns The conversation view.
 */
export const sessionView = (value: Partial<SessionView> = {}): SessionView => ({
  status: 'stopped',
  messages: [
    { role: 'user', content: 'First prompt' },
    { role: 'assistant', content: [{ type: 'text', text: 'First reply' }] },
  ],
  queue: { steering: [], followUp: [] },
  ...value,
});

/**
 * Installs deterministic workspace API mocks and the test socket implementation.
 * @returns Nothing; mocks remain active until the test restores them.
 */
export function mockWorkspace() {
  vi.stubGlobal('WebSocket', TestSocket);
  TestSocket.instances = [];
  vi.spyOn(api, 'agents').mockResolvedValue({
    agents: [agent, { ...agent, id: 2, name: 'Other Agent' }],
  });
  vi.spyOn(api, 'botGroups').mockResolvedValue({ groups: [] });
  vi.spyOn(api, 'automations').mockResolvedValue({
    automations: [
      {
        id: 7,
        agent_id: 1,
        job_name: 'Daily review',
        enabled: false,
        schedule: '0 9 * * *',
        user_prompt: 'Review',
        can_overlap: false,
        session_id: 'chat',
      },
      {
        id: 8,
        agent_id: 2,
        job_name: 'Other job',
        enabled: true,
        schedule: '0 9 * * *',
        user_prompt: 'Review',
        can_overlap: false,
        session_id: 'other',
      },
    ],
  });

  const otherSession = { ...session, id: 'other', agent_id: 2, name: 'Other conversation' };

  vi.spyOn(api, 'sessions').mockImplementation(async ({ agentId }) => ({
    sessions: [agentId === 2 ? otherSession : session],
    total: 1,
    page: 1,
    page_size: 50,
  }));
  vi.spyOn(api, 'snapshot').mockRejectedValue(new Error('UI must not read HTTP snapshots'));
  vi.spyOn(socketReads, 'snapshot').mockImplementation(async (id) => ({
    sequence: 1,
    view: sessionView(),
    metadata: id === 'other' ? otherSession : session,
  }));
  vi.spyOn(api, 'settings').mockResolvedValue({
    configuration: { model: null, thinking_level: 'off', timezone: 'Europe/Berlin' },
    secrets_configured: true,
  });
  vi.spyOn(api, 'models').mockResolvedValue({
    models: [{ provider: 'test', id: 'model', name: 'Test model' }],
    thinking_levels: ['off', 'high'],
  });
  vi.spyOn(api, 'command').mockResolvedValue();
  vi.spyOn(api, 'cancelQueued').mockResolvedValue();
  vi.spyOn(api, 'respond').mockResolvedValue();
  vi.spyOn(api, 'openSession').mockResolvedValue();
  vi.spyOn(api, 'stopSession').mockResolvedValue();
  vi.spyOn(api, 'createSession').mockImplementation(async (agentId) => ({
    session: agentId === 2 ? otherSession : session,
  }));
  vi.spyOn(api, 'updateSession').mockResolvedValue({ session });
}
