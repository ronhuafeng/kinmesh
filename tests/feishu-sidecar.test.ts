/**
 * Proves the hub serves lark-cli's auth sidecar as lark-cli expects it: a
 * request signed with the key of an active agent the hub serves goes to
 * Feishu as the one person the agent works for in T3, with that person's
 * token and nothing else of Kinmesh's or the proxies', its bytes, query and
 * encoding unchanged, and Feishu's answer comes back unchanged. Everything
 * else is refused with a Feishu-shaped `{code, msg}` before Feishu is asked:
 * a request it cannot verify, one for another place, identity or header,
 * one from an agent it does not serve, and one when the agent works for
 * nobody, several people, or someone who has not authorized it. What its
 * headers already refuse is answered before its body is read. Nothing
 * logged carries a token, a body or a query.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { connect } from 'node:net';
import { Writable } from 'node:stream';
import { gunzipSync, gzipSync } from 'node:zlib';
import { z } from 'zod';
import { createApp } from '../src/server/app.js';
import { deliver } from '../src/inbox/worker.js';
import { feishuAccess } from '../src/server/feishu-access.js';
import {
  managedDirectory,
  newFeishuKey,
  writeFeishuKey,
} from '../src/runtime/managed.js';
import type { GrantInput, Principal } from '../src/domain/agents.js';
import type { HumanId } from '../src/domain/contracts.js';
import { assistantRead, due, inboxFixture } from './inbox-helpers.js';
import { postInput } from './communication-helpers.js';
import { rawDatabase } from './raw.js';
import { launch, launched, options, reference } from './t3-helpers.js';
import { feishuPerson, standInFeishu } from './feishu.js';

/** Feishu's codes the sidecar answers with, as lark-cli reads them. */
const UNVERIFIED = 99991661;
const DENIED = 99991672;
const NO_USER_TOKEN = 99991668;
const RETRY = 99991400;
const UNKNOWN =
  'Kinmesh 认不出这个智能体的密钥。请确认它在 Kinmesh 里已连接，再在 T3 里重新启动它的 Codex。';
const REFUSED = 'Kinmesh 只以提问的人的身份转发飞书开放平台的请求。';
const NOBODY = '这个智能体此刻没有在为谁工作，不能以谁的身份使用飞书。';
const SEVERAL =
  '这个智能体此刻在同时为几个人工作，不能确定以谁的身份使用飞书，请稍后再试。';
const UNREACHABLE = '连不上飞书，请稍后再试。';
const authorize = (origin: string) =>
  `提问的人还没有允许智能体以其身份使用飞书。请把这个链接给提问的人：${origin}/?settings=account&feishu=authorize ，授权后再问一次。`;

const Refusal = z.strictObject({ code: z.number().int(), msg: z.string() });
const LogLine = z.looseObject({ msg: z.string() });

/** The first request every lark-cli command sends. */
const USER_INFO = '/open-apis/authen/v1/user_info';
/** An answer the stand-in for Feishu sends gzip-encoded, as Feishu may. */
const GZIPPED = gzipSync(
  JSON.stringify({ code: 0, data: { items: Array(200).fill('压缩的答复') } }),
);
type Method = 'GET' | 'POST' | 'DELETE';

const sha256 = (body: Buffer) =>
  createHash('sha256').update(body).digest('hex');
/**
 * The headers lark-cli's auth sidecar transport sends: what it declares,
 * signed with the agent's key (its text as UTF-8) over the canonical
 * string. A test may declare something else; it is signed as declared.
 */
function larkHeaders(
  key: string,
  method: Method,
  url: string,
  body: Buffer,
  declared: Partial<{
    version: string;
    target: string;
    identity: string;
    authHeader: string;
    timestamp: string;
    sha: string;
  }> = {},
) {
  const sent = {
    version: 'v1',
    target: 'https://open.feishu.cn',
    identity: 'user',
    authHeader: 'Authorization',
    timestamp: String(Math.floor(Date.now() / 1000)),
    sha: sha256(body),
    ...declared,
  };
  const canonical = [
    sent.version,
    method,
    new URL(sent.target).host,
    url,
    sent.sha,
    sent.timestamp,
    sent.identity,
    sent.authHeader,
  ].join('\n');
  return {
    'x-lark-proxy-version': sent.version,
    'x-lark-proxy-target': sent.target,
    'x-lark-proxy-identity': sent.identity,
    'x-lark-proxy-auth-header': sent.authHeader,
    'x-lark-proxy-timestamp': sent.timestamp,
    'x-lark-body-sha256': sent.sha,
    'x-lark-proxy-signature': createHmac('sha256', Buffer.from(key, 'utf8'))
      .update(canonical)
      .digest('hex'),
  };
}

