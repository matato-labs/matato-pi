import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { createApplication } from '../src/server/bootstrap.ts';
import { createPi } from '../src/pi/index.ts';
import { createSecretStoreFixture } from './secretStoreFixture.ts';

/** Start the built application with temporary storage and a local RPC fixture, never user data. */
export async function themeBrowserFixture(port = 0) {
  const directory = await mkdtemp(join(tmpdir(), 'matatoThemeBrowser-'));
  const application = createApplication({
    port,
    dataDirectory: directory,
    sessionDirectory: join(directory, 'sessions'),
    uiDirectory: resolve('dist/ui'),
    startWorkers: false,
    telemetryEndpoint: '',
    secretStore: createSecretStoreFixture(),
    pi: createPi({
      executable: process.execPath,
      executableArgs: [resolve('tests/fixtures/piRpc.mjs')],
      workingDirectory: directory,
    }),
    providers: {
      telegram: { verify: async () => ({ id: 'syntheticTelegram', username: 'planner_fixture' }) },
      discord: { verify: async () => ({ id: 'syntheticDiscord', username: 'research_fixture' }) },
    },
  });

  try {
    const backend = await application.start();
    const { agents, sessions, automations } = backend.services;
    const planner = agents.create({
      name: 'Planner',
      avatar_ref: 'PL',
      instructions:
        'Turn daily priorities into a short, practical plan. Keep tasks clear and actionable.',
    });
    const research = agents.create({
      name: 'Research',
      avatar_ref: 'RE',
      instructions: 'Check sources and summarize findings.',
    });

    sessions.start();
    const session = await sessions.createForAgent(planner.id);
    const turn = sessions.submitTurn(session.id, 'theme:daily-plan', 'web', {
      message:
        '## Today’s priorities\n\n1. Review the project brief.\n2. Compare the research notes.\n3. Share the afternoon update.\n\n**Next step:** Block 30 minutes for focused work.\n\n- Keep the scope small.\n- Record decisions in `daily-notes.md`.',
    });
    await sessions.waitTurn(turn.id);
    await sessions.createForAgent(research.id);
    automations.create({
      agent_id: planner.id,
      job_name: 'Morning review',
      enabled: false,
      schedule: '0 9 * * 1-5',
      user_prompt: 'Summarize today’s priorities.',
      can_overlap: false,
    });

    return {
      ...backend,
      sessionUrl: `${backend.url}/sessions/${session.id}`,
      async close() {
        await application.close();
        await rm(directory, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await application.close();
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const backend = await themeBrowserFixture(Number(process.env.THEME_BROWSER_PORT || 0));
  console.log(`Theme fixture ready: ${backend.sessionUrl}`);
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void backend.close().then(() => process.exit(0));
    });
  }
}
