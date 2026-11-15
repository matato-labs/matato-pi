import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

export function runCli(
  args: Array<string>,
  environment: NodeJS.ProcessEnv,
  imports: Array<string> = [],
) {
  const nodeArgs = [
    '--import',
    'tsx',
    ...imports.flatMap((module) => ['--import', module]),
    'src/cli/main.ts',
    ...args,
  ];
  const child = spawn(process.execPath, nodeArgs, {
    cwd: root,
    env: environment,
    stdio: 'pipe',
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    },
  );

  return {
    child,
    exited,
    get stdout() {
      return stdout;
    },
    get stderr() {
      return stderr;
    },
    async stop(): Promise<void> {
      if (child.exitCode !== null || child.signalCode !== null) {
        await exited;
        return;
      }
      child.kill('SIGTERM');
      const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
      try {
        const result = await exited;
        if (result.code !== 0)
          throw new Error(`CLI shutdown failed: ${JSON.stringify(result)}\n${stderr}`);
      } finally {
        clearTimeout(deadline);
      }
    },
  };
}

export function listeningUrl(child: ChildProcessWithoutNullStreams): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = '';
    const deadline = setTimeout(() => finish(new Error(`CLI startup timed out\n${output}`)), 8000);
    const read = (chunk: Buffer) => {
      output += chunk.toString();
      const match = output.match(/Matato Pi listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match) finish(undefined, match[1]);
    };
    const closed = () => finish(new Error(`CLI exited before listening\n${output}`));
    const failed = (error: Error) => finish(error);
    function finish(error?: Error, url?: string) {
      clearTimeout(deadline);
      child.stdout.off('data', read);
      child.stderr.off('data', read);
      child.off('close', closed);
      child.off('error', failed);
      if (error) reject(error);
      else resolve(url!);
    }
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.once('close', closed);
    child.once('error', failed);
  });
}
