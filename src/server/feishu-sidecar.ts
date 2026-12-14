import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Store } from '../persistence/store.js';
import type { AgentId, HumanId } from '../domain/contracts.js';
import { readFeishuKey } from '../runtime/managed.js';
import { describeFailure } from '../diagnostics.js';
import type { FeishuAccess } from './feishu-access.js';

/**
 * The largest request forwarded: a file of up to 20 MiB, which lark-cli
 * uploads in one piece, with the multipart form around it.
 */
const LIMIT = 21 * 1024 * 1024;
/** The one place requests go, as lark-cli names it, and its host. */
const TARGET = 'https://open.feishu.cn';
const TARGET_HOST = 'open.feishu.cn';
/** How far a request's time may be from the hub's, in seconds. */
const SKEW_SECONDS = 60;
/** How long Feishu may stay silent while it answers. */
const UPSTREAM_IDLE_MS = 60_000;
/**
 * How long the agents' keys are kept once read, so a request no agent
 * signed costs no query and no file read.
 */
const KEYS_MS = 2_000;

/**
 * Feishu's own codes, so lark-cli treats each refusal as Feishu would: an
 * access token it cannot use, access denied, a user token it does not
 * have, and a limit to retry after.
 */
const UNVERIFIED = 99991661;
const DENIED = 99991672;
const NO_USER_TOKEN = 99991668;
const RETRY = 99991400;

/** What the agent is told, and passes on to the person. */
const MESSAGE = {
  version: '这个版本的 lark-cli 与 Kinmesh 说不通，请更新它。',
  stale: '请求的时间与 Kinmesh 的时钟相差太多，请检查时钟后再试。',
  altered: '请求的内容与它的签名对不上，Kinmesh 不转发它。',
  unknown:
    'Kinmesh 认不出这个智能体的密钥。请确认它在 Kinmesh 里已连接，再在 T3 里重新启动它的 Codex。',
  refused: 'Kinmesh 只以提问的人的身份转发飞书开放平台的请求。',
  nobody: '这个智能体此刻没有在为谁工作，不能以谁的身份使用飞书。',
  several:
    '这个智能体此刻在同时为几个人工作，不能确定以谁的身份使用飞书，请稍后再试。',
  authorize: (origin: string) =>
    `提问的人还没有允许智能体以其身份使用飞书。请把这个链接给提问的人：${origin}/?settings=account&feishu=authorize ，授权后再问一次。`,
  unreachable: '连不上飞书，请稍后再试。',
  invalid: 'Kinmesh 读不懂这个请求。',
  tooLarge: '请求太大，Kinmesh 只转发 21 MiB 以内的请求。',
  mediaType: 'Kinmesh 读不懂这个请求的内容类型。',
  tooMany: '请求太频繁，请稍后再试。',
  failed: 'Kinmesh 出错了，请稍后再试。',
} as const;

/** A request the hub answers itself, and the short slug its log names. */
interface Refusal {
  status: 401 | 403 | 502;
  code: number;
  msg: string;
  reason: string;
}
const unverifiable = (reason: string, msg: string): Refusal => ({
  status: 401,
  code: UNVERIFIED,
  msg,
  reason,
});
const denied = (reason: string): Refusal => ({
  status: 403,
  code: DENIED,
  msg: MESSAGE.refused,
  reason,
});
const noUserToken = (reason: string, msg: string): Refusal => ({
  status: 401,
  code: NO_USER_TOKEN,
  msg,
  reason,
});

/** An agent the hub serves, and the key its lark-cli signs with. */
interface Signer {
  agentId: AgentId;
  key: Buffer;
}
/** What a request's headers prove: who signed it, and the body's digest. */
interface Signed {
  agent: AgentId;
  sha: string;
}

