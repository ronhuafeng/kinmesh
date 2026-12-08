// Keeps the hub connected to T3: issues the hub a Supervised T3 session,
// writes it to the Secret the hub reads, revokes the hub's older sessions,
// and does it again well before the session expires. Runs beside T3, sharing
// its state, with the pod's service account (t3-hub-session.yaml).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';

const LABEL = 'kinmesh-hub';
const SCOPES = (
  process.env.SCOPES ?? 'orchestration:read orchestration:operate'
).split(/\s+/);
const TTL_DAYS = 30;
const RENEW_DAYS = 20;
const SA = '/var/run/t3-session-issuer';
const SECRET = '/api/v1/namespaces/kinmesh/secrets/t3-hub-session';

const t3 = (...args: string[]): string =>
  execFileSync('t3', args, { encoding: 'utf8' });
const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' && key in value
    ? Reflect.get(value, key)
    : undefined;
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function patchSecret(sessionJson: string): Promise<void> {
  const body = JSON.stringify({
    data: { 'session.json': Buffer.from(sessionJson).toString('base64') },
  });
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: 'kubernetes.default.svc',
        path: SECRET,
        method: 'PATCH',
        ca: readFileSync(`${SA}/ca.crt`),
        headers: {
          authorization: `Bearer ${readFileSync(`${SA}/token`, 'utf8').trim()}`,
          'content-type': 'application/merge-patch+json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => {
          if (res.statusCode === 200) resolve();
          else reject(new Error(`secret ${String(res.statusCode)}`));
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

async function renew() {
  const out = t3(
    'auth',
    'session',
    'issue',
    ...SCOPES.flatMap((s) => ['--scope', s]),
    '--ttl',
    `${String(TTL_DAYS)}d`,
    '--label',
    LABEL,
    // T3's MCP endpoint takes only sessions whose subject is an MCP client.
    '--subject',
    'mcp-client',
    '--json',
  );
  const issued: unknown = JSON.parse(out);
  const id = field(issued, 'sessionId');
  if (typeof id !== 'string') throw new Error('T3 issued no session');
  await patchSecret(out);
  // The kubelet refreshes the hub's copy and the hub rereads it each minute;
  // only then do the older sessions go, so no run meets a revoked token.
  await sleep(5 * 60_000);
  const listed: unknown = JSON.parse(t3('auth', 'session', 'list', '--json'));
  const sessions: unknown[] = Array.isArray(listed)
    ? listed
    : listed !== null && typeof listed === 'object'
      ? (Object.values(listed).find(Array.isArray) ?? [])
      : [];
  for (const session of sessions) {
    const other = field(session, 'sessionId');
    if (
      field(field(session, 'client'), 'label') === LABEL &&
      typeof other === 'string' &&
      other !== id
    )
      t3('auth', 'session', 'revoke', other);
  }
  console.log(`issued ${id}, expires ${String(field(issued, 'expiresAt'))}`);
}

for (;;) {
  try {
    await renew();
    await sleep(RENEW_DAYS * 86_400_000);
  } catch (error) {
    console.error(
      'renew failed:',
      error instanceof Error ? error.message : 'error',
    );
    await sleep(60_000);
  }
}
