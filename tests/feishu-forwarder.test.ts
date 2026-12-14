import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import {
  createServer,
  request,
  type IncomingHttpHeaders,
  type Server,
} from 'node:http';
import { gzipSync } from 'node:zlib';
import {
  forwarderServer,
  startForwarder,
} from '../deploy/k3s/base/feishu-forwarder.js';

const portOf = (server: Server) => {
  const address = server.address();
  assert.ok(address !== null && typeof address === 'object');
  return address.port;
};
/** A request through `port`, as lark-cli sends one; its answer whole. */
function send(
  port: number,
  options: {
    method: string;
    path: string;
    headers: Record<string, string>;
    body?: Buffer;
  },
) {
  return new Promise<{
    status: number;
    headers: IncomingHttpHeaders;
    body: Buffer;
  }>((resolve, reject) => {
    const sent = request(
      {
        host: '127.0.0.1',
        port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (answer) => {
        const chunks: Buffer[] = [];
        answer.on('data', (chunk: Buffer) => chunks.push(chunk));
        answer.on('end', () => {
          resolve({
            status: answer.statusCode ?? 0,
            headers: answer.headers,
            body: Buffer.concat(chunks),
          });
        });
        answer.on('error', reject);
      },
    );
    sent.on('error', reject);
    sent.end(options.body);
  });
}

/**
 * Proves the forwarder beside T3 changes nothing lark-cli sends or the hub
 * answers: the method, path and query, the signed headers and the body
 * reach the hub as sent, with the hub's own Host, and the hub's status,
 * headers and bytes (compressed ones too) come back as answered; it never
 * forwards to a host a request names; it says when the hub cannot be
 * reached, shaped as Feishu's errors; and it listens on loopback alone.
 */
await test('the Feishu forwarder passes requests to the hub and answers back unchanged, on loopback only', async () => {
  const received: {
    method: string;
    url: string;
    headers: IncomingHttpHeaders;
    body: Buffer;
  }[] = [];
  const answered = gzipSync(Buffer.from('{"code":0,"data":{"name":"Ada"}}'));
  const hub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      res.writeHead(401, {
        'content-type': 'application/json; charset=utf-8',
        'content-encoding': 'gzip',
        'x-tt-logid': 'log-1',
      });
      res.end(answered);
    });
  });
  hub.listen(0, '127.0.0.1');
  await once(hub, 'listening');
  const origin = `http://127.0.0.1:${String(portOf(hub))}`;
  const forwarder = await startForwarder({
    KINMESH_ORIGIN: origin,
    KINMESH_FEISHU_FORWARDER_PORT: '0',
  });
  const port = portOf(forwarder);
  const signed = {
    'x-lark-proxy-version': 'v1',
    'x-lark-proxy-target': 'https://open.feishu.cn',
    'x-lark-proxy-identity': 'user',
    'x-lark-proxy-auth-header': 'Authorization',
    'x-lark-proxy-timestamp': '1765700000',
    'x-lark-body-sha256': 'a'.repeat(64),
    'x-lark-proxy-signature': 'b'.repeat(64),
    'content-type': 'application/json',
  };
  try {
    // Loopback alone: nothing beyond this machine reaches it.
    const address = forwarder.address();
    assert.ok(address !== null && typeof address === 'object');
    assert.equal(address.address, '127.0.0.1');
    const body = Buffer.from('{"receive_id":"ou_1","content":"hi"}');
    const path = '/open-apis/im/v1/messages?receive_id_type=open_id&x=%2F';
    const answer = await send(port, {
      method: 'POST',
      path,
      headers: { ...signed, host: 'elsewhere.test', connection: 'close' },
      body,
    });
    const [got] = received;
    assert.ok(got);
    assert.equal(got.method, 'POST');
    assert.equal(got.url, path);
    assert.deepEqual(got.body, body);
    for (const [name, value] of Object.entries(signed))
      assert.equal(got.headers[name], value, name);
    assert.equal(got.headers['content-length'], String(body.length));
    // The hub is asked by its own name, never the one the request gave.
    assert.equal(got.headers.host, new URL(origin).host);
    // No credential is added on the way.
    assert.equal(got.headers.authorization, undefined);
    // The answer comes back as the hub gave it, still compressed.
    assert.equal(answer.status, 401);
    assert.equal(answer.headers['content-encoding'], 'gzip');
    assert.equal(answer.headers['x-tt-logid'], 'log-1');
    assert.equal(
      answer.headers['content-type'],
      'application/json; charset=utf-8',
    );
    assert.deepEqual(answer.body, answered);
    // A GET without a body passes too.
    const asked = await send(port, {
      method: 'GET',
      path: '/open-apis/authen/v1/user_info',
      headers: signed,
    });
    assert.equal(asked.status, 401);
    const [, second] = received;
    assert.ok(second);
    assert.equal(second.method, 'GET');
    assert.equal(second.url, '/open-apis/authen/v1/user_info');
    assert.equal(second.body.length, 0);
    // A request naming another host is refused, and the hub never sees it.
    const elsewhere = await send(port, {
      method: 'GET',
      path: 'http://169.254.169.254/latest/meta-data',
      headers: signed,
    });
    assert.equal(elsewhere.status, 400);
    assert.equal(received.length, 2);
    // A hub that cannot be reached is a Feishu-shaped error, to try again.
    hub.close();
    hub.closeAllConnections();
    await once(hub, 'close');
    const unreachable = await send(port, {
      method: 'GET',
      path: '/open-apis/authen/v1/user_info',
      headers: signed,
    });
    assert.equal(unreachable.status, 502);
    const refusal: unknown = JSON.parse(unreachable.body.toString('utf8'));
    assert.ok(
      refusal !== null &&
        typeof refusal === 'object' &&
        'code' in refusal &&
        'msg' in refusal,
    );
  } finally {
    forwarder.close();
    hub.close();
  }
});

/**
 * Proves the forwarder sends requests only to where the hub can be trusted
 * to be: its HTTPS origin, or a loopback HTTP origin on one machine.
 */
await test('the Feishu forwarder takes only the hub’s HTTPS origin, or a loopback one', () => {
  for (const origin of [
    '',
    'http://kinmesh.example.com',
    'https://kinmesh.example.com/path',
    'http://10.0.0.5:3000',
  ])
    assert.throws(() => forwarderServer({ origin }), origin);
  forwarderServer({ origin: 'https://kinmesh.example.com' }).close();
  forwarderServer({ origin: 'http://127.0.0.1:3000' }).close();
});
