export function pgErrorInfo(error: unknown): {
  code?: string;
  constraint?: string;
} {
  let current: unknown = error;
  for (let i = 0; i < 5; i += 1) {
    if (typeof current !== 'object' || current === null) return {};
    if ('code' in current && typeof current.code === 'string') {
      const constraint =
        'constraint' in current && typeof current.constraint === 'string'
          ? current.constraint
          : undefined;
      return constraint
        ? { code: current.code, constraint }
        : { code: current.code };
    }
    current = 'cause' in current ? current.cause : undefined;
  }
  return {};
}

export function encodeCursor(time: Date, id: string): string {
  return Buffer.from(JSON.stringify([time.toISOString(), id])).toString(
    'base64url',
  );
}
