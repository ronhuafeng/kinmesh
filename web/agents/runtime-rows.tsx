import { useEffect, useState } from 'react';
import type { Agent } from '../../src/domain/agents.js';
import {
  type InteractionMode,
  Offered,
  type OfferedProvider,
  type OptionSelection,
  type OptionValue,
} from '../../src/domain/runtime-choice.js';
import { useLive } from '../shared/live.js';
import { api } from '../shared/api.js';
import { asTyped, Notice } from '../shared/forms.js';
import { Row, SelectRow } from '../shared/list.js';
import { useSetupRequest } from '../shared/t3.js';

const key = (providerId: string, modelId: string) =>
  providerId + '\n' + modelId;
/** An option's value as a choice's id: T3's values are words or switches. */
const encode = (v: OptionValue) =>
  typeof v === 'boolean' ? (v ? 'b:true' : 'b:false') : `s:${v}`;
const decode = (id: string): OptionValue =>
  id.startsWith('b:') ? id === 'b:true' : id.slice(2);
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
 * What T3 offers to run on, read whenever T3 is (a new connection, Refresh
 * now, a network that comes back), and the models a search finds beyond
 * T3's short list.
 */
export function useOffered(teamId: string) {
  const [offered, setOffered] = useState<
    OfferedProvider[] | 'unavailable' | null
  >(null);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<OfferedProvider[]>([]);
  const { reads } = useLive();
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
  const providers = Array.isArray(offered)
    ? merge(offered, search.trim() === '' ? [] : found)
    : offered;
  return { providers, search, setSearch };
}

/** T3's names for what a model can be told, as words. */
const OPTION_LABELS: Record<string, string> = {
  reasoningEffort: '推理强度',
  serviceTier: '服务等级',
  interactionMode: '交互方式',
};
/**
 * An option's name as words: the ones known in Chinese, any other split at
 * its capitals ("contextWindow" → "Context window").
 */
