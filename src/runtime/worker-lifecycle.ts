import { z } from 'zod';
import { WorkerConfig } from './worker-config.js';
import { describeUnexpected } from '../diagnostics.js';

/**
 * Which database a process uses: its name and the object ID PostgreSQL gave
 * it, which a dropped and recreated database does not keep.
 */
export const DatabaseIdentity = z.strictObject({
  database: z.string().min(1),
  oid: z.string().regex(/^\d+$/),
});
export type DatabaseIdentity = z.infer<typeof DatabaseIdentity>;
export const sameDatabase = (a: DatabaseIdentity, b: DatabaseIdentity) =>
  a.database === b.database && a.oid === b.oid;
export const Initialize = z.strictObject({
  type: z.literal('inbox.initialize'),
  config: WorkerConfig,
  identity: DatabaseIdentity,
});
export const Run = z.strictObject({ type: z.literal('inbox.run') });
export type WorkerCommand = z.infer<typeof Initialize> | z.infer<typeof Run>;
export const WorkerEvent = z.strictObject({
  type: z.enum(['inbox.prepared', 'inbox.running']),
  identity: DatabaseIdentity,
});
export type WorkerEvent = z.infer<typeof WorkerEvent>;
/** Where in its attempt a delivery was when it stopped. */
export const DeliveryStage = z.enum([
  'authority',
  'connect',
  'execution',
  'publication',
]);
export type DeliveryStage = z.infer<typeof DeliveryStage>;
/**
 * A delivery attempt ended by an error none of the worker's rules expected:
 * which delivery, where, and the error's class and frames. Never its message,
 * the delivery's content or a credential.
 */
export const WorkerFailure = z.strictObject({
  type: z.literal('inbox.failed'),
  deliveryId: z.string().min(1).max(100),
  agentId: z.string().min(1).max(100),
  stage: DeliveryStage,
  error: z.string().max(100),
  code: z.string().max(100).optional(),
  cause: z
    .strictObject({
      error: z.string().max(100),
      code: z.string().max(100).optional(),
    })
    .optional(),
  at: z.array(z.string().max(300)).max(10),
});
export type WorkerFailure = z.infer<typeof WorkerFailure>;
export function workerFailure(failure: {
  deliveryId: string;
  agentId: string;
  stage: DeliveryStage;
  error: unknown;
}): WorkerFailure {
  return WorkerFailure.parse({
    type: 'inbox.failed',
    deliveryId: failure.deliveryId,
    agentId: failure.agentId,
    stage: failure.stage,
    ...describeUnexpected(failure.error),
  });
}
/** The one log line a worker failure makes, wherever the worker runs. */
export function logWorkerFailure(failure: WorkerFailure) {
  console.error(
    JSON.stringify({
      level: 'error',
      event: 'inbox_delivery_failed',
      ...failure,
      type: undefined,
    }),
  );
}

// A supervisor's IPC disconnect must also bound orphan cleanup after parent SIGKILL.
export const WORKER_SHUTDOWN_MS = 10_000;
