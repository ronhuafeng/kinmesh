import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import {
  FeishuFailure,
  type Feishu,
  type FeishuGrant,
} from '../src/server/feishu.js';

/**
 * Who a stand-in code names: `mailbox`, or `union|mailbox` for a person whose
 * mailbox is not the one they started with.
 */
function who(code: string) {
  const [union, mailbox] = code.includes('|')
    ? code.split('|')
    : [`u-${code.trim().toLowerCase()}`, code];
  return { union: union ?? '', mailbox: mailbox ?? '' };
}
/** The organization the stand-ins say everyone belongs to. */
export const STAND_IN_ORGANIZATION = 'Stand-in Co';
/**
 * People whose Feishu account has a name and a picture over HTTP; everyone
 * else has neither, so their handle stands in.
 */
export const STAND_IN_NAMES: Readonly<Record<string, string>> = {
  'grace@example.com': 'Grace Hopper',
};
/** A real 1×1 PNG, as the HTTP stand-in's picture. */
export const STAND_IN_PICTURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
/** The identity the stand-ins give a mailbox, for writing to the store directly. */
export const feishuPerson = (mailbox: string) => ({
  feishuId: who(mailbox).union,
  email: mailbox.trim().toLowerCase(),
});

/** The cards the stand-in's bot turned into 已处理, in order. */
export const standInSettled: {
  messageId: string;
  title: string;
  text: string;
  url: string;
}[] = [];
/** What the stand-in's bot sent, in order, for a test to read. */
export const standInMessages: {
  union: string;
  title: string;
  text: string;
  url: string;
}[] = [];
/** The refresh tokens the in-process stand-in was asked to renew, in order. */
export const standInRefreshed: string[] = [];
/** How long the stand-ins' user tokens last, in seconds, as Feishu's do. */
export const STAND_IN_ACCESS_SECONDS = 7200;
export const STAND_IN_REFRESH_SECONDS = 604800;
/** What the stand-ins grant when a person lets agents use Feishu as them. */
export const STAND_IN_SCOPE = 'offline_access';
/**
 * The user scopes the stand-ins' app enabled in its console, as Feishu
 * names them: what an authorization asks for, with a refresh token.
 */
export const STAND_IN_USER_SCOPES: readonly string[] = [
  'contact:user.base:readonly',
  'im:message',
  'docx:document',
];
/**
 * The scopes the HTTP stand-in's app enabled, with the tokens each serves:
 * the user's, the app's, or both. The user's are STAND_IN_USER_SCOPES.
 */
const STAND_IN_APP_SCOPES = [
  { scope: 'contact:user.base:readonly', token_types: ['user'] },
  { scope: 'im:message', token_types: ['user', 'tenant'] },
  { scope: 'im:message:send_as_bot', token_types: ['tenant'] },
  { scope: 'docx:document', token_types: ['user'] },
  { scope: 'tenant:tenant:readonly', token_types: ['tenant'] },
];
/**
 * The HTTP stand-in's apps by ID that answer otherwise: one whose
 * information names no token types, as Feishu's did before it had them,
 * and one Feishu does not let read its information.
 */
export const STAND_IN_UNTYPED_APP = 'cli_untyped';
export const STAND_IN_UNREADABLE_APP = 'cli_unreadable';
/**
 * The in-process stand-in's tokens for a code: the access token is the
 * sign-in's, so the profile still names the person; the refresh token
 * names the code and how often it was renewed.
 */
function standInGrant(code: string, renewals: number): FeishuGrant {
  return {
    accessToken: `token:${code}`,
    expiresIn: STAND_IN_ACCESS_SECONDS,
    refreshToken: `refresh:${String(renewals)}:${code}`,
    refreshExpiresIn: STAND_IN_REFRESH_SECONDS,
    scope: STAND_IN_SCOPE,
  };
}
/**
 * Feishu for tests: the person chooses who to be at "Feishu" (see `who`),
 * the code says so, and the profile vouches for it. Codes starting with
 * "fail" make Feishu refuse the exchange and the grant. Refresh tokens
 * starting with "refused" are refused (null), and ones starting with
 * "unreachable" find Feishu unreachable.
 */
