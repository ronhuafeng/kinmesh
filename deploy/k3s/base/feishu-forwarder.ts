// Passes lark-cli's Feishu requests from beside T3 to the hub. lark-cli
// sends them, signed with the agent's key and holding no credential, only to
// a loopback HTTP address; the hub, at its public origin, checks the
// signature and adds the asking person's token (docs/security.md). This
// changes nothing in a request or its answer, and holds nothing. Runs beside
// T3 with Node alone (t3.yaml): no dependencies, erasable types only.
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type OutgoingHttpHeaders,
  type Server,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import { realpathSync } from 'node:fs';

/** Headers about one connection, never passed on. */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
/** A request or an answer silent for longer is abandoned. */
const TIMEOUT_MS = 120_000;

/** `headers` without hop-by-hop ones, nor those `Connection` names. */
function passed(headers: IncomingHttpHeaders, drop: string[] = []) {
  const named = (headers.connection ?? '')
    .split(',')
    .map((name) => name.trim().toLowerCase());
  const kept: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers))
    if (
      value !== undefined &&
      !HOP_BY_HOP.has(name) &&
      !named.includes(name) &&
      !drop.includes(name)
    )
      kept[name] = value;
  return kept;
}

/**
 * The forwarder: each request, its method, path and query, headers and
 * body, to `origin` (the hub: HTTPS, or a loopback HTTP origin), with the
 * origin's Host; its answer back as it came.
 */
export function forwarderServer(options: { origin: string }): Server {
  const origin = URL.canParse(options.origin) ? new URL(options.origin) : null;
  if (
    origin?.origin !== options.origin ||
    (origin.protocol !== 'https:' &&
      !(
        origin.protocol === 'http:' &&
        ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)
      ))
  )
    throw new Error('The hub is an HTTPS origin, or a loopback HTTP one.');
  const send = origin.protocol === 'https:' ? httpsRequest : httpRequest;
  return createServer((req, res) => {
    // Only a path: never another host named in the request line.
    const path = req.url ?? '';
    if (!path.startsWith('/')) {
      req.resume();
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'invalid' }));
      return;
    }
    const upstream = send({
      protocol: origin.protocol,
      hostname: origin.hostname.replace(/^\[|\]$/g, ''),
      port: origin.port,
      method: req.method,
      path,
      headers: { ...passed(req.headers, ['host']), host: origin.host },
      timeout: TIMEOUT_MS,
    });
    // The client went away before its answer was whole: so does the request.
    let gone = false;
    // The hub may answer before taking the whole body (a refusal it can
    // tell from the head) and close: the answer is passed on whole, and the
    // body's write failing then is no failure of the forward.
    let answered = false;
    res.on('close', () => {
      if (res.writableFinished) return;
      gone = true;
      upstream.destroy();
    });
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    // Only why, never what was sent or answered.
    upstream.on('error', (error) => {
      if (gone || answered) return;
      console.error(
        'forward failed:',
        'code' in error ? String(error.code) : 'timeout',
      );
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // Shaped as Feishu's errors, so the agent is told to try again.
      res.writeHead(502, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ code: 99991400, msg: '连不上 Kinmesh，请稍后再试。' }),
      );
    });
    upstream.on('response', (answer) => {
      answered = true;
      res.writeHead(answer.statusCode ?? 502, passed(answer.headers));
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    });
    req.on('error', () => upstream.destroy());
    req.pipe(upstream);
  });
}

/**
 * Starts the forwarder from its environment: on loopback alone, at
 * `KINMESH_FEISHU_FORWARDER_PORT` (3775 unless set), to `KINMESH_ORIGIN`.
 */
export async function startForwarder(env: NodeJS.ProcessEnv): Promise<Server> {
  const port = Number(env.KINMESH_FEISHU_FORWARDER_PORT ?? 3775);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('KINMESH_FEISHU_FORWARDER_PORT is a port.');
  const server = forwarderServer({ origin: env.KINMESH_ORIGIN ?? '' });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return server;
}

const entry = process.argv[1];
if (entry !== undefined && realpathSync(entry) === import.meta.filename) {
  const server = await startForwarder(process.env);
  console.log('feishu forwarder ready');
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
