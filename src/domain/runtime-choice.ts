import { z } from 'zod';

/**
 * What an agent runs on beyond its provider and model, as T3 names it: the
 * model's options (such as `reasoningEffort` or `thinking`) and how a run
 * works (`plan` first, or straight on). Kinmesh knows no option by name.
 */
export const OptionValue = z.union([
  z.string().trim().min(1).max(256),
  z.boolean(),
]);
export type OptionValue = z.infer<typeof OptionValue>;
export const OptionSelection = z.strictObject({
  id: z.string().trim().min(1).max(256),
  value: OptionValue,
});
export type OptionSelection = z.infer<typeof OptionSelection>;
export const OptionSelections = z
  .array(OptionSelection)
  .max(32)
  .refine((v) => new Set(v.map((o) => o.id)).size === v.length);
export const InteractionMode = z.enum(['default', 'plan']);
export type InteractionMode = z.infer<typeof InteractionMode>;

/** One option a model takes, its values and T3's default when it has one. */
export const OfferedOption = z.object({
  id: z.string(),
  values: z.array(OptionValue),
  default: OptionValue.optional(),
});
export type OfferedOption = z.infer<typeof OfferedOption>;
export const OfferedModel = z.object({
  id: z.string(),
  label: z.string().optional(),
  options: z.array(OfferedOption),
});
export type OfferedModel = z.infer<typeof OfferedModel>;
/**
 * A provider of the connected T3 as an agent's runtime: its models (a short
 * list, `omitted` more found by searching), the mode its runs launch in (null:
 * it can't run one, so it can't be chosen), and T3's constraints on it, in
 * T3's words.
 */
export const OfferedProvider = z.object({
  id: z.string(),
  driverKind: z.string(),
  models: z.array(OfferedModel),
  omitted: z.number().int().nonnegative(),
  launchMode: z
    .enum(['approval-required', 'auto-accept-edits', 'auto', 'full-access'])
    .nullable(),
  unavailable: z.array(z.string()),
});
export type OfferedProvider = z.infer<typeof OfferedProvider>;
export const Offered = z.object({ providers: z.array(OfferedProvider) });
export type Offered = z.infer<typeof Offered>;
