import { z } from 'zod';
import type { Config } from './config.js';
import { personName } from '../domain/contracts.js';
import { AVATAR_LIMIT } from '../persistence/agents.js';
import { FEISHU_SCOPE_LIMIT } from '../persistence/feishu-authorizations.js';
import { FEISHU_TOKEN_LIMIT } from '../runtime/managed.js';

const SCOPE = 'contact:user.email:readonly contact:user.employee:readonly';
/** The scope that has Feishu grant a refresh token. */
export const REFRESH_SCOPE = 'offline_access';
/** The most scopes one authorization may list, as Feishu allows. */
const SCOPE_LIMIT = 200;
/** One authorization's part of what agents are let do as a person. */
export interface AgentRound {
  /** What this authorization lists: at most SCOPE_LIMIT, the refresh token among them. */
  scope: string;
  /** The user scopes left for the authorizations after it, in order. */
  rest: string[];
}
/**
 * What Kinmesh asks for when a person lets agents use Feishu as them: the
 * user scopes the app's console enabled, which an authorization grants
 * only when it lists them, and a refresh token. One authorization lists at
 * most SCOPE_LIMIT, so more scopes take more rounds; Feishu's grants
 * accumulate, so the last round's tokens hold them all. This is the first
 * round, and the rest is asked for by applying it again to `rest`. The
 * scopes are sorted, so rounds never ask for the same scope twice.
 */
export function agentRound(userScopes: readonly string[]): AgentRound {
  const asked = [...new Set(userScopes)]
    .filter((scope) => scope !== REFRESH_SCOPE)
    .sort();
  return {
    scope: [...asked.slice(0, SCOPE_LIMIT - 1), REFRESH_SCOPE].join(' '),
    rest: asked.slice(SCOPE_LIMIT - 1),
  };
}
/** Hosts of Feishu's authorization (accounts) and user info (open) APIs. */
const ACCOUNTS = 'https://accounts.feishu.cn';
const OPEN = 'https://open.feishu.cn';

export interface FeishuProfile {
  /** The person, the same across the developer's apps. */
  union: unknown;
  /** The enterprise mailbox, which only the organization hands out. */
  enterprise: unknown;
  tenant: unknown;
  /** The name the organization knows them by. */
  name?: unknown;
  /** Where Feishu keeps their picture. */
  avatar?: unknown;
}
/**
 * A person's user tokens as Feishu granted them: lifetimes in seconds, and
 * no refresh token unless the app's console enabled refreshing.
 */
export interface FeishuGrant {
  accessToken: string;
  expiresIn: number;
  refreshToken: string | null;
  refreshExpiresIn: number | null;
  scope: string;
}
/**
 * What Kinmesh asks of Feishu to sign a person in, and to let agents use
 * Feishu as them.
 */
export interface Feishu {
  /** Where the person authorizes; `scope` defaults to the sign-in's. */
  authorizeUrl(state: string, redirectUri: string, scope?: string): string;
  /** The user's access token for an authorization code. */
  exchange(code: string, redirectUri: string): Promise<string>;
  /** The user's tokens for an authorization code, to keep and renew. */
  grant(code: string, redirectUri: string): Promise<FeishuGrant>;
  /**
   * New tokens for a refresh token, which is then used up. Null when
   * Feishu refuses it; throws when Feishu cannot renew it now (unreachable,
   * failing, busy, or a security policy in the way), which says nothing
   * about the refresh token.
   */
  refresh(refreshToken: string): Promise<FeishuGrant | null>;
  profile(accessToken: string): Promise<FeishuProfile>;
  /** The organization's name, read as the app itself (tenant:tenant:readonly). */
  organization(): Promise<string>;
  /**
   * The user scopes the app's console enabled, read as the app itself from
   * its own information, as lark-cli reads them.
   */
  userScopes(): Promise<string[]>;
  /** A person's picture from where the profile says it is; at most AVATAR_LIMIT bytes. */
  picture(url: string): Promise<Buffer>;
  /**
   * A card from the app's bot to one person, by their union_id
   * (im:message:send_as_bot): a title, a line, and 查看 to open its place.
   * Answers the message's id, to update the card later.
   */
  message(union: string, post: CardPost): Promise<string>;
  /** Turns a card sent before into its settled form (已处理). */
  settle(messageId: string, post: CardPost): Promise<void>;
}

