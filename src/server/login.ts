import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { deviceName } from '../domain/device.js';
import { z } from 'zod';
import type { Store } from '../persistence/store.js';
import type { Config } from './config.js';
import { LOGIN_STATE_MS, type HumanId } from '../domain/contracts.js';
import { describeFailure } from '../diagnostics.js';
import {
  agentRound,
  organizationMember,
  type AgentRound,
  type Feishu,
} from './feishu.js';
import type { FeishuAccess } from './feishu-access.js';
import { clientAddress } from './limits.js';

/** A sign-in's state, kept in the browser that began it. */
const STATE_COOKIE = 'kinmesh-login';
/**
 * An authorization's state, under its own name: its return is known for
 * one even when its state has expired or was spent.
 */
const AUTHORIZE_COOKIE = 'kinmesh-feishu';
/** The place a sign-in returns to, kept beside its state. */
const NEXT_COOKIE = 'kinmesh-next';
/** Where a person's own settings show their Feishu authorization. */
const ACCOUNT = '/?settings=account';
/**
 * A place on this site: an absolute path with its query, never a scheme,
 * a host (`//elsewhere`) or a backslash a browser might read as one.
 */
const Next = z
  .string()
  .max(512)
  .regex(/^\/(?![/\\])[^\\\s]*$/);
const Callback = z.object({
  code: z.string().min(1).max(2048).optional(),
  state: z.string().min(1).max(256),
});

/**
 * Sign-in through Feishu. A person is their Feishu identity, admitted by an
 * enterprise mailbox in the organization's domain; there is no other way in.
 * A signed-in person also lets agents use Feishu as them here: the same
 * round trip through Feishu, begun for them, which never signs anyone in.
 */
