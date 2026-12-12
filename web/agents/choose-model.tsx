import type { Agent } from '../../src/domain/agents.js';
import { value } from '../shared/api.js';
import { Field, Notice, asTyped } from '../shared/forms.js';
import { useSetupRequest } from '../shared/t3.js';
import { NextStep } from './setup-parts.js';

/**
 * What the agent runs on, typed, for a T3 that lists no models: its
 * provider and model as T3 shows them.
 */
export function ChooseModel({
  agent,
  teamId,
  onDone,
}: {
  agent: Agent;
  teamId: string;
  onDone: () => void;
}) {
  const { send, busy, error, permitted } = useSetupRequest();
  const prefs = agent.preferences;
  const title = `选择 ${agent.name} 使用的模型`;
  return (
    <NextStep title={title}>
      <form
        className="agent-connect"
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void send(`/api/teams/${teamId}/agents/${agent.id}/connect`, {
            providerId: value(form, 'providerId').trim(),
            modelId: value(form, 'modelId').trim(),
          }).then((ok) => {
            if (ok !== undefined) onDone();
          });
        }}
      >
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
        <div className="token-actions">
          <button
            type="submit"
            disabled={!permitted || busy || agent.lifecycle !== 'active'}
          >
            {busy ? '正在连接…' : `连接 ${agent.name}`}
          </button>
        </div>
      </form>
      {error && <Notice>{error}</Notice>}
    </NextStep>
  );
}