/** What a card says: a title, one line, and where 查看 opens. */
export interface CardPost {
  title: string;
  text: string;
  url: string;
}
/**
 * A notification as a Feishu card (schema 2.0): its title in the header,
 * its line as plain text, and 查看 to open its place. Settled, the header
 * turns grey and the button says 已处理, still opening the place.
 */
export function card(post: CardPost, settled = false) {
  return {
    schema: '2.0',
    config: { update_multi: true },
    header: {
      title: { tag: 'plain_text', content: post.title },
      template: settled ? 'grey' : 'green',
    },
    body: {
      elements: [
        { tag: 'div', text: { tag: 'plain_text', content: post.text } },
        {
          tag: 'button',
          text: { tag: 'plain_text', content: settled ? '已处理' : '查看' },
          type: settled ? 'default' : 'primary',
          behaviors: [{ type: 'open_url', default_url: post.url }],
        },
      ],
    },
  };
}
/**
 * A failure is named by stage and status only: nothing Feishu sent, no code
 * and no token, ever reaches an error message or a log.
 */
export class FeishuFailure extends Error {
  constructor(
    stage:
      | 'token'
      | 'grant'
      | 'refresh'
      | 'profile'
      | 'tenant'
      | 'scopes'
      | 'picture'
      | 'message'
      | 'settle',
    status: number,
  ) {
    super(`feishu_${stage}_${String(status)}`);
    this.name = 'FeishuFailure';
  }
}

const Envelope = z.looseObject({
  code: z.number().optional(),
  error: z.string().optional(),
  access_token: z.string().optional(),
  data: z.looseObject({ access_token: z.string().optional() }).optional(),
});
/** The v2 token endpoint's answer, flat; an error carries `error` or a code. */
const Answered = z.looseObject({
  code: z.number().optional(),
  error: z.string().optional(),
});
/**
 * Codes of the v2 token endpoint that say nothing about the tokens, as
 * lark-cli classes them (internal/errclass): retry later (20050, 99991400),
 * or a security policy to satisfy first (21000, 21001).
 */
const UNDECIDED: ReadonlySet<number> = new Set([20050, 99991400, 21000, 21001]);
/** The tokens a v2 token answer without an error carries. */
const Granted = z.looseObject({
  access_token: z.string().min(1).max(FEISHU_TOKEN_LIMIT),
  expires_in: z.number().int().positive().optional(),
  refresh_token: z.string().min(1).max(FEISHU_TOKEN_LIMIT).optional(),
  refresh_token_expires_in: z.number().int().positive().optional(),
  scope: z.string().max(FEISHU_SCOPE_LIMIT).optional(),
});
const Sent = z.looseObject({
  code: z.number().optional(),
  data: z.looseObject({ message_id: z.string().optional() }).optional(),
});
const Tenant = z.looseObject({
  code: z.number().optional(),
  tenant_access_token: z.string().optional(),
  data: z
    .looseObject({ tenant: z.looseObject({ name: z.string() }).optional() })
    .optional(),
});
/**
 * The app's information: each scope it enabled, and the tokens it serves.
 * Feishu may name no token types at all, as it did before it had them.
 */
const AppInfo = z.looseObject({
  code: z.number().optional(),
  data: z
    .looseObject({
      app: z.looseObject({
        scopes: z
          .array(
            z.looseObject({
              scope: z.string().nullish(),
              token_types: z.array(z.string()).nullish(),
            }),
          )
          .nullish(),
      }),
    })
    .optional(),
});
const Profile = z.looseObject({
  code: z.number().optional(),
  data: z
    // Feishu leaves out what an account does not have.
    .looseObject({
      union_id: z.unknown().optional(),
      enterprise_email: z.unknown().optional(),
      tenant_key: z.unknown().optional(),
      name: z.unknown().optional(),
      // 240 × 240: sharp on the largest face, well within a picture's limit.
      avatar_middle: z.unknown().optional(),
      avatar_url: z.unknown().optional(),
    })
    .optional(),
});