/**
 * A stand-in for Feishu that answers each request with what it received:
 * the body, status 201 on `/open-apis/test/created`, a header and a cookie
 * of its own; and a gzip-encoded answer on `/open-apis/test/gzipped`.
 */
async function startUpstream() {
  const received: {
    method: string;
    url: string;
    headers: IncomingHttpHeaders;
    body: Buffer;
  }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const url = request.url ?? '/';
      received.push({
        method: request.method ?? '',
        url,
        headers: request.headers,
        body,
      });
      const path = new URL(url, 'http://upstream').pathname;
      if (path === '/open-apis/test/gzipped') {
        response
          .writeHead(200, {
            'content-type': 'application/json; charset=utf-8',
            'content-encoding': 'gzip',
            'content-length': String(GZIPPED.length),
          })
          .end(GZIPPED);
        return;
      }
      response
        .writeHead(path === '/open-apis/test/created' ? 201 : 200, {
          'content-type': request.headers['content-type'] ?? 'application/json',
          'content-length': String(body.length),
          'x-upstream-trace': 'trace-1',
          'set-cookie': 'upstream=1; Path=/',
        })
        .end(body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return {
    url: `http://127.0.0.1:${String(address.port)}`,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** The worker credential the hub holds: what the Inbox worker needs. */
const WORKER_GRANT = {
  label: 'Kinmesh worker',
  scopes: [
    'agents:read',
    'channels:read',
    'channels:write',
    'tasks:read',
    'tasks:write',
    'tasks:review',
    'executions:read',
    'executions:write',
  ],
  lifetimeSeconds: 3600,
} satisfies GrantInput;

/**
 * An agent the hub serves with a lark-cli key, on a hub whose Feishu is a
 * stand-in that echoes, and whose log a test reads.
 */
async function sidecarFixture() {
  const upstream = await startUpstream();
  const f = await inboxFixture();
  const lines: string[] = [];
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      lines.push(...chunk.toString().split('\n').filter(Boolean));
      done();
    },
  });
  const hub = await createApp(
    { ...f.config, feishu: { ...f.config.feishu, standIn: upstream.url } },
    f.store,
    undefined,
    undefined,
    {},
    { feishu: standInFeishu, logStream },
  );
  const directory = managedDirectory(f.config.state);
  await f.store.t3Connections.saveConnection(
    f.principal,
    f.teamId,
    options.endpoint,
    reference.environmentId,
  );
  const issued = await f.store.managed.connect(
    f.principal,
    f.teamId,
    f.agent.id,
    { ...launch.model },
    WORKER_GRANT,
  );
  assert.ok(issued);
  // The worker answers with the credential the hub now holds for it.
  writeFileSync(f.binding.tokenFile, JSON.stringify({ token: issued.token }));
  const key = newFeishuKey();
  writeFeishuKey(directory, f.agent.id, key);
  const access = feishuAccess(directory, f.store, standInFeishu);
  const grace = await f.store.signIn(feishuPerson('grace@example.com'));
  /** lark-cli's request, signed with `signer` (the agent's key by default). */
  function call(
    method: Method,
    url: string,
    request: {
      body?: Buffer;
      headers?: Record<string, string>;
      signer?: string;
      declared?: Parameters<typeof larkHeaders>[4];
    } = {},
  ) {
    const body = request.body ?? Buffer.alloc(0);
    return hub.inject({
      method,
      url,
      headers: {
        ...request.headers,
        ...larkHeaders(
          request.signer ?? key,
          method,
          url,
          body,
          request.declared,
        ),
      },
      ...(body.length > 0 ? { payload: body } : {}),
    });
  }
  return {
    ...f,
    hub,
    upstream,
    lines,
    key,
    grace,
    asGrace: { kind: 'human', humanId: grace.id } satisfies Principal,
    call,
    /** The person lets agents use Feishu as them; their token is `token:<code>`. */
    async authorize(humanId: HumanId, code: string) {
      await access.keep(
        humanId,
        await standInFeishu.grant(code, `${f.config.origin}/login/callback`),
        Date.now(),
      );
    },
    async dispose() {
      await hub.close();
      await upstream.close();
      await f.dispose();
    },
  };
}
type Fixture = Awaited<ReturnType<typeof sidecarFixture>>;

