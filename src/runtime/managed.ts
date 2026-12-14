import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import { AgentId, HumanId } from '../domain/contracts.js';
import { FEISHU_SCOPE_LIMIT } from '../persistence/feishu-authorizations.js';

/**
 * Secrets the hub manages for its own worker live in one private directory
 * in its state directory: never in the database, logs or responses.
 */
export function managedDirectory(state: string) {
  // Anchor at the real path, so a symlinked ancestor (macOS /var) is not
  // mistaken for a symlinked private directory.
  const parent = resolve(state);
  return join(existsSync(parent) ? realpathSync(parent) : parent, 'managed');
}
/** A person's T3 sign-in, approved from the workspace. */
export const t3AuthFile = (directory: string) =>
  join(directory, 't3-oauth.json');
/** The T3 session the deployment issued for the hub, kept apart from it. */
export const t3DeploymentFile = (directory: string) =>
  join(directory, 't3-deployment.json');
export const agentTokenFile = (directory: string, agentId: string) =>
  join(directory, 'agents', AgentId.parse(agentId) + '.json');

/** Create (0700) or verify a directory only this OS user can enter. */
export function privateDirectory(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    (process.getuid !== undefined && stat.uid !== process.getuid()) ||
    (stat.mode & 0o077) !== 0 ||
    realpathSync(path) !== resolve(path)
  )
    throw new Error('Private directory required');
}
/** Atomically replace a 0600 file; the old content is never half-written. */
function writePrivate(path: string, content: string) {
  privateDirectory(dirname(dirname(path)));
  privateDirectory(dirname(path));
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
/**
 * The team's GitHub App: its ID, its name on GitHub and its private key,
 * from the moment a person created it. The key never leaves the hub.
 */
export const GitHubApp = z.strictObject({
  appId: z.number().int().positive(),
  slug: z.string().regex(/^[a-z0-9-]{1,100}$/),
  pem: z.string().startsWith('-----BEGIN'),
});
export type GitHubApp = z.infer<typeof GitHubApp>;
export const githubAppFile = (directory: string) =>
  join(directory, 'github-app.json');
export function writeGitHubApp(directory: string, app: GitHubApp) {
  privateDirectory(directory);
  const path = githubAppFile(directory);
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, JSON.stringify(GitHubApp.parse(app)), {
      mode: 0o600,
      flag: 'wx',
    });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
/** The team's GitHub App, or null before one was created. */
export function readGitHubApp(directory: string): GitHubApp | null {
  let text: string;
  try {
    text = readFileSync(githubAppFile(directory), 'utf8');
  } catch {
    return null;
  }
  return GitHubApp.parse(JSON.parse(text));
}
export function writeAgentToken(
  directory: string,
  agentId: string,
  token: string,
) {
  writePrivate(agentTokenFile(directory, agentId), JSON.stringify({ token }));
}
export function removeAgentToken(directory: string, agentId: string) {
  rmSync(agentTokenFile(directory, agentId), { force: true });
}
/** The hub's Web Push (VAPID) keys: made once, then kept. */
export const pushKeysFile = (directory: string) =>
  join(directory, 'push-keys.json');
const PushKeys = z.strictObject({
  publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
  privateKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
export function pushKeys(
  directory: string,
  make: () => z.infer<typeof PushKeys>,
) {
  privateDirectory(directory);
  const path = pushKeysFile(directory);
  if (!existsSync(path)) {
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify(PushKeys.parse(make())), {
        mode: 0o600,
        flag: 'wx',
      });
      // Only if none is there yet: keys once made are never replaced.
      linkSync(temporary, path);
    } catch (error) {
      if (!(
        error instanceof Error &&
        'code' in error &&
        error.code === 'EEXIST'
      ))
        throw error;
    } finally {
      rmSync(temporary, { force: true });
    }
  }
  return PushKeys.parse(JSON.parse(readFileSync(path, 'utf8')));
}
/** The largest credential file `readPrivate` accepts (two tokens and their scopes). */
export const PRIVATE_FILE_LIMIT = 256 * 1024;
/**
 * A private file's JSON, or null when there is none: never through a link,
 * and only a small regular file of this OS user that nobody else can read.
 */
function readPrivate(path: string): unknown {
  let fd: number;
  try {
    // Non-blocking, so a FIFO put there is refused rather than waited on.
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return null;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size > PRIVATE_FILE_LIMIT ||
      (stat.mode & 0o077) !== 0 ||
      (process.getuid !== undefined && stat.uid !== process.getuid())
    )
      throw new Error('Unsafe credential file');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}
/**
 * The key an agent's lark-cli signs its Feishu requests with, so the hub
 * knows which agent sent one. Written into the agent's Codex home too.
 */
export const feishuKeyFile = (directory: string, agentId: string) =>
  join(directory, 'feishu-keys', AgentId.parse(agentId) + '.json');
const FeishuKey = z.strictObject({
  key: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});
/** A new signing key: 32 random bytes, as 43 base64url characters. */
export const newFeishuKey = () => randomBytes(32).toString('base64url');
export function writeFeishuKey(
  directory: string,
  agentId: string,
  key: string,
) {
  writePrivate(
    feishuKeyFile(directory, agentId),
    JSON.stringify(FeishuKey.parse({ key })),
  );
}
/** The agent's signing key, or null when it has none. */
export function readFeishuKey(
  directory: string,
  agentId: string,
): string | null {
  const content = readPrivate(feishuKeyFile(directory, agentId));
  return content === null ? null : FeishuKey.parse(content).key;
}
export function removeFeishuKey(directory: string, agentId: string) {
  rmSync(feishuKeyFile(directory, agentId), { force: true });
}
/**
 * Feishu embeds every granted scope in a user's access and refresh tokens
 * (~8 KiB for 200 scopes), so each token grows with the console's scopes.
 */
export const FEISHU_TOKEN_LIMIT = 65_536;
/**
 * A person's Feishu user tokens, from when they let agents use Feishu as
 * them: the access token, and the refresh token that renews it, if Feishu
 * gave one. Times are epoch milliseconds.
 */
export const FeishuToken = z.strictObject({
  accessToken: z.string().min(1).max(FEISHU_TOKEN_LIMIT),
  accessExpiresAt: z.number().int(),
  refreshToken: z.string().min(1).max(FEISHU_TOKEN_LIMIT).nullable(),
  refreshExpiresAt: z.number().int().nullable(),
  scope: z.string().max(FEISHU_SCOPE_LIMIT),
});
export type FeishuToken = z.infer<typeof FeishuToken>;
export const feishuTokenFile = (directory: string, humanId: string) =>
  join(directory, 'feishu-tokens', HumanId.parse(humanId) + '.json');
export function writeFeishuToken(
  directory: string,
  humanId: string,
  token: FeishuToken,
) {
  writePrivate(
    feishuTokenFile(directory, humanId),
    JSON.stringify(FeishuToken.parse(token)),
  );
}
/** The person's tokens, or null when they have none. */
export function readFeishuToken(
  directory: string,
  humanId: string,
): FeishuToken | null {
  const content = readPrivate(feishuTokenFile(directory, humanId));
  return content === null ? null : FeishuToken.parse(content);
}
export function removeFeishuToken(directory: string, humanId: string) {
  rmSync(feishuTokenFile(directory, humanId), { force: true });
}