export const standInFeishu: Feishu = {
  authorizeUrl(state, redirectUri, scope) {
    const url = new URL('https://feishu.test/authorize');
    url.searchParams.set('state', state);
    url.searchParams.set('redirect_uri', redirectUri);
    if (scope !== undefined) url.searchParams.set('scope', scope);
    return url.href;
  },
  exchange(code) {
    if (code.startsWith('fail')) return Promise.reject(new Error('refused'));
    return Promise.resolve(`token:${code}`);
  },
  grant(code) {
    if (code.startsWith('fail'))
      return Promise.reject(new FeishuFailure('grant', 400));
    return Promise.resolve(standInGrant(code, 0));
  },
  refresh(refreshToken) {
    standInRefreshed.push(refreshToken);
    if (refreshToken.startsWith('refused')) return Promise.resolve(null);
    if (refreshToken.startsWith('unreachable'))
      return Promise.reject(new FeishuFailure('refresh', 0));
    const [, renewals, ...code] = refreshToken.split(':');
    return Promise.resolve(
      standInGrant(code.join(':'), Number(renewals ?? 0) + 1),
    );
  },
  organization: () => Promise.resolve(STAND_IN_ORGANIZATION),
  userScopes: () => Promise.resolve([...STAND_IN_USER_SCOPES]),
  picture: () => Promise.reject(new Error('no picture')),
  message(union, post) {
    standInMessages.push({ union, ...post });
    return Promise.resolve('om_' + String(standInMessages.length));
  },
  settle(messageId, post) {
    standInSettled.push({ messageId, ...post });
    return Promise.resolve();
  },
  profile(token) {
    const { union, mailbox } = who(token.slice('token:'.length));
    return Promise.resolve({
      union,
      enterprise: mailbox,
      tenant: 'stand-in',
    });
  },
};

/** Signs in through /login as the given mailbox; the session's cookies. */
export async function signInAs(app: FastifyInstance, mailbox: string) {
  const begin = await app.inject({ url: '/login' });
  assert.equal(begin.statusCode, 302);
  const state = new URL(String(begin.headers.location)).searchParams.get(
    'state',
  );
  const cookie = begin.cookies.find((c) => c.name === 'kinmesh-login');
  assert.ok(state && cookie);
  const back = await app.inject({
    url: `/login/callback?code=${encodeURIComponent(mailbox)}&state=${state}`,
    cookies: { [cookie.name]: cookie.value },
  });
  assert.equal(back.headers.location, '/');
  const session = back.cookies.find((c) => c.name === 'kinmesh-session');
  assert.ok(session);
  return { [session.name]: session.value };
}

/**
 * How the HTTP stand-in's token endpoint answers a refresh token starting
 * with each prefix, as Feishu does: refusals that end the tokens, and
 * answers that say nothing about them. A code starting with "fail" is
 * refused as `refused` is.
 */
export const STAND_IN_TOKEN_ANSWERS = {
  refused: {
    status: 400,
    body: { code: 20003, error: 'invalid_grant', error_description: 'refused' },
  },
  reused: {
    status: 400,
    body: { code: 20073, error: 'invalid_grant', error_description: 'used' },
  },
  down: { status: 500, body: { code: 0, msg: 'internal error' } },
  throttled: { status: 429, body: { code: 99991400, msg: 'too many' } },
  limited: { status: 400, body: { code: 99991400, msg: 'frequency limit' } },
  transient: { status: 200, body: { code: 20050, msg: 'try again' } },
  challenged: { status: 200, body: { code: 21000, msg: 'challenge' } },
} as const;

/**
 * The same stand-in over HTTP, for a hub in its own process
 * (KINMESH_FEISHU_URL). Its authorize page asks which mailbox to be; a client
 * may also name it as `mailbox` in the authorize URL. Refresh tokens are
 * answered as `STAND_IN_TOKEN_ANSWERS` says.
 */