const signal = () => new AbortController().signal;
/** The run T3 reports for the thread's first message. */
const RUN = z.string().parse(launched.runId);
async function mention(f: Fixture, as: Principal = f.principal) {
  return await f.store.messages.post(
    as,
    f.teamId,
    f.channelId,
    postInput({ mentions: [{ kind: 'agent', id: f.agent.id }] }),
  );
}
/** One worker attempt at whatever is due for the agent. */
async function attempt(f: Fixture) {
  await due(f.dbPath);
  const claim = await f.inbox.claim([f.agent.id]);
  assert.ok(claim);
  await deliver(f.store, claim, f.binding, f.factory, signal());
  return f.inbox.get(claim.id);
}
/** T3's view of the thread: one run, waiting for an approval. */
function waitingThread() {
  const base = assistantRead();
  const [run] = base.recentRuns;
  assert.ok(run);
  return {
    ...base,
    thread: {
      ...base.thread,
      status: 'waiting',
      activeRunId: RUN,
      latestRunId: RUN,
      pendingRequestCount: 1,
    },
    recentRuns: [{ ...run, runId: RUN, status: 'waiting' }],
    items: [],
  };
}
/** The owner's message reaches T3, and its run is under way there. */
async function ownerAsks(f: Fixture) {
  await mention(f);
  f.wire.values.t3_thread_read = waitingThread();
  const delivery = await attempt(f);
  assert.equal(delivery.state, 'waiting', delivery.reason);
}
/** Grace's message is steered into the run already answering the owner. */
async function graceSteers(f: Fixture) {
  // The owner's run stays waiting in T3 however long the test has taken,
  // so the next claim is Grace's message, not the owner's come due again.
  const raw = rawDatabase(f.dbPath);
  try {
    await raw.exec(
      "UPDATE agent_inbox SET next_attempt = next_attempt + 3600000 WHERE state = 'waiting'",
    );
  } finally {
    await raw.close();
  }
  const message = await mention(f, f.asGrace);
  f.wire.values.t3_thread_send = {
    threadId: launched.threadId,
    messageId: 'fixture-sent-message',
    runId: RUN,
    status: 'running',
    delivery: 'steered',
  };
  const claim = await f.inbox.claim([f.agent.id]);
  assert.ok(claim);
  assert.equal(claim.messageId, message.id);
  await deliver(f.store, claim, f.binding, f.factory, signal());
  assert.equal((await f.inbox.get(claim.id)).steered, true);
}
/** A body the size of the largest file lark-cli uploads in one piece. */
const LARGE = 20 * 1024 * 1024;
/**
 * Sends the hub only the head of a POST that declares a `LARGE` body, and
 * reads what comes back until the hub closes the connection: an answer that
 * arrives proves the hub did not wait for the body, which is never sent.
 */
async function headOnly(
  port: number,
  path: string,
  headers: Record<string, string>,
) {
  const socket = connect(port, '127.0.0.1');
  try {
    await once(socket, 'connect');
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    const ended = once(socket, 'end');
    socket.write(
      [
        `POST ${path} HTTP/1.1`,
        `host: 127.0.0.1:${String(port)}`,
        'content-type: application/octet-stream',
        `content-length: ${String(LARGE)}`,
        ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
        '',
        '',
      ].join('\r\n'),
    );
    await ended;
    const [head = '', body = ''] = Buffer.concat(chunks)
      .toString()
      .split('\r\n\r\n');
    const [statusLine = '', ...fields] = head.split('\r\n');
    return {
      status: Number(statusLine.split(' ')[1]),
      connection: fields
        .find((field) => field.toLowerCase().startsWith('connection:'))
        ?.slice('connection:'.length)
        .trim()
        .toLowerCase(),
      body: Refusal.parse(JSON.parse(body)),
    };
  } finally {
    socket.destroy();
  }
}

