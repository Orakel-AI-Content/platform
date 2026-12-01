import { defineConfig } from 'drizzle-kit';

// Migrações SQL geradas em drizzle/ (só aditivas), aplicadas por db:migrate. Tabelas e controle
// das migrações no schema `generator`: nada no `public` nem no `drizzle` do Backoffice.
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  casing: 'snake_case',
  schemaFilter: ['generator'],
  migrations: { schema: 'generator' },
});
