import type { HttpBindings } from '@hono/node-server';
import { routePath } from 'hono/route';
import { getPath } from 'hono/utils/url';

import type { HttpContext } from './httpLifecycle.ts';

/** Route the original request target, not a Fetch URL with its dot segments removed. */
export function requestPath(request: Request, options?: { env?: HttpBindings }) {
  const target = options?.env?.incoming.url;
  if (!target?.startsWith('/')) return getPath(request);
  return decodeRequestPath(target.split(/[?#]/, 1)[0]);
}

/** Use the same path spelling for request matching and literal route registration. */
export function decodeRequestPath(path: string) {
  if (!path.includes('%')) return path;
  try {
    // Leave encoded percent signs for Hono's single route-parameter decode.
    return decodeURI(path.replaceAll('%25', '%2525'));
  } catch {
    return path;
  }
}

export function invalidTarget(c: HttpContext) {
  const path = c.req.path;
  try {
    if (path.includes('%')) decodeURI(path);
  } catch {
    return c.json(
      {
        error: 'Bad Request',
        code: 'FST_ERR_BAD_URL',
        message: `'${c.env.incoming.url}' is not a valid url component`,
        statusCode: 400,
      },
      400,
    );
  }
  if (path.length <= 16_384) return;
  const segments = path.split('/');
  const pattern = routePath(c, -1).split('/');
  if (
    pattern.some(
      (part, i) => part.startsWith(':') && decodeURIComponent(segments[i]).length > 16_384,
    )
  )
    return c.json(
      {
        error: 'Bad Request',
        code: 'FST_ERR_MAX_PARAM_LENGTH',
        message: `'${path}' is exceeding the max param length`,
        statusCode: 414,
      },
      414,
    );
}
