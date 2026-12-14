import type { FastifyInstance } from 'fastify';
import type { Store } from '../persistence/store.js';
import { FeishuAuthorization } from '../domain/feishu-authorization.js';
import type { FeishuAccess } from './feishu-access.js';
import { humanOf } from './principals.js';

/**
 * Whether agents may use Feishu as you, and taking it back. Authorizing
 * happens on Feishu's own page (`/login/feishu`); no token ever leaves
 * the hub.
 */
export function registerFeishuAuthorization(
  app: FastifyInstance,
  store: Store,
  access: FeishuAccess,
) {
  app.get('/api/me/feishu', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const kept = await store.feishuAuthorizations.of(humanOf(request));
    return FeishuAuthorization.parse(
      kept === null
        ? { state: 'none' }
        : {
            state: 'connected',
            since: new Date(kept.connectedAt).toISOString(),
          },
    );
  });
  // Taken back: the tokens and the record go, whether or not there were any.
  app.delete('/api/me/feishu', async (request, reply) => {
    await access.forget(humanOf(request));
    return reply.code(204).send();
  });
}