/** The hub's own answer: status, Feishu's code and, if given, message. */
function refused(
  response: Awaited<ReturnType<Fixture['call']>>,
  status: number,
  code: number,
  msg?: string,
) {
  assert.equal(response.statusCode, status, response.body);
  const body = Refusal.parse(response.json());
  assert.equal(body.code, code);
  assert.ok(body.msg.length > 0);
  if (msg !== undefined) assert.equal(body.msg, msg);
}

await test('the sidecar forwards only what an active agent it serves signed, as lark-cli signs it', async () => {
  const f = await sidecarFixture();
  try {
    await ownerAsks(f);
    await f.authorize(f.owner.id, 'owner-code');
    // What lark-cli sends as it should is forwarded.
    assert.equal((await f.call('GET', USER_INFO)).statusCode, 200);
    assert.equal(f.upstream.received.length, 1);
    const reached = () => f.upstream.received.length;

    // Signed with a key the hub never gave out.
    refused(
      await f.call('GET', USER_INFO, { signer: newFeishuKey() }),
      401,
      UNVERIFIED,
      UNKNOWN,
    );
    // Signed for one request, sent as another.
    const other = '/open-apis/contact/v3/users/me';
    const forged = await f.hub.inject({
      method: 'GET',
      url: other,
      headers: larkHeaders(f.key, 'GET', USER_INFO, Buffer.alloc(0)),
    });
    refused(forged, 401, UNVERIFIED, UNKNOWN);
    // A signature that is not one.
    refused(
      await f.hub.inject({
        method: 'GET',
        url: USER_INFO,
        headers: {
          ...larkHeaders(f.key, 'GET', USER_INFO, Buffer.alloc(0)),
          'x-lark-proxy-signature': 'not-a-signature',
        },
      }),
      401,
      UNVERIFIED,
      UNKNOWN,
    );
    // Another version of the protocol.
    refused(
      await f.call('GET', USER_INFO, { declared: { version: 'v2' } }),
      401,
      UNVERIFIED,
    );
    // Too old, or from too far ahead: a replay or a wrong clock.
    const now = Math.floor(Date.now() / 1000);
    for (const timestamp of [now - 120, now + 120, 'soon'])
      refused(
        await f.call('GET', USER_INFO, {
          declared: { timestamp: String(timestamp) },
        }),
        401,
        UNVERIFIED,
      );
    // A body other than the one signed.
    refused(
      await f.call('POST', '/open-apis/im/v1/messages', {
        body: Buffer.from('{"text":"changed on the way"}'),
        headers: { 'content-type': 'application/json' },
        declared: { sha: sha256(Buffer.from('{"text":"as signed"}')) },
      }),
      401,
      UNVERIFIED,
    );
    // Signed, but for elsewhere, as the bot, or into another header.
    for (const declared of [
      { target: 'https://open.larksuite.com' },
      { target: 'https://mcp.feishu.cn' },
      { identity: 'bot' },
      { authHeader: 'X-Lark-MCP-UAT' },
    ])
      refused(
        await f.call('GET', USER_INFO, { declared }),
        403,
        DENIED,
        REFUSED,
      );
    assert.equal(reached(), 1);

    // An agent disabled is no longer one the hub acts for.
    await f.store.agents.lifecycle(
      f.principal,
      f.teamId,
      f.agent.id,
      'disabled',
    );
    refused(await f.call('GET', USER_INFO), 401, UNVERIFIED, UNKNOWN);
    assert.equal(reached(), 1);
  } finally {
    await f.dispose();
  }
});

