/**
 * Proves the hub keeps agents' Feishu signing keys and people's Feishu
 * tokens only in private files: written 0600 in a 0700 directory, read back
 * only from a regular file of this OS user nobody else can read and never
 * through a link, named by an ID that cannot be a path, and gone once
 * removed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  feishuKeyFile,
  feishuTokenFile,
  managedDirectory,
  newFeishuKey,
  PRIVATE_FILE_LIMIT,
  readFeishuKey,
  readFeishuToken,
  removeFeishuKey,
  removeFeishuToken,
  writeFeishuKey,
  writeFeishuToken,
  type FeishuToken,
} from '../src/runtime/managed.js';

/** A state directory of its own, and the hub's private directory in it. */
function directory() {
  const state = mkdtempSync(join(realpathSync(tmpdir()), 'kinmesh-feishu-'));
  return {
    managed: managedDirectory(state),
    cleanup: () => {
      rmSync(state, { recursive: true, force: true });
    },
  };
}
const token: FeishuToken = {
  accessToken: 'u-access',
  accessExpiresAt: 1_000_000,
  refreshToken: 'ur-refresh',
  refreshExpiresAt: 2_000_000,
  scope: 'offline_access',
};
const mode = (path: string) => statSync(path).mode & 0o777;

await test('an agent’s Feishu key is kept 0600, read back, and removed', () => {
  const d = directory();
  try {
    const agentId = randomUUID();
    // Nothing kept yet reads as none.
    assert.equal(readFeishuKey(d.managed, agentId), null);
    const key = newFeishuKey();
    assert.match(key, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(newFeishuKey(), key);
    writeFeishuKey(d.managed, agentId, key);
    const path = feishuKeyFile(d.managed, agentId);
    assert.equal(mode(path), 0o600);
    assert.equal(mode(dirname(path)), 0o700);
    assert.equal(readFeishuKey(d.managed, agentId), key);
    // A new key replaces the old one whole.
    const next = newFeishuKey();
    writeFeishuKey(d.managed, agentId, next);
    assert.equal(readFeishuKey(d.managed, agentId), next);
    removeFeishuKey(d.managed, agentId);
    assert.equal(existsSync(path), false);
    assert.equal(readFeishuKey(d.managed, agentId), null);
    // Removing what is gone is no error.
    removeFeishuKey(d.managed, agentId);
    // Only a key of the right shape is written.
    assert.throws(() => {
      writeFeishuKey(d.managed, agentId, 'short');
    });
    assert.equal(existsSync(path), false);
  } finally {
    d.cleanup();
  }
});

await test('a person’s Feishu tokens are kept 0600, read back, and removed', () => {
  const d = directory();
  try {
    const humanId = randomUUID();
    assert.equal(readFeishuToken(d.managed, humanId), null);
    writeFeishuToken(d.managed, humanId, token);
    const path = feishuTokenFile(d.managed, humanId);
    assert.equal(mode(path), 0o600);
    assert.equal(mode(dirname(path)), 0o700);
    assert.deepEqual(readFeishuToken(d.managed, humanId), token);
    // Without a refresh token, as when the app's console did not enable it.
    const bare = { ...token, refreshToken: null, refreshExpiresAt: null };
    writeFeishuToken(d.managed, humanId, bare);
    assert.deepEqual(readFeishuToken(d.managed, humanId), bare);
    // Hundreds of granted scopes embedded in both tokens (~8 KiB for 200).
    const wide: FeishuToken = {
      ...token,
      accessToken: 'u-' + 'a'.repeat(12_000),
      refreshToken: 'ur-' + 'r'.repeat(12_000),
      scope: Array.from(
        { length: 400 },
        (_, i) => `contact:user.field_${String(1000 + i)}:readonly`,
      ).join(' '),
    };
    writeFeishuToken(d.managed, humanId, wide);
    assert.deepEqual(readFeishuToken(d.managed, humanId), wide);
    removeFeishuToken(d.managed, humanId);
    assert.equal(existsSync(path), false);
    assert.equal(readFeishuToken(d.managed, humanId), null);
    assert.throws(() => {
      writeFeishuToken(d.managed, humanId, { ...token, accessToken: '' });
    });
    assert.equal(existsSync(path), false);
  } finally {
    d.cleanup();
  }
});

await test('an ID that could be a path names no file', () => {
  const d = directory();
  try {
    for (const id of ['../escape', 'a/b', '', '..']) {
      assert.throws(() => feishuKeyFile(d.managed, id));
      assert.throws(() => feishuTokenFile(d.managed, id));
      assert.throws(() => {
        writeFeishuKey(d.managed, id, newFeishuKey());
      });
      assert.throws(() => {
        writeFeishuToken(d.managed, id, token);
      });
    }
  } finally {
    d.cleanup();
  }
});

await test('an unsafe key or token file is refused, not read', () => {
  const d = directory();
  try {
    const agentId = randomUUID();
    const humanId = randomUUID();
    writeFeishuKey(d.managed, agentId, newFeishuKey());
    writeFeishuToken(d.managed, humanId, token);
    const keyPath = feishuKeyFile(d.managed, agentId);
    const tokenPath = feishuTokenFile(d.managed, humanId);

    // Readable by others.
    chmodSync(keyPath, 0o644);
    assert.throws(() => readFeishuKey(d.managed, agentId), /Unsafe/);
    chmodSync(tokenPath, 0o640);
    assert.throws(() => readFeishuToken(d.managed, humanId), /Unsafe/);

    // A link, even to a private file of the right shape.
    const other = randomUUID();
    writeFeishuKey(d.managed, other, newFeishuKey());
    rmSync(keyPath);
    symlinkSync(feishuKeyFile(d.managed, other), keyPath);
    assert.throws(() => readFeishuKey(d.managed, agentId));

    // Not a regular file, though private: a directory, and a FIFO, which
    // is refused rather than waited on.
    rmSync(tokenPath);
    mkdirSync(tokenPath, { mode: 0o700 });
    assert.throws(() => readFeishuToken(d.managed, humanId), /Unsafe/);
    rmSync(tokenPath, { recursive: true });
    execFileSync('mkfifo', ['-m', '600', tokenPath]);
    assert.throws(() => readFeishuToken(d.managed, humanId), /Unsafe/);
    rmSync(tokenPath);

    // Private and of the right shape, but larger than any tokens are.
    writeFileSync(
      tokenPath,
      JSON.stringify(token) + ' '.repeat(PRIVATE_FILE_LIMIT),
      { mode: 0o600 },
    );
    assert.throws(() => readFeishuToken(d.managed, humanId), /Unsafe/);
    rmSync(tokenPath);

    // Private, but not what a key or tokens look like.
    writeFileSync(tokenPath, JSON.stringify({ ...token, extra: true }), {
      mode: 0o600,
    });
    assert.throws(() => readFeishuToken(d.managed, humanId));
    rmSync(keyPath);
    writeFileSync(keyPath, JSON.stringify({ key: 'short' }), { mode: 0o600 });
    assert.throws(() => readFeishuKey(d.managed, agentId));
  } finally {
    d.cleanup();
  }
});

await test('a key directory others can enter is refused', () => {
  const d = directory();
  try {
    const agentId = randomUUID();
    writeFeishuKey(d.managed, agentId, newFeishuKey());
    chmodSync(dirname(feishuKeyFile(d.managed, agentId)), 0o755);
    assert.throws(() => {
      writeFeishuKey(d.managed, agentId, newFeishuKey());
    }, /Private directory required/);
  } finally {
    d.cleanup();
  }
});
