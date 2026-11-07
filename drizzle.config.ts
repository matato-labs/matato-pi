import { defineConfig } from 'drizzle-kit';

import { applicationPaths } from './src/server/paths.ts';

export default defineConfig({
  schema: './src/storage/schema.ts',
  out: './src/storage/migrations',
  dialect: 'sqlite',
  dbCredentials: { url: applicationPaths({}).database },
});