await test('the sidecar acts as the one person the agent works for, and passes bytes both ways unchanged', async () => {
  const f = await sidecarFixture();
  try {
    const reached = () => f.upstream.received.length;
    // Nobody's message is under way in T3.
    refused(await f.call('GET', USER_INFO), 401, NO_USER_TOKEN, NOBODY);
    // The owner's is, but they have not let agents use Feishu as them.
    await ownerAsks(f);
    refused(
      await f.call('GET', USER_INFO),
      401,
      NO_USER_TOKEN,
      authorize(f.config.origin),
    );
    assert.equal(reached(), 0);

    await f.authorize(f.owner.id, 'owner-code');
    await f.authorize(f.grace.id, 'grace-code');

    // The owner's token goes, and nothing of Kinmesh's or the proxies'.
    const query = '/open-apis/drive/v1/files?page_size=50&folder_token=fld%2F1';
    const read = await f.call('GET', query, {
      headers: {
        'user-agent': 'lark-cli/1.0.101',
        'x-tt-logid': 'log-1',
        authorization: 'Bearer agent-own-credential',
        cookie: 'kinmesh-login=state; other=1',
        forwarded: 'for=10.0.0.1',
        'x-forwarded-for': '10.0.0.1',
        'x-forwarded-proto': 'https',
        'x-real-ip': '10.0.0.1',
        'proxy-authorization': 'Basic cHJveHk6cHJveHk=',
      },
    });
    assert.equal(read.statusCode, 200, read.body);
    const [seen] = f.upstream.received;
    assert.ok(seen);
    assert.equal(seen.method, 'GET');
    assert.equal(seen.url, query);
    assert.equal(seen.headers.authorization, 'Bearer token:owner-code');
    assert.equal(seen.headers['user-agent'], 'lark-cli/1.0.101');
    assert.equal(seen.headers['x-tt-logid'], 'log-1');
    assert.equal(seen.headers.host, new URL(f.upstream.url).host);
    assert.deepEqual(
      Object.keys(seen.headers).filter(
        (name) =>
          ['cookie', 'forwarded', 'x-real-ip'].includes(name) ||
          name.startsWith('x-forwarded-') ||
          name.startsWith('x-lark-') ||
          name.startsWith('proxy-'),
      ),
      [],
    );

    // A file, gzip-encoded by lark-cli and larger than the hub's own
    // limit, arrives as the same bytes; Feishu's status, headers and body
    // come back as they were, without its cookie.
    const upload = gzipSync(randomBytes(40_000));
    const uploadUrl = '/open-apis/test/created?parent_type=explorer';
    const created = await f.call('POST', uploadUrl, {
      body: upload,
      headers: {
        'content-type': 'application/octet-stream',
        'content-encoding': 'gzip',
      },
    });
    assert.equal(created.statusCode, 201, created.body);
    const sent = f.upstream.received.at(-1);
    assert.ok(sent);
    assert.equal(sent.url, uploadUrl);
    assert.equal(sent.headers['content-encoding'], 'gzip');
    assert.equal(sent.headers['content-length'], String(upload.length));
    assert.ok(sent.body.equals(upload));
    assert.ok(created.rawPayload.equals(upload));
    assert.equal(created.headers['content-type'], 'application/octet-stream');
    assert.equal(created.headers['content-length'], String(upload.length));
    assert.equal(created.headers['x-upstream-trace'], 'trace-1');
    assert.equal(created.headers['set-cookie'], undefined);

    // An answer Feishu did not encode is not encoded by the hub either.
    const message = Buffer.from(
      JSON.stringify({ text: 'body-secret-marker', padding: 'x'.repeat(4096) }),
    );
    const messageUrl =
      '/open-apis/im/v1/messages?receive_id_type=chat_id&marker=query-secret-marker';
    const posted = await f.call('POST', messageUrl, {
      body: message,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'accept-encoding': 'br, gzip',
      },
    });
    assert.equal(posted.statusCode, 200, posted.body);
    assert.equal(posted.headers['content-encoding'], undefined);
    assert.ok(posted.rawPayload.equals(message));
    assert.equal(f.upstream.received.at(-1)?.url, messageUrl);
    assert.equal(
      f.upstream.received.at(-1)?.headers['accept-encoding'],
      'br, gzip',
    );

    // One Feishu did encode comes back still encoded.
    const gzipped = await f.call('GET', '/open-apis/test/gzipped', {
      headers: { 'accept-encoding': 'gzip' },
    });
    assert.equal(gzipped.statusCode, 200);
    assert.equal(gzipped.headers['content-encoding'], 'gzip');
    assert.ok(gzipped.rawPayload.equals(GZIPPED));
    assert.deepEqual(
      JSON.parse(gunzipSync(gzipped.rawPayload).toString()),
      JSON.parse(gunzipSync(GZIPPED).toString()),
    );
    assert.equal(reached(), 4);

    // Feishu cannot be reached.
    await f.upstream.close();
    refused(await f.call('GET', USER_INFO), 502, RETRY, UNREACHABLE);

    // Grace's message joined the owner's run: whose token is unclear.
    await graceSteers(f);
    refused(await f.call('GET', USER_INFO), 401, NO_USER_TOKEN, SEVERAL);

    // An agent the hub no longer serves is not recognized, key or not.
    await f.store.managed.disconnect(f.principal, f.teamId, f.agent.id);
    refused(await f.call('GET', USER_INFO), 401, UNVERIFIED, UNKNOWN);
    assert.equal(reached(), 4);

    // The log says who acted for whom and where; never what was sent.
    const logged = f.lines.map((line) => LogLine.parse(JSON.parse(line)));
    const forwarded = logged.filter((line) => line.msg === 'feishu_forwarded');
    assert.deepEqual(
      forwarded.map((line) => [
        line.agent,
        line.person,
        line.method,
        line.path,
      ]),
      [
        [f.agent.id, f.owner.id, 'GET', '/open-apis/drive/v1/files'],
        [f.agent.id, f.owner.id, 'POST', '/open-apis/test/created'],
        [f.agent.id, f.owner.id, 'POST', '/open-apis/im/v1/messages'],
        [f.agent.id, f.owner.id, 'GET', '/open-apis/test/gzipped'],
      ],
    );
    assert.deepEqual(
      logged
        .filter((line) => line.msg === 'feishu_refused')
        .map((line) => line.reason),
      ['nobody', 'unauthorized', 'upstream', 'several', 'signature'],
    );
    const log = f.lines.join('\n');
    for (const secret of [
      'owner-code',
      'grace-code',
      'agent-own-credential',
      'body-secret-marker',
      'query-secret-marker',
      'fld%2F1',
      'page_size',
      f.key,
    ])
      assert.ok(!log.includes(secret), secret);
  } finally {
    await f.dispose();
  }
});

