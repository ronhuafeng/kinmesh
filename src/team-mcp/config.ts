import { isIP } from 'node:net';
import { z } from 'zod';
import { DatabaseUrl } from '../persistence/database.js';
import { storeConfig } from '../persistence/attachment-store.js';
const Environment = z.object({
  KINMESH_DATABASE_URL: DatabaseUrl,
  KINMESH_TEAM_MCP_PORT: z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .default(3001),
  KINMESH_TEAM_MCP_ORIGIN: z.url().optional(),
  /**
   * The address it listens on: loopback, unless a container's network
   * policy admits only the proxy in front of it.
   */
  KINMESH_TEAM_MCP_HOST: z
    .string()
    .trim()
    .refine((value) => isIP(value) !== 0)
    .default('127.0.0.1'),
  /** The hub's origin, as the hub itself reads it. */
  KINMESH_ORIGIN: z.url().default('http://127.0.0.1:3000'),
  KINMESH_TEAM_MCP_CONCURRENCY: z.coerce
    .number()
    .int()
    .min(1)
    .max(64)
    .default(16),
});
export function teamConfig(env: NodeJS.ProcessEnv) {
  const data = Environment.parse(env);
  const local = `http://127.0.0.1:${String(data.KINMESH_TEAM_MCP_PORT)}`;
  const origin = new URL(data.KINMESH_TEAM_MCP_ORIGIN ?? local);
  if (
    origin.origin !== origin.href.replace(/\/$/, '') ||
    (origin.protocol !== 'https:' && origin.origin !== local)
  )
    throw new Error('Invalid Team MCP origin');
  return {
    database: data.KINMESH_DATABASE_URL,
    files: storeConfig(env),
    port: data.KINMESH_TEAM_MCP_PORT,
    host: data.KINMESH_TEAM_MCP_HOST,
    origin: origin.origin,
    hosts: [new URL(local).host, origin.host],
    concurrency: data.KINMESH_TEAM_MCP_CONCURRENCY,
    /** Where Team MCP asks the hub for what only the hub may do. */
    hub: new URL(data.KINMESH_ORIGIN).origin,
  };
}
export type TeamConfig = ReturnType<typeof teamConfig>;