export function registerLogin(
  app: FastifyInstance,
  store: Store,
  config: Config,
  feishu: Feishu,
  access: FeishuAccess,
) {
  const redirectUri = `${config.origin}/login/callback`;
  // Signing in is counted by address, whatever session the browser holds.
  const limit = {
    config: {
      rateLimit: {
        max: 10,
        timeWindow: '1 minute',
        keyGenerator: clientAddress,
      },
    },
  };
  // Lax, because Feishu sends the browser back from another site.
  const loginCookie = {
    path: '/login',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookie,
    maxAge: LOGIN_STATE_MS / 1000,
  } as const;
  /** Where to come back to: a place on this site, never another. */
  const nextOf = (query: unknown) =>
    Next.safeParse(
      z.object({ next: z.string().optional() }).safeParse(query).data?.next,
    );
  // A link, not a form: the page's form-action policy keeps forms on-site.
  app.get('/login', limit, async (request, reply) => {
    const state = await store.logins.begin(Date.now());
    const next = nextOf(request.query);
    if (next.success) void reply.setCookie(NEXT_COOKIE, next.data, loginCookie);
    void reply.setCookie(STATE_COOKIE, state, loginCookie);
    return reply
      .header('Cache-Control', 'no-store')
      .redirect(feishu.authorizeUrl(state, redirectUri));
  });
  /**
   * Sends the person to Feishu for one round of their authorization: the
   * state is theirs, so only they can finish it, in this browser, and it
   * keeps what the next round asks for.
   */
  async function toFeishu(
    reply: FastifyReply,
    humanId: HumanId,
    round: AgentRound,
    next: string,
  ) {
    const state = await store.logins.begin(Date.now(), humanId, round.rest);
    void reply.setCookie(NEXT_COOKIE, next, loginCookie);
    void reply.setCookie(AUTHORIZE_COOKIE, state, loginCookie);
    return reply.redirect(feishu.authorizeUrl(state, redirectUri, round.scope));
  }
  // The signed-in person lets agents use Feishu as them.
  app.get('/login/feishu', limit, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const now = Date.now();
    const humanId = await store.sessions.resolve(
      request.session.get('session'),
      now,
    );
    if (humanId === undefined) return reply.redirect(ACCOUNT);
    // The app's console decides what agents may do as the person.
    let round: AgentRound;
    try {
      round = agentRound(await feishu.userScopes());
    } catch (error) {
      request.log.warn(
        { route: '/login/feishu', ...describeFailure(error) },
        'refused',
      );
      return reply.redirect(`${ACCOUNT}&feishu=unavailable`);
    }
    const next = nextOf(request.query);
    return toFeishu(reply, humanId, round, next.success ? next.data : ACCOUNT);
  });
  /**
   * Keeps what Feishu granted the person, when the Feishu account that
   * authorized is the one they sign in with; nothing otherwise. Scopes
   * `rest` for a next round send the person straight on to it.
   */
  async function authorize(
    request: FastifyRequest,
    reply: FastifyReply,
    humanId: HumanId,
    code: string | undefined,
    rest: readonly string[],
    next: string,
  ) {
    // No code: the person turned back at Feishu, and knows it.
    if (code === undefined) return reply.redirect(next);
    let same: boolean;
    try {
      const grant = await feishu.grant(code, redirectUri);
      const { union } = await feishu.profile(grant.accessToken);
      // Only the Feishu account the person signs in with.
      same =
        typeof union === 'string' &&
        union !== '' &&
        union === (await store.notifications.unionOf(humanId));
      if (same) await access.keep(humanId, grant, Date.now());
    } catch (error) {
      request.log.warn(
        { route: '/login/callback', ...describeFailure(error) },
        'refused',
      );
      return reply.redirect(`${ACCOUNT}&feishu=unavailable`);
    }
    if (!same) return reply.redirect(`${ACCOUNT}&feishu=mismatch`);
    // Feishu's grants accumulate: what this round kept stays as the next
    // asks for more.
    if (rest.length > 0)
      return toFeishu(reply, humanId, agentRound(rest), next);
    return reply.redirect(next);
  }
  app.get('/login/callback', limit, async (request, reply) => {
    const signIn = request.cookies[STATE_COOKIE];
    const authorization = request.cookies[AUTHORIZE_COOKIE];
    const next = Next.safeParse(request.cookies[NEXT_COOKIE]);
    for (const name of [STATE_COOKIE, AUTHORIZE_COOKIE, NEXT_COOKIE])
      void reply.clearCookie(name, { path: '/login' });
    reply.header('Cache-Control', 'no-store');
    const turnBack = (reason: 'expired' | 'denied' | 'unavailable') =>
      reply.redirect(`/?signin=${reason}`);
    const query = Callback.safeParse(request.query);
    const state = query.success ? query.data.state : undefined;
    // An authorization's return, unless its state is the sign-in's: also
    // one whose state matches neither cookie, when the browser began one.
    const forAuthorization =
      authorization !== undefined && (state === undefined || state !== signIn);
    // The state proves this browser began this round trip, once, recently,
    // and a sign-in's is nobody's, an authorization's a person's.
    const finished =
      state !== undefined && (state === signIn || state === authorization)
        ? await store.logins.finish(state, Date.now())
        : null;
    const begun =
      finished === null || (finished.humanId !== null) !== forAuthorization
        ? undefined
        : finished;
    if (!query.success || begun === undefined)
      return forAuthorization
        ? reply.redirect(`${ACCOUNT}&feishu=expired`)
        : turnBack('expired');
    // Begun for a person: their authorization, never a session.
    if (begun.humanId !== null)
      return authorize(
        request,
        reply,
        begun.humanId,
        query.data.code,
        begun.rest,
        next.success ? next.data : ACCOUNT,
      );
    // No code: the person turned back at Feishu, and knows it.
    if (query.data.code === undefined) return reply.redirect('/');
    let member: ReturnType<typeof organizationMember>;
    let picture: unknown;
    try {
      const profile = await feishu.profile(
        await feishu.exchange(query.data.code, redirectUri),
      );
      member = organizationMember(profile, config.feishu.emailDomain);
      picture = profile.avatar;
    } catch (error) {
      request.log.warn(
        { route: '/login/callback', ...describeFailure(error) },
        'refused',
      );
      return turnBack('unavailable');
    }
    if (member === null) return turnBack('denied');
    const human = await store.signIn(member);
    const failed = (error: unknown) => {
      request.log.warn(
        { route: '/login/callback', ...describeFailure(error) },
        'failed',
      );
    };
    await Promise.all([
      // The team is the organization: its name follows Feishu's. Without it,
      // the name stays as it was and the sign-in goes on.
      (async () => {
        const name = (await feishu.organization()).trim().slice(0, 80);
        if (name !== '') await store.renameTeam(human.id, name);
      })().catch(failed),
      // Their picture is kept here, so browsers never fetch it from Feishu.
      // Without one, the picture before (or the initial) stays.
      (async () => {
        if (typeof picture === 'string' && picture !== '')
          await store.setPortrait(human.id, await feishu.picture(picture));
      })().catch(failed),
    ]);
    request.session.regenerate();
    request.session.set(
      'session',
      await store.sessions.open(
        human.id,
        Date.now(),
        deviceName(request.headers['user-agent']),
      ),
    );
    // Back to the place the sign-in began from, such as a card's link.
    return reply.redirect(next.success ? next.data : '/');
  });
}
