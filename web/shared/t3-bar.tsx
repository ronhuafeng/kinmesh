/**
 * In place of the composer under a thread people opened in T3: it is read
 * here and goes on in T3.
 */
export function T3Bar({ href }: { href: string | null }) {
  return (
    <div className="join-bar t3-bar">
      {href && (
        <a
          className="button"
          href={href}
          target="_blank"
          rel="noopener noreferrer"
        >
          在 T3 中继续 ↗
        </a>
      )}
    </div>
  );
}
