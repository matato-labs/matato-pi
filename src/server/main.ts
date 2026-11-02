import { createApplication } from './bootstrap.js';

const application = createApplication({
  port: Number(process.env.PORT ?? 4000),
  externalOrigin: process.env.PI_BOT_EXTERNAL_ORIGIN,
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
      'Shutdown unconfirmed; ingress closed. Do not restart or reuse the data directory while a worker may still be running. Signal again to retry cleanup; see docs/backendSetup.md.',
    );
  } finally {
    closing = false;
  }
}

process.on('SIGINT', () => {
  void shutdown();
});

process.on('SIGTERM', () => {
  void shutdown();
});

void application.start().then(
  (backend) => {
    if (!shutdownRequested) console.info(`Pi Bot listening on ${backend.url}`);
  },
  () => {
    if (shutdownRequested) return;
    process.exitCode = 1;
    console.error(
      'Startup failed. Check the service logs or data-directory logs. Signal to retry any pending cleanup; see docs/backendSetup.md.',
    );
  },
);
