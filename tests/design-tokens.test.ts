import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import stylelint from 'stylelint';
import { z } from 'zod';
import {
  DESIGN_MD,
  INDEX_HTML,
  MANIFEST,
  projectDesignTokens,
  projectHostColors,
} from '../scripts/design-tokens.js';
import config from '../stylelint.config.js';

// `npm run design:check` (CI) proves the committed projections are fresh;
// these prove a token reaches both of them, and that a stylesheet can't go
// around the tokens.

// DESIGN.md names tokens; a value written in its prose would be a second
// copy of a token or of the code, free to drift from both.
await test('DESIGN.md states no length or duration below its token frontmatter', () => {
  const [, , prose = ''] = readFileSync(DESIGN_MD, 'utf8').split(/^---$/m);
  const values = prose.match(/\b\d+(?:\.\d+)?\s?(?:px|pt|ms|rem|em|s)\b/g);
  assert.deepEqual(values, null);
});

await test('a token changed in tokens/ reaches the stylesheet and DESIGN.md, light and dark', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'kinmesh-tokens-'));
  try {
    cpSync('tokens', directory, { recursive: true });
    const edit = (
      file: string,
      group: string,
      name: string,
      value: unknown,
    ) => {
      const path = join(directory, file);
      const tokens = z
        .object({ $schema: z.string() })
        .catchall(z.record(z.string(), z.unknown()))
        .parse(JSON.parse(readFileSync(path, 'utf8')));
      const tokenGroup = tokens[group];
      assert.ok(tokenGroup);
      tokenGroup[name] = value;
      writeFileSync(path, JSON.stringify(tokens));
    };
    edit('light.tokens.json', 'color', 'primary', {
      $type: 'color',
      $value: {
        colorSpace: 'srgb',
        components: [0, 0.5, 1],
        hex: '#0080ff',
      },
    });
    edit('dark.tokens.json', 'color', 'primary', {
      $type: 'color',
      $value: {
        colorSpace: 'srgb',
        components: [1, 0.5, 0],
        hex: '#ff8000',
      },
    });
    edit('shared.tokens.json', 'rounded', 'md', {
      $type: 'dimension',
      $value: { value: 3, unit: 'px' },
    });
    const projected = await projectDesignTokens(
      readFileSync(DESIGN_MD, 'utf8'),
      pathToFileURL(join(directory, 'kinmesh.resolver.json')),
    );
    const [light, dark] = projected.css.split(":root[data-theme='dark']");
    assert.match(light ?? '', /--primary: #0080ff;/);
    assert.match(light ?? '', /--radius: 3px;/);
    assert.match(dark ?? '', /--primary: #ff8000;/);
    assert.match(dark ?? '', /prefers-color-scheme: dark/);
    assert.doesNotMatch(dark ?? '', /--radius:/);
    assert.match(projected.designMd, /^ {2}primary: '#0080ff'$/m);
    assert.match(projected.designMd, /^ {2}dark-primary: '#ff8000'$/m);
    assert.match(projected.designMd, /^ {2}md: 3px$/m);
    // The body is the document's own, untouched.
    const body = (source: string) => source.slice(source.indexOf('\n# '));
    assert.equal(
      body(projected.designMd),
      body(readFileSync(DESIGN_MD, 'utf8')),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

await test('a stylesheet uses the tokens: no raw colour, corner or shadow, no unknown property', async () => {
  const lint = async (code: string) =>
    (await stylelint.lint({ code, config })).results[0]?.warnings.map(
      (warning) => warning.text,
    ) ?? [];
  assert.deepEqual(
    await lint(
      '.a { color: var(--ink); border-radius: var(--radius); box-shadow: var(--elev-1); --tone: var(--ok); background: color-mix(in srgb, var(--tone) 12%, var(--paper)); }\n',
    ),
    [],
  );
  const refused = (
    await lint(
      '.a { color: #fff; background: rgb(0 0 0 / 0.1); border-radius: 10px; --glow: 0 0 4px red; outline-color: var(--nowhere); }\n:root { --primary: blue; }\n',
    )
  ).join('\n');
  for (const reason of [
    /hex color "#fff"/,
    /function "rgb"/,
    /"10px" for property "border-radius"/,
    /--glow hides a raw colour/,
    /--nowhere is neither a token/,
    /--primary is a generated token/,
  ])
    assert.match(refused, reason);
});

await test('a stylesheet takes its type, space and motion from the tokens', async () => {
  const lint = async (code: string) =>
    (await stylelint.lint({ code, config })).results[0]?.warnings.map(
      (warning) => warning.text,
    ) ?? [];
  // Sizes of things, nothing at all, a share of the parent and the screen's
  // safe area are not spaces between things.
  assert.deepEqual(
    await lint(
      '.a { font-size: var(--text-secondary); font-family: var(--mono); line-height: var(--leading-snug); font-weight: var(--weight-strong); margin: 0 auto var(--space-16) 6vw; padding: calc(var(--space-12) + env(safe-area-inset-bottom)) 50%; gap: calc(-1 * var(--space-8)); transition: opacity var(--dur) var(--ease-out), color 0s; width: 44px; top: 0.5rem; }\n',
    ),
    [],
  );
  const refused = (
    await lint(
      '.a { --gutter: 1rem; --wait: 300ms; font-size: 0.9375rem; font-family: Arial; line-height: 1.45; font-weight: 500; margin: 0 0.55em; padding-left: var(--gutter); gap: 0.4rem; scroll-margin-top: 4.5rem; transition: opacity 200ms cubic-bezier(0.2, 0.8, 0.2, 1); animation-duration: var(--wait); margin-top: var(--space-8, 8px); }\n',
    )
  ).join('\n');
  for (const reason of [
    /"0\.9375rem" for property "font-size"/,
    /"Arial" for property "font-family"/,
    /"1\.45" for property "line-height"/,
    /"500" for property "font-weight"/,
    /margin has the raw space 0\.55em/,
    /padding-left takes its space from --gutter/,
    /gap has the raw space 0\.4rem/,
    /scroll-margin-top has the raw space 4\.5rem/,
    /transition has the raw time 200ms/,
    /transition has a raw curve/,
    /animation-duration takes its time from --wait/,
    /margin-top has the raw space 8px/,
  ])
    assert.match(refused, reason);
});

await test("a phone's reading size never reaches a desk", async () => {
  const lint = async (code: string) =>
    (await stylelint.lint({ code, config })).results[0]?.warnings.map(
      (warning) => warning.text,
    ) ?? [];
  // A phone's width, and a sheet, which only a phone draws, may use it.
  assert.deepEqual(
    await lint(
      '@media (max-width: 575px) { .a { font-size: var(--text-body-phone); } }\n.sheet-action { font-size: var(--text-body-phone); }\n',
    ),
    [],
  );
  // Unscoped, or in a query a desk also matches, it would set a desk's size.
  for (const code of [
    '.board-new { font-size: var(--text-body-phone); }\n',
    '@media (max-width: 1023px) { .a { font-size: var(--text-body-phone); } }\n',
    '@media (pointer: coarse) { .a { font-size: var(--text-body-phone); } }\n',
  ])
    assert.match(
      (await lint(code)).join('\n'),
      /--text-body-phone is a phone's/,
    );
});

await test('the page and the installed app take their theme colours from the tokens', () => {
  const host = projectHostColors(
    readFileSync(INDEX_HTML, 'utf8'),
    readFileSync(MANIFEST, 'utf8'),
    { paper: '#010203', darkPaper: '#040506' },
  );
  assert.match(
    host.html,
    /content="#010203"\s+media="\(prefers-color-scheme: light\)"/,
  );
  assert.match(
    host.html,
    /content="#040506"\s+media="\(prefers-color-scheme: dark\)"/,
  );
  assert.match(host.manifest, /"background_color": "#010203"/);
  assert.match(host.manifest, /"theme_color": "#010203"/);
});

await test('a disable comment does not turn the token policy off', async () => {
  const [result] = (
    await stylelint.lint({
      code: '/* stylelint-disable */\n.a { color: #fff; }\n',
      config,
    })
  ).results;
  assert.ok(
    result?.warnings.some((warning) => warning.text.includes('hex color')),
  );
});
