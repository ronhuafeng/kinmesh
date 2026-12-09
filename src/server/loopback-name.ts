import type { FastifyInstance } from 'fastify';
import type { Config } from './config.js';

/**
 * On a hub on loopback, `localhost` reaches the same listener under another
 * name, which the session cookie and Feishu's redirect do not share: a page
 * asked for there moves to the origin.
 */
export function registerLoopbackName(app: FastifyInstance, config: Config) {
  const origin = new URL(config.origin);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1') return;
  const alias = `localhost:${origin.port}`;
  app.addHook('onRequest', async (request, reply) => {
    if (
      request.headers.host === alias &&
      ['GET', 'HEAD'].includes(request.method)
    )
      return reply.redirect(new URL(request.url, config.origin).href, 307);
  });
}
