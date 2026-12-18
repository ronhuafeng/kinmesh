import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { test, expect } from './fixture.js';

/**
 * What DESIGN.md's rules say of a whole screen, measured in the page: every
 * visible text and control, not one component's. Run with `page.evaluate`;
 * it returns each breach in words, so an empty list is a screen that keeps
 * the rules.
 *
 * - Type is the tokens' pairs: display bold, a title regular, the rest
 *   regular or medium; a phone's reading size only on a phone.
 * - The caption is for times and counts alone.
 * - One kind of control is one size: every "+", every segment; controls side
 *   by side on a line are one height.
 * - A decision waiting on you is the heaviest thing on the screen: no larger
 *   dark fill outside it.
 */
export interface AuditInput {
  /** The `--text-*` tokens `web/shared/tokens.css` defines. */
  readonly textTokens: readonly string[];
  /** A phone's width: its own reading size is allowed. */
  readonly phone: boolean;
}

export function auditScreen({ textTokens, phone }: AuditInput): string[] {
  const problems: string[] = [];
  const root = document.documentElement;
  // Each token's size in pixels, as the page resolves it.
  const probe = document.createElement('span');
  document.body.append(probe);
  const sizes = new Map<string, number>();
  for (const token of textTokens) {
    probe.style.fontSize = `var(${token})`;
    sizes.set(token, parseFloat(getComputedStyle(probe).fontSize));
  }
  probe.remove();
  const weightOf = (token: string) =>
    getComputedStyle(root).getPropertyValue(token).trim();
  const regular = weightOf('--weight-regular');
  const strong = weightOf('--weight-strong');
  const allowed = new Map<number, Set<string>>();
  const allow = (token: string, weights: string[]) => {
    const size = sizes.get(token);
    if (size === undefined) return;
    allowed.set(size, new Set([...(allowed.get(size) ?? []), ...weights]));
  };
  allow('--text-display', [weightOf('--weight-display')]);
  allow('--text-title', [regular]);
  allow('--text-body', [regular, strong]);
  allow('--text-secondary', [regular, strong]);
  allow('--text-caption', [regular, strong]);
  if (phone) allow('--text-body-phone', [regular, strong]);
  const caption = sizes.get('--text-caption');

  const hidden = (element: Element) => {
    for (let node: Element | null = element; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.opacity === '0' ||
        style.clipPath.startsWith('inset(50%')
      )
        return true;
    }
    return false;
  };
  const onScreen = (element: Element) => {
    const box = element.getBoundingClientRect();
    return (
      box.width > 1 &&
      box.height > 1 &&
      box.bottom > 0 &&
      box.right > 0 &&
      box.top < innerHeight &&
      box.left < innerWidth &&
      !hidden(element)
    );
  };
  const named = (element: Element) =>
    `"${(element.getAttribute('aria-label') ?? element.textContent).trim().slice(0, 16)}"`;

  // Type: every element that holds text of its own.
  const counted = /^[#\d\s.:,/%+·-]+$/;
  for (const element of document.body.querySelectorAll('*')) {
    const own = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent ?? '')
      .join('')
      .trim();
    if (!own || !onScreen(element)) continue;
    const style = getComputedStyle(element);
    // Code is a share of the text around it, in its own face.
    if (/mono/i.test(style.fontFamily)) continue;
    const size = parseFloat(style.fontSize);
    const weights = allowed.get(size);
    if (!weights?.has(style.fontWeight))
      problems.push(
        `${named(element)} is ${String(size)}px/${style.fontWeight}, not a type token`,
      );
    if (size === caption && !element.closest('time') && !counted.test(own))
      problems.push(
        `${named(element)} is in the caption, which is for times and counts`,
      );
  }

  // One kind of control, one size.
  const box = (element: Element) => element.getBoundingClientRect();
  const oneSize = (
    kind: string,
    selector: string,
    measure: (element: Element) => string,
  ) => {
    const seen = new Map<string, string>();
    for (const element of document.querySelectorAll(selector))
      if (onScreen(element)) seen.set(measure(element), named(element));
    if (seen.size > 1)
      problems.push(
        `${kind} come in ${String(seen.size)} sizes: ${[...seen].map(([size, name]) => `${name} ${size}`).join(', ')}`,
      );
  };
  const height = (element: Element) =>
    `${String(Math.round(box(element).height))}h`;
  oneSize('"+" buttons', 'button.add-button', (element) => {
    const { width, height: tall } = box(element);
    return `${String(Math.round(width))}x${String(Math.round(tall))}`;
  });
  oneSize('Segments', '.segmented button, .view-switch a', height);

  // Controls side by side on one line are one height.
  const rgba = (color: string) =>
    (/rgba?\(([^)]+)\)/.exec(color)?.[1] ?? '0, 0, 0, 0')
      .split(',')
      .map((part) => parseFloat(part));
  const filled = (element: Element) =>
    (rgba(getComputedStyle(element).backgroundColor)[3] ?? 1) > 0;
  const controls = [
    ...document.querySelectorAll(
      'button, select, a.button, .segmented, .view-switch',
    ),
  ].filter((element) => onScreen(element) && filled(element));
  for (const a of controls)
    for (const b of controls) {
      if (a === b || a.contains(b) || b.contains(a)) continue;
      const left = box(a);
      const right = box(b);
      const gap = right.left - left.right;
      const centred =
        Math.abs(left.top + left.height / 2 - (right.top + right.height / 2)) <=
        2;
      if (
        centred &&
        gap >= 0 &&
        gap <= 16 &&
        Math.abs(left.height - right.height) > 1
      )
        problems.push(
          `${named(a)} (${String(Math.round(left.height))}h) and ${named(b)} (${String(Math.round(right.height))}h) sit on one line at two heights`,
        );
    }

  // The decision waiting on you outweighs everything else.
  const decision = document.querySelector('form[aria-label="等你决定"]');
  if (decision && onScreen(decision)) {
    const luminance = (color: string) => {
      const [r = 255, g = 255, b = 255, a = 1] = rgba(color);
      if (a < 0.5) return 1;
      const channel = (value: number) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    let heaviest: { element: Element; area: number } | null = null;
    for (const element of document.body.querySelectorAll('*')) {
      if (!onScreen(element)) continue;
      if (luminance(getComputedStyle(element).backgroundColor) > 0.2) continue;
      const { width, height: tall } = box(element);
      if (!heaviest || width * tall > heaviest.area)
        heaviest = { element, area: width * tall };
    }
    if (heaviest && !decision.contains(heaviest.element))
      problems.push(
        `${named(heaviest.element)} is the heaviest thing on the screen, not the decision waiting on you`,
      );
  }
  return problems;
}

/** The type tokens the stylesheet is generated with. */
const textTokens = [
  ...new Set(
    [
      ...readFileSync('web/shared/tokens.css', 'utf8').matchAll(
        /(--text-[a-z-]+)\s*:/g,
      ),
    ].map((match) => match[1] ?? ''),
  ),
];

/** A screen to audit: its size, and how to bring it up and know it is there. */
export interface Screen {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly open: () => Promise<unknown>;
}

/**
 * Opens each screen at its size and finds it keeps DESIGN.md's rules, at
 * rest: fonts in, no colour or size on its way. Each is kept as a picture in
 * the run's results.
 */
export async function keepsTheDesign(page: Page, screens: readonly Screen[]) {
  for (const screen of screens) {
    await page.setViewportSize({ width: screen.width, height: screen.height });
    await screen.open();
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation instanceof CSSTransition)
          .map((animation) => animation.finished),
      );
    });
    await page.screenshot({
      path: test.info().outputPath(`${screen.name}.png`),
    });
    expect(
      await page.evaluate(auditScreen, {
        textTokens,
        phone: screen.width <= 575,
      }),
      `${screen.name}, ${String(screen.width)} px`,
    ).toEqual([]);
  }
}
