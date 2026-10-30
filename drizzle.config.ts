import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/storage/schema.ts',
  out: './src/storage/migrations',
  dialect: 'sqlite',
  dbCredentials: { url: process.env.PI_BOT_DATABASE ?? './tmp/pi-bot.sqlite3' },
});
