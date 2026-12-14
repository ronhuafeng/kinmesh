import { z } from 'zod';

/**
 * Whether agents may use Feishu as the person, as their settings show it:
 * not authorized, or authorized since a time. Never a token or a scope.
 */
export const FeishuAuthorization = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('none') }),
  z.strictObject({ state: z.literal('connected'), since: z.iso.datetime() }),
]);
export type FeishuAuthorization = z.infer<typeof FeishuAuthorization>;
