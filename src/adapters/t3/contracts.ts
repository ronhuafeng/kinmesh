import { z } from 'zod';
import { Ajv, type ValidateFunction } from 'ajv';
import { ExecutionFailure } from '../../domain/execution.js';

export const Status = z.enum([
  'idle',
  'preparing',
  'queued',
  'starting',
  'running',
  'waiting',
  'completed',
  'interrupted',
  'failed',
  'cancelled',
  'rolled_back',
]);
/** A run in one of these does nothing more. */
export const TERMINAL: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'cancelled',
  'interrupted',
  'rolled_back',
]);
/** Oldest T3 whose MCP contract and native idempotency the adapter was verified against. */
export const MIN_T3_VERSION = [0, 1, 5] as const;
/**
 * Plain `major.minor.patch`, at least the verified floor. Newer releases are
 * still held to the advertised schemas each tool call is validated against.
 */
export const ServerVersion = z
  .string()
  .regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/)
  .refine((value) => {
    const parts = value.split('.').map(Number);
    for (const [i, floor] of MIN_T3_VERSION.entries()) {
      const part = parts[i] ?? 0;
      if (part !== floor) return part > floor;
    }
    return true;
  });
export const Descriptor = z.object({
  environmentId: z.string().min(1),
  serverVersion: ServerVersion,
});
/** T3's runtime modes, narrowest first. */
export const RUNTIME_MODES = [
  'approval-required',
  'auto-accept-edits',
  'auto',
  'full-access',
] as const;
export type RuntimeMode = (typeof RUNTIME_MODES)[number];
export const Capabilities = z.object({
  /** The grant's ceiling: the broadest mode it may launch a thread in. */
  runtimeMode: z.enum(RUNTIME_MODES),
  providers: z.array(
    z.object({
      providerInstanceId: z.string(),
      driverKind: z.string(),
      models: z.array(
        z.object({
          id: z.string(),
          label: z.string().nullish(),
          options: z
            .array(
              z.object({
                id: z.string(),
                values: z.array(z.union([z.string(), z.boolean()])),
                default: z.union([z.string(), z.boolean()]).nullish(),
              }),
            )
            .nullish(),
        }),
      ),
      /** Models left out of `models`, found by `search`. */
      omittedModels: z.number().int().nonnegative().nullish(),
      /** Absent or null when T3 names no modes for the provider. */
      runtimeModes: z.array(z.string()).nullish(),
      canRunChildTask: z.boolean(),
      constraints: z.array(z.string()),
    }),
  ),
});
/**
 * Whether T3 can run a Kinmesh launch on this provider now: switched on, able
 * to run child tasks, and offering the requested runtime mode.
 */
export function runnable(
  provider: z.infer<typeof Capabilities>['providers'][number],
  mode: string,
) {
  return (
    provider.canRunChildTask &&
    provider.constraints.length === 0 &&
    (provider.runtimeModes == null || provider.runtimeModes.includes(mode))
  );
}
/**
 * The mode a Kinmesh launch on this provider runs in: the grant's ceiling,
 * which the person chose on T3's approval page, or the broadest mode below it
 * that the provider runs. Never above the ceiling; null when the provider
 * runs none of them.
 */
export function launchMode(
  provider: z.infer<typeof Capabilities>['providers'][number],
  ceiling: RuntimeMode,
): RuntimeMode | null {
  return (
    RUNTIME_MODES.slice(0, RUNTIME_MODES.indexOf(ceiling) + 1)
      .reverse()
      .find((mode) => runnable(provider, mode)) ?? null
  );
}
export const Launched = z.object({
  threadId: z.string().min(1),
  projectId: z.string().min(1),
  runId: z.string().nullable(),
  status: Status.nullable(),
  modelSelection: z.object({ instanceId: z.string(), model: z.string() }),
});
/** How T3 took a message: a new turn, behind the running one, or into it. */
export const Delivered = z.enum(['started', 'queued', 'steered', 'restarted']);
export const Sent = z.object({
  threadId: z.string().min(1),
  runId: z.string().min(1),
  status: Status,
  delivery: Delivered,
});
export const Read = z.object({
  thread: z.object({
    threadId: z.string(),
    projectId: z.string(),
    /** Optional native web link; may be custom, null or absent for other clients. */
    link: z.string().nullish(),
    status: Status,
    latestRunId: z.string().nullable(),
    activeRunId: z.string().nullable(),
    pendingRequestCount: z.number().int().nonnegative(),
    itemCount: z.number().int().nonnegative(),
    providerInstanceId: z.string(),
    model: z.string(),
  }),
  recentRuns: z.array(
    z.object({
      runId: z.string(),
      status: Status,
      providerInstanceId: z.string(),
      model: z.string(),
    }),
  ),
  items: z.array(
    z.object({
      itemId: z.string(),
      position: z.number().int().nonnegative(),
      runId: z.string().nullable(),
      type: z.string(),
      /** `waiting` while it waits on a person, such as an approval. */
      status: z.string(),
      text: z.string().nullable(),
      textTruncated: z.boolean(),
    }),
  ),
  nextPosition: z.number().int().nonnegative().nullable(),
  hasMore: z.boolean(),
});
/**
 * The exact run a reference names, as T3 reports it: a run outside the
 * returned window is 'unobserved', never the thread's latest status. The
 * model is the run's when T3 returned it, else the thread's.
 */
