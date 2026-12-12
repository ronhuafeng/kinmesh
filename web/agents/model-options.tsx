import type {
  InteractionMode,
  OfferedOption,
  OfferedProvider,
  OptionSelection,
  OptionValue,
} from '../../src/domain/runtime-choice.js';

/**
 * Names for the options T3 commonly reports; any other is shown as T3 names
 * it, so nothing T3 offers is left out.
 */
const OPTION_NAMES: Record<string, string> = {
  reasoningEffort: '推理强度',
  effort: '推理强度',
  thinking: '推理强度',
  thought_level: '推理强度',
  serviceTier: '服务档位',
  fastMode: '快速模式',
};
export const optionName = (id: string) => OPTION_NAMES[id] ?? id;
const valueWords = (value: OptionValue) =>
  value === true ? '开' : value === false ? '关' : value;
export const MODE_WORDS: Record<InteractionMode, string> = {
  default: '直接做',
  plan: '先出计划',
};

/** Why a provider of T3 can't be chosen now, in T3's words where it has some. */
export function unavailableReason(p: OfferedProvider): string | null {
  const [first] = p.unavailable;
  if (first === 'Provider instance is disabled.') return '在 T3 里未启用';
  if (first !== undefined) return first;
  return p.launchMode === null ? '不支持 T3 允许的运行方式' : null;
}

/**
 * What the agent runs on beyond its model, for its line on the agent page:
 * the options chosen over T3's defaults and a plan-first interaction mode.
 */
export function choiceWords(
  options: readonly OptionSelection[] | undefined,
  mode: InteractionMode | undefined,
) {
  return [
    ...(options ?? []).map((o) =>
      typeof o.value === 'boolean'
        ? `${optionName(o.id)}${valueWords(o.value)}`
        : o.value,
    ),
    ...(mode === 'plan' ? [MODE_WORDS.plan] : []),
  ];
}

/** One segmented control: a choice among values, pressed where it stands. */
function Choice<V>({
  label,
  values,
  current,
  words,
  onChoose,
}: {
  label: string;
  values: readonly V[];
  current: V;
  words: (v: V) => string;
  onChoose: (v: V) => void;
}) {
  return (
    <div className="field">
      <div className="field-label">
        <span>{label}</span>
      </div>
      <div className="segmented" role="group" aria-label={label}>
        {values.map((v) => (
          <button
            key={String(v)}
            type="button"
            aria-pressed={v === current}
            onClick={() => {
              onChoose(v);
            }}
          >
            {words(v)}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Every option T3 reports for the chosen model, then how its runs work.
 * T3's default is pressed until another value is; an option without one
 * starts on 默认, which leaves it to T3. An option with one value is that
 * value, with nothing to choose.
 */
export function ModelOptions({
  options,
  chosen,
  mode,
  onChoose,
  onMode,
}: {
  options: readonly OfferedOption[];
  /** The values chosen over T3's defaults, by option. */
  chosen: ReadonlyMap<string, OptionValue>;
  mode: InteractionMode;
  /** Undefined: back to T3's default. */
  onChoose: (id: string, value: OptionValue | undefined) => void;
  onMode: (mode: InteractionMode) => void;
}) {
  return (
    <>
      {options.map((o) => {
        if (o.values.length === 1 && o.values[0] !== undefined)
          return (
            <div className="field" key={o.id}>
              <div className="field-label">
                <span>{optionName(o.id)}</span>
              </div>
              <span>{valueWords(o.values[0])}</span>
            </div>
          );
        // 默认 stands for T3's own choice when it names no default.
        const values: (OptionValue | undefined)[] =
          o.default === undefined ? [undefined, ...o.values] : o.values;
        return (
          <Choice
            key={o.id}
            label={optionName(o.id)}
            values={values}
            current={chosen.get(o.id) ?? o.default}
            words={(v) => (v === undefined ? '默认' : valueWords(v))}
            onChoose={(v) => {
              onChoose(o.id, v === o.default ? undefined : v);
            }}
          />
        );
      })}
      <Choice
        label="工作方式"
        values={['default', 'plan'] as const}
        current={mode}
        words={(m) => MODE_WORDS[m]}
        onChoose={onMode}
      />
    </>
  );
}