export async function startFeishuStandIn() {
  const server = createServer(
    { maxHeaderSize: 65_536 },
    (request, response) => {
      const url = new URL(request.url ?? '/', 'http://stand-in');
      if (url.pathname === '/open-apis/authen/v1/authorize') {
        const mailbox = url.searchParams.get('mailbox');
        const redirect = url.searchParams.get('redirect_uri') ?? '';
        if (mailbox) {
          const back = new URL(redirect);
          back.searchParams.set('code', mailbox);
          back.searchParams.set('state', url.searchParams.get('state') ?? '');
          response.writeHead(302, { location: back.href }).end();
          return;
        }
        const hidden = [...url.searchParams]
          .map(
            ([name, value]) =>
              `<input type="hidden" name="${escape(name)}" value="${escape(value)}">`,
          )
          .join('');
        response
          .writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          .end(
            `<!doctype html><title>Feishu</title><form>${hidden}<input name="mailbox" aria-label="Mailbox"><button>Continue</button></form>`,
          );
        return;
      }
      if (url.pathname === '/oauth/v3/token' && request.method === 'POST') {
        let body = '';
        request.on('data', (chunk: Buffer) => (body += chunk.toString()));
        request.on('end', () => {
          const { code } = z
            .object({ code: z.string() })
            .parse(JSON.parse(body));
          if (code.startsWith('fail')) {
            response
              .writeHead(200, { 'content-type': 'application/json' })
              .end(JSON.stringify({ code: 20003, msg: 'invalid code' }));
            return;
          }
          response.writeHead(200, { 'content-type': 'application/json' }).end(
            JSON.stringify({
              code: 0,
              access_token: Buffer.from(code).toString('base64url'),
            }),
          );
        });
        return;
      }
      if (
        url.pathname === '/open-apis/authen/v2/oauth/token' &&
        request.method === 'POST'
      ) {
        let body = '';
        request.on('data', (chunk: Buffer) => (body += chunk.toString()));
        request.on('end', () => {
          const asked = z
            .discriminatedUnion('grant_type', [
              z.object({
                grant_type: z.literal('authorization_code'),
                code: z.string(),
              }),
              z.object({
                grant_type: z.literal('refresh_token'),
                refresh_token: z.string(),
              }),
            ])
            .parse(JSON.parse(body));
          // The person's code, and how often their tokens were renewed.
          const [code, renewals] =
            asked.grant_type === 'authorization_code'
              ? [asked.code, 0]
              : [
                  Buffer.from(
                    asked.refresh_token.split('.')[0] ?? '',
                    'base64url',
                  ).toString(),
                  Number(asked.refresh_token.split('.r')[1] ?? 0) + 1,
                ];
          const answer =
            asked.grant_type === 'authorization_code'
              ? code.startsWith('fail')
                ? STAND_IN_TOKEN_ANSWERS.refused
                : undefined
              : Object.entries(STAND_IN_TOKEN_ANSWERS).find(([prefix]) =>
                  asked.refresh_token.startsWith(prefix),
                )?.[1];
          if (answer !== undefined) {
            response
              .writeHead(answer.status, { 'content-type': 'application/json' })
              .end(JSON.stringify(answer.body));
            return;
          }
          const person = Buffer.from(code).toString('base64url');
          // Real Feishu embeds every granted scope in both tokens (~8 KiB for 200).
          const wide = code.endsWith('|wide');
          const pad = wide ? `.${'s'.repeat(10_000)}` : '';
          const scope = wide
            ? `${STAND_IN_SCOPE} ${'im:message.group_at_msg:readonly '.repeat(300).trim()}`
            : STAND_IN_SCOPE;
          response.writeHead(200, { 'content-type': 'application/json' }).end(
            JSON.stringify({
              code: 0,
              // The first is the sign-in's; a renewed one differs, yet
              // user_info still reads the person from what precedes the dot.
              access_token:
                renewals === 0
                  ? `${person}${pad}`
                  : `${person}${pad}.${String(renewals)}`,
              expires_in: STAND_IN_ACCESS_SECONDS,
              refresh_token: `${person}${pad}.r${String(renewals)}`,
              refresh_token_expires_in: STAND_IN_REFRESH_SECONDS,
              scope,
              token_type: 'Bearer',
            }),
          );
        });
        return;
      }
      if (
        url.pathname === '/open-apis/auth/v3/tenant_access_token/internal' &&
        request.method === 'POST'
      ) {
        response
          .writeHead(200, { 'content-type': 'application/json' })
          .end(
            JSON.stringify({ code: 0, tenant_access_token: 'stand-in-app' }),
          );
        return;
      }
      if (url.pathname === '/open-apis/tenant/v2/tenant/query') {
        const app = request.headers.authorization === 'Bearer stand-in-app';
        response.writeHead(app ? 200 : 400, {
          'content-type': 'application/json',
        });
        response.end(
          JSON.stringify(
            app
              ? { code: 0, data: { tenant: { name: STAND_IN_ORGANIZATION } } }
              : { code: 99991672, msg: 'Access denied' },
          ),
        );
        return;
      }
      const appInfo =
        /^\/open-apis\/application\/v6\/applications\/([^/]+)$/.exec(
          url.pathname,
        );
      if (appInfo !== null) {
        const app = request.headers.authorization === 'Bearer stand-in-app';
        const id = decodeURIComponent(appInfo[1] ?? '');
        const readable = app && id !== STAND_IN_UNREADABLE_APP;
        response.writeHead(readable ? 200 : 400, {
          'content-type': 'application/json',
        });
        response.end(
          JSON.stringify(
            readable
              ? {
                  code: 0,
                  data: {
                    app: {
                      app_id: id,
                      scopes:
                        id === STAND_IN_UNTYPED_APP
                          ? STAND_IN_APP_SCOPES.map(({ scope }) => ({ scope }))
                          : STAND_IN_APP_SCOPES,
                    },
                  },
                }
              : { code: 99991672, msg: 'Access denied' },
          ),
        );
        return;
      }
      if (url.pathname === '/open-apis/authen/v1/user_info') {
        const token = (request.headers.authorization ?? '').replace(
          /^Bearer /,
          '',
        );
        const { union, mailbox } = who(
          Buffer.from(token.split('.')[0] ?? '', 'base64url').toString(),
        );
        const name = STAND_IN_NAMES[mailbox];
        response.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            code: 0,
            data: {
              union_id: union,
              enterprise_email: mailbox,
              tenant_key: 'stand-in',
              ...(name === undefined
                ? {}
                : {
                    name,
                    avatar_middle: `http://${request.headers.host ?? ''}/picture.png`,
                  }),
            },
          }),
        );
        return;
      }
      if (url.pathname === '/picture.png') {
        response
          .writeHead(200, { 'content-type': 'image/png' })
          .end(STAND_IN_PICTURE);
        return;
      }
      response.writeHead(404).end();
    },
  );
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  const { port } = address;
  return {
    url: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** Signs in to a hub in its own process; the session's Cookie header. */
export async function signInOver(endpoint: string, mailbox: string) {
  const begin = await fetch(`${endpoint}/login`, { redirect: 'manual' });
  const cookie = begin.headers.getSetCookie().map((c) => c.split(';')[0]);
  const authorize = new URL(String(begin.headers.get('location')));
  authorize.searchParams.set('mailbox', mailbox);
  const chosen = await fetch(authorize, { redirect: 'manual' });
  const back = await fetch(String(chosen.headers.get('location')), {
    redirect: 'manual',
    headers: { cookie: cookie.join('; ') },
  });
  assert.equal(back.headers.get('location'), '/');
  const session = back.headers
    .getSetCookie()
    .map((c) => c.split(';')[0] ?? '')
    .find((c) => c.startsWith('kinmesh-session='));
  assert.ok(session);
  return session;
}

const escape = (value: string) =>
  value.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
