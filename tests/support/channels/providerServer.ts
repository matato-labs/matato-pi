import { once } from 'node:events';

import { createServer } from 'node:http';

import type { IncomingMessage, ServerResponse } from 'node:http';

import { createDiscordGatewaySimulator } from './discordGatewaySimulator.ts';

import { createDiscordSimulator } from './discordSimulator.ts';

import { createProviderControls } from './providerControls.ts';

import { discordToken, telegramToken, unsupportedRoute } from './providerTypes.ts';

import type {
  HttpReply,
  JsonObject,
  JsonValue,
  ProviderReply,
  ProviderRequest,
  ProviderServer,
} from './providerTypes.ts';

import { createTelegramSimulator } from './telegramSimulator.ts';

export { telegramToken, discordToken, telegramBotId, discordBotId } from './providerTypes.ts';

export type {
  GatewayConnection,
  JsonObject,
  JsonValue,
  ProviderReply,
  ProviderRequest,
  ProviderServer,
  TelegramUpdate,
} from './providerTypes.ts';

interface Route {
  provider: ProviderRequest['provider'];
  path: string;
  authorized: boolean;
}

function route(request: IncomingMessage): Route | null {
  const path = new URL(request.url ?? '/', 'http://localhost').pathname;

  if (path.startsWith('/discord/'))
    return {
      provider: 'discord',
      path: path.slice('/discord'.length),
      authorized: request.headers.authorization === `Bot ${discordToken}`,
    };

  const telegram = /^\/telegram\/bot([^/]+)(\/[^/]+)$/.exec(path);

  if (!telegram) return null;

  return {
    provider: 'telegram',
    path: telegram[2],
    authorized: decodeURIComponent(telegram[1]) === telegramToken,
  };
}

async function readBody(request: IncomingMessage): Promise<JsonObject> {
  const chunks: Array<Buffer> = [];
  let size = 0;

  for await (const chunk of request) {
    const bytes = Buffer.from(chunk as Uint8Array);

    size += bytes.length;
    if (size > 2_000_000) throw new Error('Request body too large');
    chunks.push(bytes);
  }
  if (!size) return {};

  const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as JsonValue;

  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new Error('Invalid JSON body');

  return body;
}

function respond(response: ServerResponse, reply: HttpReply): void {
  response.writeHead(reply.status, { 'content-type': 'application/json' });
  response.end(reply.status === 204 ? undefined : JSON.stringify(reply.body));
}

interface QueuedReply {
  provider: ProviderRequest['provider'];
  path: string;
  response: ProviderReply;
}

interface ProviderState {
  requests: Array<ProviderRequest>;
  replies: Array<QueuedReply>;
  controls: ReturnType<typeof createProviderControls>;
  telegram: ReturnType<typeof createTelegramSimulator>;
  discord: ReturnType<typeof createDiscordSimulator>;
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  state: ProviderState,
): Promise<void> {
  const target = route(request);

  if (!target) return respond(response, unsupportedRoute);

  const record: ProviderRequest = {
    provider: target.provider,
    method: request.method ?? 'GET',
    path: target.path,
    body: await readBody(request),
  };

  state.requests.push(record);
  if (!target.authorized)
    return respond(response, { status: 401, body: { error: 'unauthorized' } });

  await state.controls.wait(record, response);
  if (response.destroyed) return;

  const index = state.replies.findIndex(
    (reply) => reply.provider === record.provider && reply.path === record.path,
  );

  if (index !== -1) return respond(response, state.replies.splice(index, 1)[0].response);

  const simulator = record.provider === 'telegram' ? state.telegram : state.discord;

  respond(response, simulator.handle(record));
}

export async function createProviderServer(): Promise<ProviderServer> {
  const requests: Array<ProviderRequest> = [];
  const replies: Array<QueuedReply> = [];
  const controls = createProviderControls();
  const telegram = createTelegramSimulator();
  const discord = createDiscordSimulator();
  const gateway = createDiscordGatewaySimulator();
  const state = { requests, replies, controls, telegram, discord };

  const server = createServer((request, response) => {
    void handle(request, response, state).catch(() => {
      if (!response.destroyed)
        respond(response, { status: 400, body: { error: 'invalid_request' } });
    });
  });

  server.on('upgrade', (request, socket, head) => {
    if (new URL(request.url ?? '/', 'http://localhost').pathname !== '/gateway') {
      socket.destroy();

      return;
    }
    gateway.server.handleUpgrade(request, socket, head, (webSocket) => {
      gateway.server.emit('connection', webSocket, request);
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();

  if (!address || typeof address === 'string') throw new Error('Provider server did not bind TCP');

  let closing: Promise<void> | undefined;

  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    telegram: { push: telegram.push },
    discord: {
      dispatch: gateway.dispatch,
      connections: gateway.connections,
      identified: gateway.identified,
      disconnect: gateway.disconnect,
      requestReconnect: gateway.requestReconnect,
      closeWithCode: gateway.closeWithCode,
      dropHeartbeatAcks: gateway.dropHeartbeatAcks,
    },
    holdNext: controls.holdNext,

    replyOnce(provider, path, response): void {
      replies.push({ provider, path, response: structuredClone(response) });
    },

    close(): Promise<void> {
      controls.close();
      closing ??= Promise.all([
        gateway.close(),
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
          server.closeAllConnections();
        }),
      ]).then(() => {});

      return closing;
    },
  };
}