await test(
  'a request its headers refuse is answered before its body is read',
  {
    // An answer never comes if the hub waits for the body; this bounds that.
    timeout: 30_000,
  },
  async () => {
    const f = await sidecarFixture();
    try {
      await f.hub.listen({ port: 0, host: '127.0.0.1' });
      const address = f.hub.server.address();
      assert.ok(address !== null && typeof address === 'object');
      const upload = '/open-apis/drive/v1/medias/upload_all';
      const declared = { sha: sha256(Buffer.from('a file of 20 MiB')) };
      const cases = [
        // Nothing of lark-cli's.
        { headers: {}, status: 401, code: UNVERIFIED },
        // Signed with a key the hub never gave out.
        {
          headers: larkHeaders(
            newFeishuKey(),
            'POST',
            upload,
            Buffer.alloc(0),
            declared,
          ),
          status: 401,
          code: UNVERIFIED,
          msg: UNKNOWN,
        },
        // Signed by the agent, for elsewhere.
        {
          headers: larkHeaders(f.key, 'POST', upload, Buffer.alloc(0), {
            ...declared,
            target: 'https://open.larksuite.com',
          }),
          status: 403,
          code: DENIED,
          msg: REFUSED,
        },
      ];
      for (const refusal of cases) {
        const answer = await headOnly(address.port, upload, refusal.headers);
        assert.equal(answer.status, refusal.status);
        assert.equal(answer.connection, 'close');
        assert.equal(answer.body.code, refusal.code);
        if (refusal.msg !== undefined)
          assert.equal(answer.body.msg, refusal.msg);
      }
      assert.equal(f.upstream.received.length, 0);
      const logged = f.lines.map((line) => LogLine.parse(JSON.parse(line)));
      assert.deepEqual(
        logged
          .filter((line) => line.msg === 'feishu_refused')
          .map((line) => line.reason),
        ['version', 'signature', 'target'],
      );
    } finally {
      await f.dispose();
    }
  },
);
