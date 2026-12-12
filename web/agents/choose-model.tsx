import { useEffect, useMemo, useState } from 'react';
import type { Agent } from '../../src/domain/agents.js';
import {
  type InteractionMode,
  Offered,
  type OfferedProvider,
  type OptionValue,
} from '../../src/domain/runtime-choice.js';
import type { WorkspaceSnapshot } from '../../src/workspace/contracts.js';
import { useLive } from '../shared/live.js';
import { api, value } from '../shared/api.js';
import { Field, asTyped } from '../shared/forms.js';
import { Notice } from '../shared/forms.js';
import { useSetupRequest } from '../shared/t3.js';
import { NextStep } from './setup-parts.js';
import { CopyButton } from '../shared/copy-button.js';
import { useCodexHome } from './codex-home.js';
import { ModelOptions, unavailableReason } from './model-options.js';

const key = (providerId: string, modelId: string) =>
  providerId + '\n' + modelId;
/** Models a search found, added to each provider's short list. */
function merge(
  offered: readonly OfferedProvider[],
  found: readonly OfferedProvider[],
) {
  return offered.map((p) => {
    const more = found.find((f) => f.id === p.id)?.models ?? [];
    return {
      ...p,
      models: [
        ...p.models,
        ...more.filter((m) => !p.models.some((o) => o.id === m.id)),
      ],
    };
  });
}

/**
 * Pick what the agent runs on: one list of every provider's models, then
 * every option T3 reports for the chosen one and how its runs work. A
 * provider T3 can't run now is listed with why; a search finds the models T3
 * leaves out of its short list.
 */
