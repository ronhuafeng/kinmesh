import { readFileSync } from 'node:fs';
import tokenPolicy from './scripts/stylelint-token-policy.js';

/** The custom properties the tokens generate (`npm run design:build`). */
const tokens = [
  ...new Set(
    [
      ...readFileSync('web/shared/tokens.css', 'utf8').matchAll(
        /(--[a-z0-9-]+)\s*:/g,
      ),
    ].map((match) => match[1] ?? ''),
  ),
];

export default {
  plugins: [tokenPolicy],
  // A disable comment does not go around the tokens.
  ignoreDisables: true,
  ignoreFiles: ['web/shared/tokens.css', 'web/shared/fonts/**'],
  rules: {
    // Colours come from the tokens: no hex, no colour functions, no names.
    'color-no-hex': true,
    'color-named': 'never',
    'function-disallowed-list': ['rgb', 'rgba', 'hsl', 'hsla', 'light-dark'],
    // Corners are the tokens' four, a circle, or none.
    'declaration-property-value-allowed-list': {
      '/^border(-[a-z]+)*-radius$/': [
        '/^var\\(--radius(-[a-z]+)?\\)$/',
        '0',
        '50%',
        'inherit',
        '/^calc\\(var\\(--size\\) \\* [0-9.]+\\)$/',
      ],
      // Type is the tokens' sizes, faces, leadings and weights.
      'font-size': [
        '/^var\\(--text-[a-z-]+\\)$/',
        'inherit',
        '/^calc\\(var\\(--size\\) \\* [0-9.]+\\)$/',
      ],
      'font-family': ['/^var\\(--(font|mono|mono-block)\\)$/', 'inherit'],
      // A line box made of tokens alone (a control's height, a size times a
      // leading) is still the tokens' own.
      'line-height': [
        '/^var\\(--leading-[a-z]+\\)$/',
        '1',
        'inherit',
        '/^calc\\((?:[\\s()*/+-]|\\d+(?:\\.\\d+)?(?![\\w%])|var\\(--[a-z0-9-]+\\))+\\)$/',
      ],
      'font-weight': ['/^var\\(--weight-[a-z]+\\)$/', 'inherit'],
    },
    'kinmesh/token-policy': {
      tokens,
      theme: ['--pressed', '--hairline-width'],
      runtime: [
        '--thumb-x',
        '--thumb-w',
        '--search-top',
        '--search-left',
        '--search-bottom',
      ],
    },
  },
};
