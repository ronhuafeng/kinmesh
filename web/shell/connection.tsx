/**
 * What is under way with the hub, said only when it matters: out of reach,
 * or a refresh asked for or slow. Healthy is silent. Each place that shows
 * it keeps its own region always there, so filling it is heard.
 */
export function Connection({
  stale,
  refreshing,
}: {
  stale: boolean;
  refreshing: boolean;
}) {
  if (!stale && !refreshing) return null;
  return (
    <div className="connection" data-stale={stale ? 'true' : undefined}>
      <span className="connection-dot" aria-hidden="true" />
      <span className="connection-text">
        {stale ? '连不上 Kinmesh' : '正在刷新…'}
      </span>
    </div>
  );
}
