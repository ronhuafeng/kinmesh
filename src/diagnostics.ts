/**
 * What a failure says about itself, for an operator to find its cause:
 * its name, code, the database constraint it broke and its stack. Never
 * request bodies, cookies, credentials or anything a remote service sent.
 */
export function describeFailure(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { error: typeof error };
  // drizzle's wrapper repeats the query and its values; PostgreSQL's own
  // error, which it wraps, says what failed without them.
  if ('query' in error && 'params' in error && error.cause instanceof Error)
    return describeFailure(error.cause);
  const record = error as Error & {
    code?: unknown;
    constraint?: unknown;
    constraint_name?: unknown;
    table_name?: unknown;
  };
  const constraint =
    typeof record.constraint === 'string'
      ? record.constraint
      : typeof record.constraint_name === 'string'
        ? [record.table_name, record.constraint_name]
            .filter((part) => typeof part === 'string')
            .join('.')
        : undefined;
  const cause = error.cause instanceof Error ? error.cause : null;
  const causeCode = cause && 'code' in cause ? cause.code : undefined;
  return {
    error: error.name,
    ...(typeof record.code === 'string' ? { code: record.code } : {}),
    ...(constraint ? { constraint } : {}),
    // What it wrapped, such as the address already in use.
    ...(cause
      ? {
          cause: {
            error: cause.name,
            ...(typeof causeCode === 'string' ? { code: causeCode } : {}),
          },
        }
      : {}),
    ...(error.stack ? { stack: error.stack } : {}),
  };
}

/**
 * An error no rule expected, as little as finds its cause: its class, code,
 * what it wrapped and where it was thrown. Never its message, which may
 * carry what it was given.
 */
export function describeUnexpected(error: unknown) {
  const { error: name, code, stack } = describeFailure(error);
  const cause =
    error instanceof Error && error.cause instanceof Error ? error.cause : null;
  const causeCode = cause && 'code' in cause ? cause.code : undefined;
  return {
    error: typeof name === 'string' ? name.slice(0, 100) : 'unknown',
    ...(typeof code === 'string' ? { code: code.slice(0, 100) } : {}),
    ...(cause
      ? {
          cause: {
            error: cause.name.slice(0, 100),
            ...(typeof causeCode === 'string'
              ? { code: causeCode.slice(0, 100) }
              : {}),
          },
        }
      : {}),
    at:
      typeof stack === 'string'
        ? stack
            .split('\n')
            .filter((line) => /^\s+at /.test(line))
            .slice(0, 10)
            .map((line) => line.trim().slice(0, 300))
        : [],
  };
}

/** One line on standard error for a process that could not start or run. */
export function reportFailure(event: string, error: unknown) {
  console.error(
    JSON.stringify({ level: 'error', event, ...describeFailure(error) }),
  );
}
