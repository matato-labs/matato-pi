import { once } from 'node:events';
import { createServer } from 'node:http';
import type { Socket } from 'node:net';

const style = `<style>
  *{box-sizing:border-box}body{margin:0;background:#faf9f6;color:#20372b;font:20px system-ui}
  header{padding:28px 64px;background:#e8eee8;font-size:16px}main{padding:28px 64px}
  h1{font-size:42px;letter-spacing:-1px;margin:12px 0}p{max-width:760px;line-height:1.6}
  label{position:absolute;left:64px;font-size:16px}input{position:absolute;left:64px;width:430px;height:54px;padding:12px;font:20px system-ui;border:1px solid #bac5bb;border-radius:8px;background:white}
  #name-label{top:210px}#name{top:240px}#password-label{top:300px}#password{top:326px}
  button{position:absolute;left:64px;top:412px;height:54px;padding:0 24px;background:#284e39;color:white;border:0;border-radius:8px;font:20px system-ui}
  nav{position:absolute;top:510px;left:64px;display:flex;gap:28px}a{color:#284e39}small{font-size:16px}
</style>`;

function page(body: string, title = 'Synthetic browser fixture') {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>${style}
    <header>MATATO-FIXTURE · Synthetic data only</header><main>${body}</main></html>`;
}

const login =
  page(`<h1>One browser. Your next step.</h1><small>No real account. Use the disposable fixture credentials.</small>
  <form method="post" action="/login">
    <label id="name-label" for="name">Username</label><input id="name" name="username" autocomplete="off">
    <label id="password-label" for="password">Password</label><input id="password" name="password" type="password" autocomplete="off">
    <button type="submit">Sign in to fixture</button>
  </form><nav><a href="/popup" target="_blank">Open fixture tab</a><a href="/dialog">Dialog fixture</a></nav>`);

export async function createBrowserFixture() {
  const sockets = new Set<Socket>();
  const paths: Array<string> = [];
  let signIns = 0;
  const server = createServer(async (request, response) => {
    const path = request.url?.split('?')[0] ?? '/';
    paths.push(path);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Type', 'text/html');
    if (path === '/login' && request.method === 'POST') {
      let body = '';
      for await (const chunk of request) {
        body += String(chunk);
        if (body.length > 4096) {
          request.destroy();
          return;
        }
      }
      const form = new URLSearchParams(body);
      if (form.get('username') !== 'fixture-user' || form.get('password') !== 'fixture-password') {
        response.writeHead(403).end(page('<h1>Disposable credentials did not match.</h1>'));
        return;
      }
      signIns++;
      response
        .writeHead(303, {
          'Set-Cookie': 'fixture=owned-session; HttpOnly; SameSite=Strict; Path=/',
          Location: '/account',
        })
        .end();
      return;
    }
    if (path === '/account' && request.headers.cookie?.includes('fixture=owned-session')) {
      response.end(
        page(
          '<h1>Signed in to the fixture</h1><p>The human completed this step in the same browser. The bot can now continue.</p><p>MATATO-FIXTURE · Session cookie confirmed</p>',
        ),
      );
      return;
    }
    if (path === '/popup') {
      response.end(
        page(
          '<h1>A separate fixture tab</h1><p>Viewing this tab must not change the bot’s active tab.</p>',
        ),
      );
      return;
    }
    if (path === '/dialog') {
      response.end(
        page(
          "<h1>Supported JavaScript dialog</h1><button onclick=\"document.querySelector('p').textContent=confirm('Confirm the synthetic fixture step?')?'Confirmed':'Dismissed'\">Open dialog</button><p>No decision yet</p>",
        ),
      );
      return;
    }
    response.end(login);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Owned fixture did not listen');
  return {
    port: address.port,
    paths,
    signIns: () => signIns,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    },
  };
}
