import type { Container, Declaration, Document } from 'postcss';
import stylelint, { type PostcssResult, type Rule } from 'stylelint';

/**
 * Authored styles use the generated tokens for every reusable visual
 * decision. A custom property the stylesheet declares itself is either
 * structural (a size, a gutter: no colour or shape of its own), an alias of a
 * token, or a named theme effect; it never hides a raw colour, shadow or
 * shape. Every `var()` names something that exists.
 *
 * The same holds for space and time: a margin, a padding or a gap is made of
 * the space tokens, and a transition or an animation runs for a duration
 * token, on a curve the tokens name. A custom property that holds a raw
 * length or time cannot supply either.
 *
 * What is a phone's alone stays a phone's: its larger reading size is set
 * only inside a phone's width (a query up to 575 px) or on a sheet, which
 * only a phone draws, so a desk never inherits it.
 */
const ruleName = 'kinmesh/token-policy';
const messages = stylelint.utils.ruleMessages(ruleName, {
  redeclared: (property: string) =>
    `${property} is a generated token: change it in tokens/, not here.`,
  unknown: (name: string) => `${name} is neither a token nor declared here.`,
  laundered: (property: string) =>
    `${property} hides a raw colour, shadow or shape: make it a token in tokens/.`,
  structural: (name: string) =>
    `${name} is structural and cannot supply a colour, shadow or shape.`,
  space: (property: string, raw: string) =>
    `${property} has the raw space ${raw}: use a --space token from tokens/.`,
  spaceHidden: (property: string, name: string) =>
    `${property} takes its space from ${name}, which holds a raw length: build it from the --space tokens.`,
  time: (property: string, raw: string) =>
    `${property} has the raw time ${raw}: use a --dur token from tokens/.`,
  timeHidden: (property: string, name: string) =>
    `${property} takes its time from ${name}, which holds a raw time: build it from the --dur tokens.`,
  curve: (property: string) =>
    `${property} has a raw curve: use an easing token from tokens/.`,
  phoneOnly: (name: string) =>
    `${name} is a phone's: set it inside @media (max-width: 575px) or on a .sheet.`,
});

/** The tokens only a phone uses. */
const PHONE_ONLY = new Set(['--text-body-phone']);

/** Whether a declaration applies only on a phone: inside a width query that
 * ends at a phone's width, or on a sheet, which only a phone draws. */
