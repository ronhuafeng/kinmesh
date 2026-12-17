/** Apps and browsers, the first that matches naming it: Edge and Opera
 * also say Chrome, and Chrome also says Safari. */
const APPS: readonly (readonly [RegExp, string])[] = [
  [/\b(Lark|Feishu)\//i, '飞书'],
  [/\bEdgA?\//, 'Edge'],
  [/\bOPR\//, 'Opera'],
  [/\b(Firefox|FxiOS)\//, 'Firefox'],
  // Headless Chrome too, which says HeadlessChrome.
  [/(Chrome|CriOS)\//, 'Chrome'],
  [/\bVersion\/[\d.]+.*Safari\//, 'Safari'],
];
/** Systems, the first that matches naming it: Android also says Linux. */
const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b/, 'iPhone'],
  [/\biPad\b/, 'iPad'],
  [/\bAndroid\b/, 'Android'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bMacintosh\b/, 'Mac'],
  [/\bWindows\b/, 'Windows'],
  [/\bLinux\b/, 'Linux'],
];
const first = (list: typeof APPS, ua: string) =>
  list.find(([pattern]) => pattern.test(ua))?.[1];

/**
 * What a person recognises a signed-in browser by, from the User-Agent it
 * signed in with: the app or browser, and the system, as "Chrome · Mac" or
 * "飞书 · iPhone". Only this name is kept, never the header itself; null
 * when the header names neither.
 */
export function deviceName(userAgent: string | undefined): string | null {
  const ua = userAgent ?? '';
  const name = [first(APPS, ua), first(SYSTEMS, ua)]
    .filter((part) => part !== undefined)
    .join(' · ');
  return name === '' ? null : name;
}