export function optionLabel(id: string) {
  const known = OPTION_LABELS[id];
  if (known) return known;
  const words = id
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
const MODES = [
  { id: 'default', label: '默认' },
  { id: 'plan', label: '先出计划' },
];
const modeLabel = (mode: string) =>
  MODES.find((m) => m.id === mode)?.label ?? mode;
/** The model list's last choice, which opens the search for more. */
const SEEK = '\u0000seek';
/**
 * What the agent runs on, as rows of its facts: the model, from every
 * provider of T3 (one T3 can't run listed with T3's constraint, not to be
 * chosen), then each option T3 reports for that model and how it works,
 * each named in words and valued in T3's. A choice applies as it is made.
 */
export function RuntimeRows({
  agent,
  teamId,
  providers,
  search,
  onSearch,
  onDone,
  fresh = false,
}: {
  /** Chosen anew, as on first connecting: no model stands chosen. */
  fresh?: boolean;
  agent: Agent;
  teamId: string;
  providers: OfferedProvider[] | 'unavailable' | null;
  search: string;
  onSearch: (term: string) => void;
  onDone: () => void;
}) {
  const { send, busy, error, permitted } = useSetupRequest();
  const [seeking, setSeeking] = useState(false);
  const prefs = agent.preferences;
  const connected =
    !fresh && prefs.providerId !== null && prefs.modelId !== null;
  const current =
    connected && prefs.providerId && prefs.modelId
      ? key(prefs.providerId, prefs.modelId)
      : '';
  const choose = (choice: {
    providerId: string;
    modelId: string;
    options: readonly OptionSelection[];
    interactionMode: InteractionMode;
  }) => {
    void send(`/api/teams/${teamId}/agents/${agent.id}/connect`, choice).then(
      (ok) => {
        if (ok !== undefined) onDone();
      },
    );
  };
  // The model's options and how it works change nothing else.
  const tune = (choice: {
    options: readonly OptionSelection[];
    interactionMode: InteractionMode;
  }) => {
    void send(
      `/api/teams/${teamId}/agents/${agent.id}/runtime-options`,
      choice,
    ).then((ok) => {
      if (ok !== undefined) onDone();
    });
  };
  const chosen = prefs.options ?? [];
  const mode = prefs.interactionMode ?? 'default';
  // Until T3 answers, the agent's own choice, nothing to change.
  if (!Array.isArray(providers))
    return (
      <>
        <Row label="模型">
          {prefs.modelId ??
            (providers === null ? '正在询问 T3…' : '现在连不上 T3')}
        </Row>
        {chosen.map((o) => (
          <Row key={o.id} label={optionLabel(o.id)}>
            {String(o.value)}
          </Row>
        ))}
        {mode !== 'default' && (
          <Row label={optionLabel('interactionMode')}>{modeLabel(mode)}</Row>
        )}
      </>
    );
  const listed = providers.some((p) =>
    p.models.some((m) => key(p.id, m.id) === current),
  );
  const models = [
    ...(connected ? [] : [{ id: '', label: '选择模型', disabled: true }]),
    // The agent's model stays its value even when T3 no longer lists it.
    ...(connected && !listed && prefs.providerId && prefs.modelId
      ? [{ id: current, label: prefs.modelId, group: prefs.providerId }]
      : []),
    ...providers.flatMap((p) => {
      const group =
        p.unavailable.length === 0
          ? p.id
          : `${p.id} — ${p.unavailable.join(' ')}`;
      return p.models.length === 0
        ? [{ id: key(p.id, ''), label: p.id, group, disabled: true }]
        : p.models.map((m) => ({
            id: key(p.id, m.id),
            label: m.label ?? m.id,
            group,
            disabled: p.launchMode === null,
          }));
    }),
  ];
  const model = providers
    .find((p) => p.id === prefs.providerId)
    ?.models.find((m) => m.id === prefs.modelId);
  // Models T3 holds back are looked for from the list's last choice, which
  // opens the field; a search typed keeps it open.
  const more = providers.some((p) => p.omitted > 0);
  const searching = more && (seeking || search !== '');
  return (
    <>
      <SelectRow
        label="模型"
        options={[
          ...models,
          ...(more ? [{ id: SEEK, label: '在 T3 里查找更多模型…' }] : []),
        ]}
        value={current}
        disabled={!permitted || busy || agent.lifecycle !== 'active'}
        onChoose={(id) => {
          if (id === SEEK) {
            setSeeking(true);
            return;
          }
          const [providerId = '', modelId = ''] = id.split('\n');
          // Another model starts on T3's defaults; how it works stays.
          choose({ providerId, modelId, options: [], interactionMode: mode });
        }}
      />
      {searching && (
        <label className="you-row search-row">
          <input
            type="search"
            aria-label="查找模型"
            autoFocus
            placeholder="在 T3 里查找更多模型"
            {...asTyped}
            value={search}
            onChange={(event) => {
              onSearch(event.target.value);
            }}
          />
        </label>
      )}
      {connected &&
        prefs.providerId &&
        prefs.modelId &&
        (model?.options ?? []).map((o) => {
          const [only] = o.values;
          if (o.values.length === 1 && only !== undefined)
            return (
              <Row key={o.id} label={optionLabel(o.id)}>
                {String(only)}
              </Row>
            );
          const value = chosen.find((c) => c.id === o.id)?.value ?? o.default;
          return (
            <SelectRow
              key={o.id}
              label={optionLabel(o.id)}
              options={[
                // An option T3 names no default for is T3's to settle
                // until one is chosen.
                ...(o.default === undefined
                  ? [{ id: '', label: 'T3 默认' }]
                  : []),
                ...o.values.map((v) => ({ id: encode(v), label: String(v) })),
              ]}
              value={value === undefined ? '' : encode(value)}
              disabled={!permitted || busy}
              onChoose={(id) => {
                const others = chosen.filter((c) => c.id !== o.id);
                const picked = id === '' ? undefined : decode(id);
                tune({
                  // T3's default is not stored: it stays T3's to change.
                  options:
                    picked === undefined || picked === o.default
                      ? others
                      : [...others, { id: o.id, value: picked }],
                  interactionMode: mode,
                });
              }}
            />
          );
        })}
      {connected && prefs.providerId && prefs.modelId && (
        <SelectRow
          label={optionLabel('interactionMode')}
          options={MODES}
          value={mode}
          disabled={!permitted || busy}
          onChoose={(id) => {
            tune({
              options: chosen,
              interactionMode: id === 'plan' ? 'plan' : 'default',
            });
          }}
        />
      )}
      {error && <Notice>{error}</Notice>}
    </>
  );
}
