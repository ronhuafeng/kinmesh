import { type Hub, TEAM_MCP_GRANT, WORKER_GRANT } from './connect.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AgentId, TeamId } from '../domain/contracts.js';
import { InteractionMode, OptionSelections } from '../domain/runtime-choice.js';
import {
  newFeishuKey,
  readFeishuKey,
  removeAgentToken,
  removeFeishuKey,
  writeAgentToken,
  writeFeishuKey,
} from '../runtime/managed.js';
import type { Store } from '../persistence/store.js';
import type { CodexHomes } from '../adapters/space/client.js';
import { principal } from './principals.js';

const TeamPath = z.object({ teamId: TeamId });
const AgentPath = TeamPath.extend({ agentId: AgentId });
/**
 * The key the agent signs Feishu requests with: the one it has, or a new
 * one when it has none or the hub can no longer read it.
 */
function agentFeishuKey(directory: string, agentId: string) {
  try {
    return readFeishuKey(directory, agentId) ?? newFeishuKey();
  } catch {
    return newFeishuKey();
  }
}
/**
 * An agent connected from the workspace to the worker the hub supervises,
 * with a credential the hub keeps for it, and disconnected again.
 */
export function registerAgentWorkers(
  app: FastifyInstance,
  store: Store,
  hub: Hub,
  /**
   * Agents' Codex homes beside T3, with the Team MCP they reach and where
   * their lark-cli sends Feishu requests, for Feishu's app `appId` (each
   * null when the deployment has none); null without a provisioner there,
   * or with neither.
   */
  codex: {
    homes: CodexHomes;
    teamMcpUrl: string | null;
    feishu: { proxy: string; appId: string } | null;
  } | null = null,
) {
  /** Where the agent's Codex home is beside T3, for its T3 provider. */
  app.get(
    '/api/teams/:teamId/agents/:agentId/codex',
    async (request, reply) => {
      const p = principal(request);
      const { teamId, agentId } = AgentPath.parse(request.params);
      await store.agents.get(p, teamId, agentId);
      if (p.kind !== 'human')
        return reply.code(403).send({ error: 'forbidden' });
      if (codex === null)
        return reply.code(409).send({ error: 'No Codex homes' });
      try {
        return {
          home: await codex.homes.home(agentId, AbortSignal.timeout(10_000)),
        };
      } catch {
        return reply.code(503).send({ error: 'Provisioner unavailable' });
      }
    },
  );
  // The model's options and how its runs work: nothing else changes.
  app.post(
    '/api/teams/:teamId/agents/:agentId/runtime-options',
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const { teamId, agentId } = AgentPath.parse(request.params);
      const choice = z
        .strictObject({
          options: OptionSelections,
          interactionMode: InteractionMode,
        })
        .parse(request.body);
      await store.managed.choose(principal(request), teamId, agentId, choice);
      return reply.code(204).send();
    },
  );
  app.post(
    '/api/teams/:teamId/agents/:agentId/connect',
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      const p = principal(request);
      const { teamId, agentId } = AgentPath.parse(request.params);
      const choice = z
        .strictObject({
          providerId: z.string().trim().min(1).max(256),
          modelId: z.string().trim().min(1).max(256),
          // What T3 offers for the model; none chosen leaves T3's defaults.
          options: OptionSelections.default([]),
          interactionMode: InteractionMode.default('default'),
        })
        .parse(request.body);
      const issued = await store.managed.connect(
        p,
        teamId,
        agentId,
        choice,
        WORKER_GRANT,
      );
      if (issued !== null)
        try {
          writeAgentToken(hub.directory, agentId, issued.token);
        } catch {
          await store.managed.disconnect(p, teamId, agentId);
          return reply.code(500).send({ error: 'Could not store credential' });
        }
      // Its Codex home gets a new Team MCP credential, which replaces the
      // one there only once it is written, and the key it signs Feishu
      // requests with. That key stays the agent's until it is disconnected
      // or its worker grant revoked: a Codex already running keeps the key
      // it started with, so a reconnect must not leave it signing with a
      // key the hub no longer knows.
      if (codex !== null) {
        const teamMcp =
          codex.teamMcpUrl === null
            ? null
            : {
                url: codex.teamMcpUrl,
                ...(await store.managed.issueTeamMcp(
                  p,
                  teamId,
                  agentId,
                  TEAM_MCP_GRANT,
                )),
              };
        const feishu =
          codex.feishu === null
            ? null
            : { ...codex.feishu, key: agentFeishuKey(hub.directory, agentId) };
        try {
          await codex.homes.write(
            agentId,
            {
              teamMcp:
                teamMcp === null
                  ? null
                  : { url: teamMcp.url, token: teamMcp.token },
              feishu,
            },
            AbortSignal.timeout(30_000),
          );
        } catch {
          if (teamMcp !== null)
            await store.agents.revoke(p, teamId, agentId, teamMcp.grant.id);
          return reply
            .code(503)
            .send({ error: 'Connected; its Codex home was not written' });
        }
        if (teamMcp !== null)
          await store.managed.keepTeamMcp(p, teamId, agentId, teamMcp.grant.id);
        // The hub knows the agent by the key its home now holds, or by none.
        try {
          if (feishu === null) removeFeishuKey(hub.directory, agentId);
          else writeFeishuKey(hub.directory, agentId, feishu.key);
        } catch {
          return reply.code(500).send({ error: 'Could not store credential' });
        }
      }
      try {
        await hub.ensureWorker();
      } catch {
        return reply
          .code(503)
          .send({ error: 'Connected; the worker will start with the hub' });
      }
      return { connected: true };
    },
  );
  app.post(
    '/api/teams/:teamId/agents/:agentId/disconnect',
    async (request, reply) => {
      const { teamId, agentId } = AgentPath.parse(request.params);
      await store.managed.disconnect(principal(request), teamId, agentId);
      removeAgentToken(hub.directory, agentId);
      removeFeishuKey(hub.directory, agentId);
      return reply.code(204).send();
    },
  );
}
