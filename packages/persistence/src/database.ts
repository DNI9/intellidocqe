import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.js';

export type Database = NodePgDatabase<typeof schema>;

export async function pingDatabase(db: Database): Promise<void> {
  await db.execute(sql`SELECT 1`);
}

export function openDatabase(connectionString: string): {
  database: Database;
  close: () => Promise<void>;
} {
  const pool = new Pool({
    connectionString,
    max: 20,
    connectionTimeoutMillis: 5_000,
  });
  pool.on('error', () => {
    process.emitWarning('PostgreSQL idle connection failed and was removed');
  });
  return {
    database: drizzle({ client: pool, schema }),
    close: () => pool.end(),
  };
}