export function feishuClient(config: Config['feishu']): Feishu {
  const accounts = config.standIn ?? ACCOUNTS;
  const open = config.standIn ?? OPEN;
  const read = async (response: Response) => {
    try {
      return (await response.json()) as unknown;
    } catch {
      return null;
    }
  };
  /** The app's own token (tenant_access_token), asked for each time. */
  const tenantToken = async (
    stage: 'tenant' | 'scopes' | 'message' | 'settle',
  ) => {
    const issued = await fetch(
      new URL('/open-apis/auth/v3/tenant_access_token/internal', open),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          app_id: config.appId,
          app_secret: config.appSecret,
        }),
        signal: AbortSignal.timeout(8000),
      },
    );
    const token = Tenant.safeParse(await read(issued));
    if (!issued.ok || !token.success || !token.data.tenant_access_token)
      throw new FeishuFailure(stage, issued.status);
    return token.data.tenant_access_token;
  };
  /**
   * Asks the v2 token endpoint for a person's tokens. No tokens when Feishu
   * refused them: an error or a code that says the code or refresh token is
   * no good (lark-cli's: any but those below). Throws `stage` when Feishu
   * says nothing about them: unreachable, timed out, failed (5xx), too busy
   * (429, 99991400), its refresh endpoint failing for now (20050), a
   * security policy in the way (21000, 21001), or an answer that is not
   * one.
   */
  const userTokens = async (
    stage: 'grant' | 'refresh',
    body: Record<string, string>,
  ): Promise<{ status: number; granted: FeishuGrant | null }> => {
    let response: Response;
    try {
      response = await fetch(
        new URL('/open-apis/authen/v2/oauth/token', open),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            ...body,
            client_id: config.appId,
            client_secret: config.appSecret,
          }),
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        },
      );
    } catch {
      throw new FeishuFailure(stage, 0);
    }
    const failure = new FeishuFailure(stage, response.status);
    if (response.status >= 500 || response.status === 429) throw failure;
    let parsed: unknown;
    try {
      parsed = JSON.parse(await response.text());
    } catch {
      throw failure;
    }
    const answer = Answered.safeParse(parsed);
    if (!answer.success) throw failure;
    const { code, error } = answer.data;
    if (code !== undefined && UNDECIDED.has(code)) throw failure;
    if ((code !== undefined && code !== 0) || error !== undefined)
      return { status: response.status, granted: null };
    const tokens = Granted.safeParse(parsed);
    if (!tokens.success || !response.ok) throw failure;
    return {
      status: response.status,
      granted: {
        accessToken: tokens.data.access_token,
        // What lark-cli assumes when Feishu leaves it out.
        expiresIn: tokens.data.expires_in ?? 7200,
        refreshToken: tokens.data.refresh_token ?? null,
        refreshExpiresIn: tokens.data.refresh_token_expires_in ?? null,
        scope: tokens.data.scope ?? '',
      },
    };
  };
  return {
    authorizeUrl(state, redirectUri, scope = SCOPE) {
      const url = new URL('/open-apis/authen/v1/authorize', accounts);
      url.searchParams.set('client_id', config.appId);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('state', state);
      url.searchParams.set('scope', scope);
      return url.href;
    },
    async grant(code, redirectUri) {
      const { status, granted } = await userTokens('grant', {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
      });
      if (granted === null) throw new FeishuFailure('grant', status);
      return granted;
    },
    async refresh(refreshToken) {
      return (
        await userTokens('refresh', {
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        })
      ).granted;
    },
    async exchange(code, redirectUri) {
      const response = await fetch(new URL('/oauth/v3/token', accounts), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          grant_type: 'authorization_code',
          client_id: config.appId,
          client_secret: config.appSecret,
          code,
          redirect_uri: redirectUri,
        }),
        signal: AbortSignal.timeout(8000),
      });
      const body = Envelope.safeParse(await read(response));
      const token = body.success
        ? (body.data.access_token ?? body.data.data?.access_token)
        : undefined;
      if (
        !response.ok ||
        !body.success ||
        body.data.error !== undefined ||
        (body.data.code !== undefined && body.data.code !== 0) ||
        !token
      )
        throw new FeishuFailure('token', response.status);
      return token;
    },
    async profile(accessToken) {
      const response = await fetch(
        new URL('/open-apis/authen/v1/user_info', open),
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(8000),
        },
      );
      const body = Profile.safeParse(await read(response));
      if (
        !response.ok ||
        !body.success ||
        !body.data.data ||
        (body.data.code !== undefined && body.data.code !== 0)
      )
        throw new FeishuFailure('profile', response.status);
      return {
        union: body.data.data.union_id,
        enterprise: body.data.data.enterprise_email,
        tenant: body.data.data.tenant_key,
        name: body.data.data.name,
        avatar: body.data.data.avatar_middle ?? body.data.data.avatar_url,
      };
    },
    async organization() {
      const token = await tenantToken('tenant');
      const response = await fetch(
        new URL('/open-apis/tenant/v2/tenant/query', open),
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(8000),
        },
      );
      const body = Tenant.safeParse(await read(response));
      const name = body.success ? body.data.data?.tenant?.name : undefined;
      if (
        !response.ok ||
        !body.success ||
        (body.data.code !== undefined && body.data.code !== 0) ||
        name === undefined
      )
        throw new FeishuFailure('tenant', response.status);
      return name;
    },
    async userScopes() {
      const token = await tenantToken('scopes');
      const url = new URL(
        '/open-apis/application/v6/applications/' +
          encodeURIComponent(config.appId),
        open,
      );
      url.searchParams.set('lang', 'zh_cn');
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      const body = AppInfo.safeParse(await read(response));
      if (
        !response.ok ||
        !body.success ||
        !body.data.data ||
        (body.data.code !== undefined && body.data.code !== 0)
      )
        throw new FeishuFailure('scopes', response.status);
      const scopes = body.data.data.app.scopes ?? [];
      // As lark-cli: the user's when any scope names its tokens, else all.
      const typed = scopes.some((s) => (s.token_types ?? []).length > 0);
      return (
        scopes
          .filter((s) => !typed || (s.token_types ?? []).includes('user'))
          .map((s) => s.scope ?? '')
          // A scope list is space-separated: nothing else may hide in one.
          .filter((scope) => scope !== '' && !/\s/.test(scope))
      );
    },
    async message(union, post) {
      const token = await tenantToken('message');
      const url = new URL('/open-apis/im/v1/messages', open);
      url.searchParams.set('receive_id_type', 'union_id');
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          receive_id: union,
          msg_type: 'interactive',
          content: JSON.stringify(card(post)),
        }),
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      const body = Sent.safeParse(await read(response));
      if (
        !response.ok ||
        !body.success ||
        (body.data.code !== undefined && body.data.code !== 0) ||
        !body.data.data?.message_id
      )
        throw new FeishuFailure('message', response.status);
      return body.data.data.message_id;
    },
    async settle(messageId, post) {
      const token = await tenantToken('settle');
      const response = await fetch(
        new URL(
          '/open-apis/im/v1/messages/' + encodeURIComponent(messageId),
          open,
        ),
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ content: JSON.stringify(card(post, true)) }),
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        },
      );
      const body = Envelope.safeParse(await read(response));
      if (
        !response.ok ||
        !body.success ||
        (body.data.code !== undefined && body.data.code !== 0)
      )
        throw new FeishuFailure('settle', response.status);
    },
    async picture(address) {
      // Only Feishu's own HTTPS, or the stand-in a test runs; nothing it
      // redirects to, and never more than a picture may hold.
      const url = new URL(address);
      const standIn = config.standIn && new URL(config.standIn).origin;
      if (
        (url.protocol !== 'https:' && url.origin !== standIn) ||
        url.username !== '' ||
        url.password !== ''
      )
        throw new FeishuFailure('picture', 0);
      const response = await fetch(url, {
        headers: { Accept: 'image/png, image/jpeg, image/webp' },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok || !response.body)
        throw new FeishuFailure('picture', response.status);
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        // Leaving the loop cancels the rest of the download.
        if (size > AVATAR_LIMIT)
          throw new FeishuFailure('picture', response.status);
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    },
  };
}

/** A mailbox as Kinmesh keeps it: trimmed and lower-case, or null. */
export function canonicalMailbox(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (
    email.length > 254 ||
    /[\s\u0000-\u001f\u007f]/.test(email) ||
    !/^[^@]+@[^@]+$/.test(email)
  )
    return null;
  return email;
}
/**
 * Who a profile vouches for: a Feishu person of a tenant, admitted by an
 * enterprise mailbox in the organization's domain. The account's own
 * mailbox, which the person sets, never admits. The mailbox only admits;
 * the union_id says who. Null for anyone else.
 */
export function organizationMember(
  profile: FeishuProfile,
  domain: string,
): { feishuId: string; email: string; name: string | null } | null {
  const { union, tenant } = profile;
  const email = canonicalMailbox(profile.enterprise);
  if (
    typeof union !== 'string' ||
    union.trim() === '' ||
    union.length > 256 ||
    typeof tenant !== 'string' ||
    tenant.trim() === '' ||
    email?.slice(email.lastIndexOf('@') + 1) !== domain
  )
    return null;
  return { feishuId: union, email, name: personName(profile.name) };
}