export function ChooseModel({
  agent,
  data,
  onDone,
  onCancel,
}: {
  agent: Agent;
  data: WorkspaceSnapshot;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const { send, busy, error, permitted } = useSetupRequest();
  const [offered, setOffered] = useState<
    OfferedProvider[] | 'unavailable' | null
  >(null);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<OfferedProvider[]>([]);
  // T3 cannot say when its models change, so they are read again whenever
  // T3 is: on a new connection, Refresh now, or a network that comes back.
  const { reads } = useLive();
  const teamId = data.team.id;
  useEffect(() => {
    void api(`/api/teams/${teamId}/t3/providers`)
      .then((raw) => {
        setOffered(Offered.parse(raw).providers);
      })
      .catch(() => {
        setOffered('unavailable');
      });
  }, [teamId, reads.t3]);
  useEffect(() => {
    const term = search.trim();
    if (term === '') return;
    // Asked once typing pauses; a reply for an older term is dropped.
    let current = true;
    const timer = setTimeout(() => {
      void api(
        `/api/teams/${teamId}/t3/providers?search=${encodeURIComponent(term)}`,
      )
        .then((raw) => {
          if (current) setFound(Offered.parse(raw).providers);
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [teamId, search]);
  const providers = useMemo(
    () =>
      Array.isArray(offered)
        ? merge(offered, search.trim() === '' ? [] : found)
        : [],
    [offered, found, search],
  );
  const runnable = providers.filter((p) => unavailableReason(p) === null);
  const codexHome = useCodexHome(teamId, agent.id);
  const prefs = agent.preferences;
  const current =
    prefs.providerId && prefs.modelId
      ? key(prefs.providerId, prefs.modelId)
      : '';
  const [picked, setPicked] = useState<string | null>(null);
  // The agent's model while T3 lists it, else the first one T3 can run.
  const selected =
    picked ??
    (runnable.some((p) => p.models.some((m) => key(p.id, m.id) === current))
      ? current
      : runnable.flatMap((p) => p.models.map((m) => key(p.id, m.id)))[0]) ??
    '';
  const [providerId = '', modelId = ''] = selected.split('\n');
  const model = runnable
    .find((p) => p.id === providerId)
    ?.models.find((m) => m.id === modelId);
  // The agent's own choices belong to its model; another starts on T3's
  // defaults.
  const [chosen, setChosen] = useState<Map<string, OptionValue> | null>(null);
  const own = new Map(
    selected === current
      ? (prefs.options ?? []).map((o) => [o.id, o.value])
      : [],
  );
  const choices = new Map(
    [...(chosen ?? own)].filter(([id, v]) =>
      model?.options.some((o) => o.id === id && o.values.includes(v)),
    ),
  );
  const [mode, setMode] = useState<InteractionMode>(
    prefs.interactionMode ?? 'default',
  );
  const title = `选择 ${agent.name} 使用的模型`;
  return (
    <NextStep title={title}>
      <form
        className="agent-connect"
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const read = (name: string) => value(form, name).trim();
          const typed = providers.length === 0;
          void send(`/api/teams/${teamId}/agents/${agent.id}/connect`, {
            providerId: typed ? read('providerId') : providerId,
            modelId: typed ? read('modelId') : modelId,
            options: typed
              ? []
              : [...choices].map(([id, v]) => ({ id, value: v })),
            interactionMode: mode,
          }).then((ok) => {
            if (ok !== undefined) onDone();
          });
        }}
      >
        {offered === null ? (
          <p className="muted">正在询问 T3 能运行什么…</p>
        ) : offered === 'unavailable' ? (
          <p className="muted">现在连不上 T3。</p>
        ) : providers.length === 0 ? (
          <>
            <p className="muted">T3 没有列出模型，请按 T3 显示的名称填写。</p>
            <div className="field-row">
              <Field label="提供方">
                <input
                  name="providerId"
                  {...asTyped}
                  required
                  defaultValue={prefs.providerId ?? ''}
                />
              </Field>
              <Field label="模型">
                <input
                  name="modelId"
                  {...asTyped}
                  required
                  defaultValue={prefs.modelId ?? ''}
                />
              </Field>
            </div>
          </>
        ) : (
          <>
            <Field label="模型">
              <select
                required
                value={selected}
                onChange={(event) => {
                  setPicked(event.target.value);
                  setChosen(new Map());
                }}
              >
                {providers.map((p) => {
                  const why = unavailableReason(p);
                  return (
                    <optgroup
                      key={p.id}
                      label={why === null ? p.id : `${p.id}（${why}）`}
                    >
                      {p.models.length === 0 ? (
                        <option disabled value="">
                          {why}
                        </option>
                      ) : (
                        p.models.map((m) => (
                          <option
                            key={m.id}
                            value={key(p.id, m.id)}
                            disabled={why !== null}
                          >
                            {m.label ?? m.id}
                          </option>
                        ))
                      )}
                    </optgroup>
                  );
                })}
              </select>
            </Field>
            {offered.some((p) => p.omitted > 0) && (
              <input
                type="search"
                aria-label="查找模型"
                placeholder="在 T3 里查找更多模型"
                {...asTyped}
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                }}
              />
            )}
            {model && (
              <ModelOptions
                options={model.options}
                chosen={choices}
                mode={mode}
                onChoose={(id, v) => {
                  const next = new Map(choices);
                  if (v === undefined) next.delete(id);
                  else next.set(id, v);
                  setChosen(next);
                }}
                onMode={setMode}
              />
            )}
          </>
        )}
        {codexHome && (
          // T3 makes providers only in its settings: one for this agent,
          // whose home Kinmesh writes on connecting.
          <p className="muted codex-home">
            用 Codex：在 T3 的 Settings → Providers 添加 Codex，CODEX_HOME 填{' '}
            <code>{codexHome}</code>{' '}
            <CopyButton text={codexHome} label="复制" className="link-button" />
          </p>
        )}
        <div className="token-actions">
          <button
            type="submit"
            disabled={
              !permitted ||
              busy ||
              offered === null ||
              offered === 'unavailable' ||
              (providers.length > 0 && model === undefined) ||
              agent.lifecycle !== 'active'
            }
          >
            {busy ? '正在连接…' : `连接 ${agent.name}`}
          </button>
          {onCancel && (
            <button type="button" className="quiet" onClick={onCancel}>
              保持不变
            </button>
          )}
        </div>
      </form>
      {error && <Notice>{error}</Notice>}
    </NextStep>
  );
}