export function phoneScoped(decl: Declaration): boolean {
  for (
    let node: Container | Document | undefined = decl.parent;
    node;
    node = node.parent
  ) {
    if (
      'selector' in node &&
      /(?:^|[\s,>+~(])(?:dialog)?\.sheet(?![\w])/.test(String(node.selector))
    )
      return true;
    if ('params' in node && 'name' in node && node.name === 'media') {
      const max = /max-width:\s*(\d+)px/.exec(String(node.params));
      if (max && Number(max[1]) <= 575) return true;
    }
  }
  return false;
}

const VISUAL =
  /^(?:color|background(?:-color)?|border(?:-[a-z]+)*-color|border(?:-[a-z]+)*-radius|box-shadow|outline-color|fill|stroke|caret-color|text-decoration-color|accent-color)$/;

/** What stands between or around things: made of the space tokens. */
const SPACE =
  /^(?:(?:scroll-)?(?:margin|padding)(?:-[a-z]+)*|(?:row-|column-)?gap)$/;
/** What moves: for a duration token, on a curve the tokens name. */
const TIME = /^(?:transition|animation)(?:-[a-z]+)*$/;

/** A value with every `var(--name)` and `env(name)` taken out of it. */
function withoutReferences(value: string): string {
  return value
    .replace(/\bvar\(\s*--[a-z0-9-]+\s*\)/gi, ' ')
    .replace(/\benv\(\s*[a-z-]+\s*\)/gi, ' ');
}

/** The lengths a value states itself, other than nothing at all; a share
 * of the screen, like a share of the parent, is a proportion and not one. */
export function rawLengths(value: string): string[] {
  return [
    ...withoutReferences(value).matchAll(
      /(?<![\w.#-])-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em|ch|ex)\b/gi,
    ),
  ]
    .map((match) => match[0])
    .filter((length) => parseFloat(length) !== 0);
}

/** The times a value states itself, other than none. */
export function rawTimes(value: string): string[] {
  return [
    ...withoutReferences(value).matchAll(
      /(?<![\w.#-])(?:\d+\.?\d*|\.\d+)m?s\b/gi,
    ),
  ]
    .map((match) => match[0])
    .filter((time) => parseFloat(time) !== 0);
}

export interface PolicyOptions {
  /** Every custom property `web/shared/tokens.css` defines. */
  readonly tokens: readonly string[];
  /** The theme's own values that are not a token type: a pressed filter, a
   * hairline's width by screen density. */
  readonly theme?: readonly string[];
  /** Set by scripts at run time from measured geometry. */
  readonly runtime?: readonly string[];
}

export function aliasTarget(value: string): string | null {
  return /^\s*var\(\s*(--[a-z0-9-]+)\s*\)\s*$/i.exec(value)?.[1] ?? null;
}

export function classify(value: string): 'alias' | 'visual' | 'structural' {
  if (
    aliasTarget(value) ||
    /^\s*(?:transparent|currentcolor|none)\s*$/i.test(value)
  )
    return 'alias';
  let stripped = value;
  let previous;
  do {
    previous = stripped;
    stripped = stripped
      .replace(/\bvar\(\s*--[a-z0-9-]+\s*\)/gi, ' ')
      .replace(/\b(?:calc|min|max|clamp|env)\([^()]*\)/gi, ' ');
  } while (stripped !== previous);
  const residue = stripped
    .replace(/-?\d*\.?\d+(?:px|rem|em|%|vh|vw|dvh|dvw|ms|s|deg)?\b/gi, ' ')
    .replace(/[%.,+\-*/()\s]/g, '');
  return /#[0-9a-f]{3,8}\b/i.test(value) || /[a-z]/i.test(residue)
    ? 'visual'
    : 'structural';
}

const rule: Rule<PolicyOptions> =
  (options) => (root, result: PostcssResult) => {
    const generated = new Set(options.tokens);
    const effects = new Set([
      ...(options.theme ?? []),
      ...(options.runtime ?? []),
    ]);
    const aliases = new Set<string>();
    const structural = new Set<string>();
    const sized = new Set<string>();
    const timed = new Set<string>();
    root.walkDecls((decl) => {
      if (!decl.prop.startsWith('--')) return;
      if (!generated.has(decl.prop) && !effects.has(decl.prop)) {
        if (rawLengths(decl.value).length > 0) sized.add(decl.prop);
        if (rawTimes(decl.value).length > 0) timed.add(decl.prop);
      }
      if (generated.has(decl.prop))
        stylelint.utils.report({
          ruleName,
          result,
          node: decl,
          message: messages.redeclared(decl.prop),
        });
      if (generated.has(decl.prop) || effects.has(decl.prop)) return;
      const kind = classify(decl.value);
      if (kind === 'structural') structural.add(decl.prop);
      else if (kind === 'alias') aliases.add(decl.prop);
      else
        stylelint.utils.report({
          ruleName,
          result,
          node: decl,
          message: messages.laundered(decl.prop),
        });
    });
    root.walkDecls((decl) => {
      const report = (message: string) => {
        stylelint.utils.report({ ruleName, result, node: decl, message });
      };
      const names = [...decl.value.matchAll(/var\(\s*(--[A-Za-z0-9-]+)/g)].map(
        (match) => match[1] ?? '',
      );
      if (SPACE.test(decl.prop)) {
        for (const raw of rawLengths(decl.value))
          report(messages.space(decl.prop, raw));
        for (const name of names)
          if (sized.has(name)) report(messages.spaceHidden(decl.prop, name));
      }
      if (TIME.test(decl.prop)) {
        for (const raw of rawTimes(decl.value))
          report(messages.time(decl.prop, raw));
        for (const name of names)
          if (timed.has(name)) report(messages.timeHidden(decl.prop, name));
        if (/\b(?:cubic-bezier|steps|linear)\(/i.test(decl.value))
          report(messages.curve(decl.prop));
      }
      for (const name of names)
        if (PHONE_ONLY.has(name) && !phoneScoped(decl))
          report(messages.phoneOnly(name));
      for (const name of names) {
        if (generated.has(name) || aliases.has(name) || effects.has(name))
          continue;
        if (structural.has(name)) {
          if (VISUAL.test(decl.prop))
            stylelint.utils.report({
              ruleName,
              result,
              node: decl,
              message: messages.structural(name),
            });
          continue;
        }
        stylelint.utils.report({
          ruleName,
          result,
          node: decl,
          message: messages.unknown(name),
        });
      }
    });
  };
rule.ruleName = ruleName;
rule.messages = messages;

export default stylelint.createPlugin(ruleName, rule);
