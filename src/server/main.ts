import { createApplication } from './bootstrap.ts';
import { containerProfile, ProfileError } from './containerProfile.ts';

function startupMessage(error: Error & { code?: string }) {
  if (error instanceof ProfileError) return error.message;
  if (error?.code === 'ELOCKED')
    return 'Another server owns the data directory. Stop that server cleanly. Do not remove its lock.';
  if (['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'SQLITE_READONLY'].includes(error?.code ?? ''))
    return 'Check profile ownership, directory permissions, and write access for the configured UID and GID.';
  return 'Check the data-directory logs and confirm no other instance is running. Signal to retry any pending cleanup.';
}

async function runServer() {
  const application = createApplication({
    ...(process.env.MATATO_CONTAINER === '1' ? containerProfile() : {}),
    port: Number(process.env.PORT ?? 4000),
    externalOrigin: process.env.MATATO_PI_EXTERNAL_ORIGIN || undefined,
  });
  let closing = false;
  let shutdownRequested = false;

  async function shutdown() {
    shutdownRequested = true;
    if (closing) return;
    closing = true;
    try {
      await application.close();
      process.exitCode = 0;
    } catch {
      process.exitCode = 1;
      console.error(
        'Shutdown unconfirmed; ingress closed. Do not restart or reuse the data directory while a worker may still be running. Signal again to retry cleanup.',
      );
    } finally {
      closing = false;
    }
  }

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
  try {
    const backend = await application.start();
    if (!shutdownRequested) console.info(`Matato Pi listening on ${backend.url}`);
  } catch (error) {
    if (!shutdownRequested) throw error;
  }
}

void runServer().catch((error) => {
  process.exitCode = 1;
  console.error(`Startup failed. ${startupMessage(error)}`);
});
