export function readDatabaseUrl(value: string | undefined): string {
  const connectionString = value?.trim();
  if (!connectionString)
    throw new Error('Set DATABASE_URL in the shell or root .env');
  try {
    const url = new URL(connectionString);
    if (
      (url.protocol === 'postgres:' || url.protocol === 'postgresql:') &&
      url.hostname &&
      url.pathname.length > 1 &&
      !url.hash
    ) {
      return connectionString;
    }
  } catch {
    // Do not echo a connection string that could contain a password.
  }
  throw new Error(
    'DATABASE_URL must be a PostgreSQL URL with a host and database name',
  );
}