export function selectRun(read: z.infer<typeof Read>, runId?: string) {
  const run =
    runId === undefined
      ? undefined
      : read.recentRuns.find((r) => r.runId === runId);
  const status =
    runId === undefined ? read.thread.status : (run?.status ?? 'unobserved');
  return {
    status,
    terminal: TERMINAL.has(status),
    providerId: run?.providerInstanceId ?? read.thread.providerInstanceId,
    modelId: run?.model ?? read.thread.model,
  };
}
export const Projects = z.object({
  projects: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string().optional(),
      workspaceRoot: z.string(),
      archivedAt: z.string().nullable().optional(),
      deletedAt: z.string().nullable().optional(),
    }),
  ),
  nextCursor: z.number().int().nonnegative().nullable().optional(),
});
/** A page of a project's threads, the most recently changed first. */
export const Threads = z.object({
  threads: z.array(
    z.object({
      threadId: z.string().min(1),
      projectId: z.string(),
      title: z.string(),
      createdBy: z.enum(['user', 'agent', 'system']),
      model: z.string(),
      updatedAt: z.iso.datetime(),
    }),
  ),
  nextCursor: z.number().int().nonnegative().nullable(),
});
/** A page of a thread's messages, read in order from a position. */
export const ThreadMessages = Read.extend({
  items: z.array(
    Read.shape.items.element.extend({
      createdBy: z.enum(['user', 'agent', 'system']).nullish(),
      updatedAt: z.string().nullish(),
    }),
  ),
});
export const Waited = z.object({
  threadId: z.string(),
  runId: z.string().nullable(),
  status: Status,
  timedOut: z.boolean(),
});
export const Interrupted = z.object({
  threadId: z.string(),
  runId: z.string().nullable(),
  status: z.enum([
    'interrupt_requested',
    'no_active_run',
    'completed',
    'failed',
    'cancelled',
    'interrupted',
    'rolled_back',
  ]),
});
export const ToolList = z.object({
  tools: z.array(
    z.object({
      name: z.string(),
      inputSchema: z.record(z.string(), z.unknown()),
      outputSchema: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});
export interface Wire {
  list(): Promise<unknown>;
  call(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<unknown>;
  close(): Promise<void>;
}
const Envelope = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.unknown().optional(),
  content: z
    .array(z.object({ type: z.string(), text: z.string().optional() }))
    .optional(),
});
const NativeFailure = z.object({ code: z.string() });
/** Every tool the execution backend calls; connect validates exactly these. */
export const EXECUTION_TOOLS = [
  't3_environment_read',
  'orchestrator_capabilities',
  't3_thread_launch',
  't3_thread_read',
  't3_thread_send',
  't3_thread_wait',
  't3_thread_interrupt',
] as const;
/** Tools the backend uses only when T3 offers them; a call without one is incompatible. */
export const OPTIONAL_TOOLS = ['t3_project_list'] as const;
export class ValidatedTools {
  private readonly validators = new Map<
    string,
    { input: ValidateFunction; output: ValidateFunction }
  >();
  constructor(
    readonly wire: Wire,
    discovered: unknown,
    names: readonly string[] = EXECUTION_TOOLS,
    optional: readonly string[] = [],
  ) {
    const tools = ToolList.parse(discovered).tools;
    const ajv = new Ajv({ strict: false, allErrors: false });
    for (const name of [
      ...names,
      ...optional.filter((o) => tools.some((t) => t.name === o)),
    ]) {
      const tool = tools.find((t) => t.name === name);
      if (tool?.outputSchema === undefined)
        throw new ExecutionFailure('incompatible');
      const output = tool.outputSchema;
      if (
        ['t3_thread_launch', 't3_thread_send', 't3_thread_interrupt'].includes(
          name,
        )
      ) {
        const properties = z
          .object({ properties: z.record(z.string(), z.unknown()) })
          .parse(tool.inputSchema).properties;
        if (properties.clientRequestId === undefined)
          throw new ExecutionFailure('incompatible');
      }
      this.validators.set(name, {
        input: ajv.compile(tool.inputSchema),
        output: ajv.compile(output),
      });
    }
  }
  async call(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs = 30000,
  ): Promise<unknown> {
    const validator = this.validators.get(name);
    if (!validator) throw new ExecutionFailure('incompatible');
    if (!validator.input(args)) throw new ExecutionFailure('invalid-input');
    let raw: unknown;
    try {
      raw = await this.wire.call(name, args, signal, timeoutMs);
    } catch (error) {
      if (error instanceof ExecutionFailure) throw error;
      if (signal?.aborted) throw new ExecutionFailure('cancelled');
      const code = z.object({ code: z.number() }).safeParse(error);
      if (code.success && code.data.code === 401)
        throw new ExecutionFailure('authentication');
      if (code.success && code.data.code === 403)
        throw new ExecutionFailure('permission');
      throw new ExecutionFailure('unavailable');
    }
    const parsed = Envelope.safeParse(raw);
    if (!parsed.success) throw new ExecutionFailure('unreadable');
    const envelope = parsed.data;
    let value: unknown = envelope.structuredContent;
    if (value === undefined) {
      const text = envelope.content?.find((c) => c.type === 'text')?.text;
      try {
        value = JSON.parse(text ?? '');
      } catch {
        throw new ExecutionFailure('unreadable');
      }
    }
    if (envelope.isError) {
      const failure = NativeFailure.safeParse(value);
      if (failure.success && failure.data.code === 'capability_denied')
        throw new ExecutionFailure('permission');
      if (failure.success && failure.data.code === 'thread_not_found')
        throw new ExecutionFailure('gone');
      throw new ExecutionFailure('incompatible');
    }
    if (!validator.output(value)) throw new ExecutionFailure('unreadable');
    return value;
  }
}
/**
 * What T3 returned, held to the contract Kinmesh reads it by. Asking again
 * returns the same reply, so a mismatch is `unreadable`, never a passing outage.
 */
export function reply<T extends z.ZodType>(schema: T, raw: unknown) {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new ExecutionFailure('unreadable');
  return parsed.data;
}
