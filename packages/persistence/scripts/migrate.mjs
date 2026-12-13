import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { openDatabase, readDatabaseUrl } from '../dist/index.js';

const { database, close } = openDatabase(
  readDatabaseUrl(process.env.DATABASE_URL),
);
try {
  await migrate(database, {
    migrationsFolder: fileURLToPath(new URL('../drizzle/', import.meta.url)),
    migrationsSchema: 'drizzle',
    migrationsTable: '__drizzle_migrations',
  });
  console.log('Database migrations are up to date');
} finally {
  await close();
}
