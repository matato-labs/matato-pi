import { createProviderServer } from './channels/providerServer.ts';
import { createTestBed } from './testBed.ts';

const stop = AbortSignal.any([signalOn('SIGINT'), signalOn('SIGTERM')]);

function signalOn(signal: NodeJS.Signals): AbortSignal {
  const controller = new AbortController();
  process.once(signal, () => controller.abort());
  return controller.signal;
}

// The normal CLI owns the real server and data. Replace only external services.
const provider = await createProviderServer();
try {
  const bed = await createTestBed(
    {
      turns: [
        { text: 'Take the U2 to Alexanderplatz.' },
        {
          hold: true,
          text: 'The route is confirmed.',
          events: [
            { type: 'extension_ui_request', id: 'hold', method: 'confirm', title: 'Continue?' },
          ],
        },
      ],
    },
    {
      environment: { PORT: process.env.PORT ?? '0', MOCK_PROVIDER_URL: provider.url },
      imports: [new URL('./channels/preload.ts', import.meta.url).href],
    },
  );
  try {
    console.info(`MatatoTesting fixture ready: ${bed.url}`);
    await new Promise<void>((resolve) => {
      if (stop.aborted) resolve();
      else stop.addEventListener('abort', () => resolve(), { once: true });
    });
  } finally {
    await bed.close();
  }
} finally {
  await provider.close();
}
