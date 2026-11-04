import { createApplication } from './bootstrap.js';

const application = createApplication({
  port: process.env.PORT === undefined ? undefined : Number(process.env.PORT),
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
      'Shutdown unconfirmed; ingress closed. Do not restart or reuse the data directory while a worker may still be running. Signal again to retry cleanup.',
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
      'Startup failed. Check the data-directory logs and confirm no other instance is running. Signal to retry any pending cleanup.',
    );
  },
);
