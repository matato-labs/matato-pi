import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

import { startTrial } from './application.mjs';

const generated = fileURLToPath(new URL('../generated/', import.meta.url));
await mkdir(generated, { recursive: true });
const root = await mkdtemp(join(generated, 'agentBrowser-'));
const agentDirectory = join(root, 'piAgent');
await mkdir(agentDirectory);
await writeFile(join(agentDirectory, 'models.json'), await readFile(new URL('../agentRuntime/models.json', import.meta.url)));
await writeFile(join(agentDirectory, 'settings.json'), JSON.stringify({ compaction: { enabled: false }, retry: { enabled: false } }));
const trial = await startTrial({
  root,
  port: Number(process.env.PORT ?? 43827),
  model: 'memory-local/qwen3-1.7b-local',
  executableArgs: ['--offline', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-context-files', '--no-tools'],
  environment: { PI_CODING_AGENT_DIR: agentDirectory, PI_OFFLINE: '1', PI_TELEMETRY: '0', PI_SKIP_VERSION_CHECK: '1' },
});
console.log(`Synthetic bot browser trial: ${trial.url}; data: ${root}`);

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void trial.owner.close().catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
  });
}