/** This hop's own headers: they never travel on, in either direction. */
const HOP = new Set([
  'connection',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
/**
 * What never reaches Feishu: this hop's framing, the caller's own
 * credentials and cookies, who the proxies say the caller is, and what
 * lark-cli says to the hub.
 */
const NOT_FORWARDED = new Set([
  'host',
  'content-length',
  'expect',
  'cookie',
  'authorization',
  'forwarded',
  'x-real-ip',
  'x-lark-body-sha256',
]);
/** Headers the Connection header names belong to this hop too. */
const namedBy = (headers: IncomingHttpHeaders) =>
  new Set(
    (headers.connection ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );
const hopByHop = (name: string, named: Set<string>) =>
  HOP.has(name) || name.startsWith('proxy-') || named.has(name);

/** The request's headers as Feishu receives them, carrying the person's token. */
function upstreamHeaders(
  request: FastifyRequest,
  body: Buffer,
  token: string,
): OutgoingHttpHeaders {
  const named = namedBy(request.headers);
  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(request.headers))
    if (
      value !== undefined &&
      !hopByHop(name, named) &&
      !NOT_FORWARDED.has(name) &&
      !name.startsWith('x-forwarded-') &&
      !name.startsWith('x-lark-proxy-')
    )
      headers[name] = value;
  if (body.length > 0 || !['GET', 'HEAD', 'TRACE'].includes(request.method))
    headers['content-length'] = String(body.length);
  headers.authorization = `Bearer ${token}`;
  return headers;
}

/** A path stepping out of `/open-apis/` with dot segments, plain or encoded. */
const DOT_SEGMENT = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i;

/**
 * Lark-cli's auth sidecar, served by the hub: an agent's lark-cli in T3
 * sends each Feishu Open Platform request here unsigned by any credential,
 * signed with the key the hub wrote into the agent's Codex home. The hub
 * tells the agent by its key, the person by the one message the agent is
 * answering in T3, and sends the request on to Feishu with that person's
 * user token, unchanged otherwise; Feishu's answer comes back unchanged.
 * Every refusal is a Feishu-shaped `{code, msg}` that lark-cli passes on to
 * the agent. Nothing a request carries, nor the token, is logged.
 */
export async function registerFeishuSidecar(
  app: FastifyInstance,
  store: Store,
  options: {
    /** The hub's private directory, holding the agents' keys. */
    directory: string;
    access: FeishuAccess;
    /** Feishu's origin, or a test's stand-in. */
    upstream: string;
    /** The hub's origin, where a person authorizes. */
    origin: string;
  },
): Promise<void> {
  const upstream = new URL(options.upstream);
  if (!['http:', 'https:'].includes(upstream.protocol))
    throw new Error('Feishu upstream must be HTTP(S)');
  const send = upstream.protocol === 'https:' ? httpsRequest : httpRequest;

  /** An agent's key; one that cannot be read leaves the agent unknown. */
  function keyOf(agentId: AgentId) {
    try {
      return readFeishuKey(options.directory, agentId);
    } catch {
      return null;
    }
  }
  /**
   * The keys of the agents the hub serves, read at most once every
   * `KEYS_MS`; requests at the same moment share one read.
   */
  let keys: { until: number; signers: Promise<Signer[]> } | null = null;
  function signers(now: number) {
    if (keys === null || now >= keys.until) {
      const read = store.managed.serving().then((served) =>
        served.flatMap(({ agentId }) => {
          const key = keyOf(agentId);
          return key === null
            ? []
            : [{ agentId, key: Buffer.from(key, 'utf8') }];
        }),
      );
      const kept = { until: now + KEYS_MS, signers: read };
      keys = kept;
      // A failed read is not kept: the next request reads again.
      read.catch(() => {
        if (keys === kept) keys = null;
      });
    }
    return keys.signers;
  }
  /**
   * The agent whose lark-cli signed the request and the body digest it
   * signed, or why it is refused: the first check that fails answers. Only
   * the headers are read, so a request is refused before its body is. A
   * path stepping out of `/open-apis/` counts as another place.
   */
  async function verify(request: FastifyRequest): Promise<Signed | Refusal> {
    const header = (name: string) => {
      const value = request.headers[name];
      return typeof value === 'string' ? value : null;
    };
    const version = header('x-lark-proxy-version');
    if (version !== 'v1') return unverifiable('version', MESSAGE.version);
    const timestamp = header('x-lark-proxy-timestamp');
    if (
      timestamp === null ||
      !/^\d{1,12}$/.test(timestamp) ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > SKEW_SECONDS
    )
      return unverifiable('stale', MESSAGE.stale);
    // The digest lark-cli claims is what it signs; the body is held to it
    // once the signature proves the claim.
    const sha = header('x-lark-body-sha256');
    if (sha === null || !/^[0-9a-f]{64}$/.test(sha))
      return unverifiable('body', MESSAGE.altered);
    if (
      header('x-lark-proxy-target') !== TARGET ||
      DOT_SEGMENT.test(request.url.split('?')[0] ?? '')
    )
      return denied('target');
    if (header('x-lark-proxy-identity') !== 'user') return denied('identity');
    if (header('x-lark-proxy-auth-header') !== 'Authorization')
      return denied('auth-header');
    const signature = header('x-lark-proxy-signature');
    if (signature === null || !/^[0-9a-f]{64}$/.test(signature))
      return unverifiable('signature', MESSAGE.unknown);
    const given = Buffer.from(signature, 'hex');
    const canonical = [
      version,
      request.method,
      TARGET_HOST,
      request.url,
      sha,
      timestamp,
      'user',
      'Authorization',
    ].join('\n');
    // Every agent the hub serves is tried, so no key's place shows in time.
    const matched: AgentId[] = [];
    for (const { agentId, key } of await signers(Date.now())) {
      const expected = createHmac('sha256', key).update(canonical).digest();
      if (timingSafeEqual(expected, given)) matched.push(agentId);
    }
    const [agent] = matched;
    // The keys may be a moment old: the agent must still be served now.
    return matched.length === 1 &&
      agent !== undefined &&
      (await store.managed.serving()).some((served) => served.agentId === agent)
      ? { agent, sha }
      : unverifiable('signature', MESSAGE.unknown);
  }
  /** The person the agent works for now, and their token; or a refusal. */
  async function person(
    agentId: AgentId,
  ): Promise<{ humanId: HumanId; token: string } | Refusal> {
    const people = await store.inbox.workingFor(agentId);
    const [humanId] = people;
    if (humanId === undefined) return noUserToken('nobody', MESSAGE.nobody);
    if (people.length > 1) return noUserToken('several', MESSAGE.several);
    let token: string | null;
    try {
      token = await options.access.token(humanId, Date.now());
    } catch {
      // Feishu could not renew it now; the authorization stays.
      return {
        status: 502,
        code: RETRY,
        msg: MESSAGE.unreachable,
        reason: 'renewal',
      };
    }
    return token === null
      ? noUserToken('unauthorized', MESSAGE.authorize(options.origin))
      : { humanId, token };
  }
  /**
   * Sends the request on; resolves with Feishu's answer as it starts.
   * Nothing is sent for a caller already gone (`gone`), and one that goes
   * away no longer waits for Feishu.
   */
  function forward(
    request: FastifyRequest,
    body: Buffer,
    token: string,
    gone: AbortSignal,
  ) {
    return new Promise<IncomingMessage>((resolve, reject) => {
      if (gone.aborted) {
        reject(new Error('The caller has gone'));
        return;
      }
      const outgoing = send(
        {
          protocol: upstream.protocol,
          hostname: upstream.hostname.replace(/^\[(.*)\]$/, '$1'),
          ...(upstream.port === '' ? {} : { port: Number(upstream.port) }),
          method: request.method,
          path: request.url,
          headers: upstreamHeaders(request, body, token),
          timeout: UPSTREAM_IDLE_MS,
          signal: gone,
        },
        resolve,
      );
      outgoing.on('error', reject);
      outgoing.on('timeout', () => {
        outgoing.destroy(new Error('Feishu went silent'));
      });
      outgoing.end(body);
    });
  }
  const refuse = (
    request: FastifyRequest,
    reply: FastifyReply,
    refusal: Refusal,
  ) => {
    request.log.warn({ reason: refusal.reason }, 'feishu_refused');
    return reply
      .code(refusal.status)
      .send({ code: refusal.code, msg: refusal.msg });
  };

  /** Each verified request's signer, and whether its caller has gone. */
  const verified = new WeakMap<
    FastifyRequest,
    Signed & { gone: AbortSignal }
  >();

  // Its own scope: the body parser, error answers and compression here
  // reach no other route; the hub's hooks and rate limit still apply.
  await app.register((scope, _options, done) => {
    // A request is verified from its headers before its body is read; one
    // refused closes its connection, so its body is never taken in.
    scope.addHook('onRequest', async (request, reply) => {
      const signed = await verify(request);
      if ('reason' in signed) {
        reply.header('connection', 'close');
        return refuse(request, reply, signed);
      }
      // From here on, a caller that goes away has nothing sent for it.
      const gone = new AbortController();
      reply.raw.once('close', () => {
        if (!reply.raw.writableFinished) gone.abort();
      });
      verified.set(request, { ...signed, gone: gone.signal });
    });
    // Every body arrives as the bytes lark-cli signed, whatever its type
    // or encoding.
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: LIMIT },
      (_request, body, done) => {
        done(null, body);
      },
    );
    // Even a failure answers as Feishu would, so lark-cli says why.
    scope.setErrorHandler((error, request, reply) => {
      const known = z.object({ statusCode: z.number().int() }).safeParse(error);
      const status =
        known.success && [400, 413, 415, 429].includes(known.data.statusCode)
          ? known.data.statusCode
          : 500;
      if (status === 500)
        request.log.error(
          {
            route: request.routeOptions.url,
            method: request.method,
            status,
            ...describeFailure(error),
          },
          'failed',
        );
      else
        request.log.warn(
          { reason: `http-${String(status)}` },
          'feishu_refused',
        );
      void reply.code(status).send(
        status === 429
          ? { code: RETRY, msg: MESSAGE.tooMany }
          : {
              code: status,
              msg:
                status === 400
                  ? MESSAGE.invalid
                  : status === 413
                    ? MESSAGE.tooLarge
                    : status === 415
                      ? MESSAGE.mediaType
                      : MESSAGE.failed,
            },
      );
    });
    // Feishu's answer is already encoded as Feishu chose, and the request
    // is sent on as it came.
    scope.all(
      '/open-apis/*',
      { bodyLimit: LIMIT, compress: false, decompress: false },
      async (request, reply) => {
        const signed = verified.get(request);
        if (signed === undefined) throw new Error('Request was not verified');
        const { agent, gone } = signed;
        const body = Buffer.isBuffer(request.body)
          ? request.body
          : Buffer.alloc(0);
        if (createHash('sha256').update(body).digest('hex') !== signed.sha)
          return refuse(request, reply, unverifiable('body', MESSAGE.altered));
        const found = await person(agent);
        if ('reason' in found) return refuse(request, reply, found);
        let answer: IncomingMessage;
        try {
          answer = await forward(request, body, found.token, gone);
        } catch {
          return refuse(request, reply, {
            status: 502,
            code: RETRY,
            msg: MESSAGE.unreachable,
            reason: gone.aborted ? 'gone' : 'upstream',
          });
        }
        const status = answer.statusCode ?? 502;
        const named = namedBy(answer.headers);
        reply.code(status);
        for (const [name, value] of Object.entries(answer.headers))
          if (
            value !== undefined &&
            !hopByHop(name, named) &&
            name !== 'set-cookie'
          )
            reply.header(name, value);
        request.log.info(
          {
            agent,
            person: found.humanId,
            method: request.method,
            path: request.url.split('?')[0],
            status,
          },
          'feishu_forwarded',
        );
        return reply.send(answer);
      },
    );
    done();
  });
}
