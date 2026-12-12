import type { z } from 'zod';
import { Capabilities, ValidatedTools, launchMode } from './contracts.js';
import type { Offered } from '../../domain/runtime-choice.js';
import type { Credential } from './oauth.js';
import { SdkWire } from './sdk.js';

/**
 * T3's capabilities as an agent's runtime choice: every provider with its
 * models and their options, the mode its runs launch in, and why it can't
 * run now when it can't.
 */
export function offer(capabilities: z.infer<typeof Capabilities>): Offered {
  return {
    providers: capabilities.providers
      .map((p) => ({
        id: p.providerInstanceId,
        driverKind: p.driverKind,
        models: p.models.map((m) => ({
          id: m.id,
          ...(m.label == null || m.label === m.id ? {} : { label: m.label }),
          options: (m.options ?? []).map((o) => ({
            id: o.id,
            values: o.values,
            ...(o.default == null ? {} : { default: o.default }),
          })),
        })),
        omitted: p.omittedModels ?? 0,
        launchMode: launchMode(p, capabilities.runtimeMode),
        unavailable: p.canRunChildTask
          ? p.constraints
          : [...p.constraints, 'Cannot run tasks for other agents.'],
      }))
      // A provider with nothing listed and nothing wrong offers nothing.
      .filter(
        (p) =>
          p.models.length > 0 ||
          p.omitted > 0 ||
          p.unavailable.length > 0 ||
          p.launchMode === null,
      ),
  };
}
/**
 * What T3 offers for an agent's runtime, so the owner picks instead of types:
 * every provider with its models and their options. One T3 can't run now is
 * still listed, with T3's reason, and so is one that runs no mode at or below
 * the grant's ceiling. `search` reads the models T3 leaves out of its short
 * list.
 */
export async function t3Providers(
  credential: Credential,
  signal: AbortSignal,
  search?: string,
): Promise<Offered> {
  const wire = new SdkWire(credential, { signal });
  try {
    const tools = new ValidatedTools(wire, await wire.list(), [
      'orchestrator_capabilities',
    ]);
    // The caller's signal is the one deadline.
    const capabilities = Capabilities.parse(
      await tools.call(
        'orchestrator_capabilities',
        search === undefined ? {} : { search },
        signal,
      ),
    );
    return offer(capabilities);
  } finally {
    await wire.close();
  }
}
export type T3Providers = typeof t3Providers;
/**
 * The grant's ceiling: the mode the person chose on T3's approval page, and
 * the broadest any run launches in. It is fixed for the grant.
 */
export async function t3Ceiling(credential: Credential, signal: AbortSignal) {
  const wire = new SdkWire(credential, { signal });
  try {
    const tools = new ValidatedTools(wire, await wire.list(), [
      'orchestrator_capabilities',
    ]);
    return Capabilities.parse(
      await tools.call('orchestrator_capabilities', {}, signal),
    ).runtimeMode;
  } finally {
    await wire.close();
  }
}
export type T3Ceiling = typeof t3Ceiling;
