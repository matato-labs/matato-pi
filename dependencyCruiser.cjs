module.exports = {
  forbidden: [
    { name: 'no-cycles', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'ui-uses-http-only',
      severity: 'error',
      from: { path: '^src/ui/' },
      to: { path: '^src/(domain|storage|pi|channel|server|desktop)/' },
    },
    {
      name: 'domain-independent-of-adapters',
      severity: 'error',
      from: { path: '^src/domain/' },
      to: {
        path: '^src/(storage|pi|channel|server|desktop|ui)/|node_modules/(fastify|electron|react|drizzle-orm|better-sqlite3)/',
      },
    },
    {
      name: 'adapters-independent-of-entrypoints',
      severity: 'error',
      from: { path: '^src/(storage|pi|channel)/' },
      to: { path: '^src/(server|desktop|ui)/' },
    },
    {
      name: 'routes-use-services',
      severity: 'error',
      from: { path: '^src/server/(api|webhooks)/' },
      to: { path: '^src/(storage|pi)/' },
    },
    {
      name: 'cross-domain-public-exports',
      severity: 'error',
      from: { path: '^src/domain/([^/]+)/' },
      to: { path: '^src/domain/(?!$1/)[^/]+/(?!index\\.ts$)' },
    },
  ],
  options: {
    tsConfig: { fileName: 'tsconfig.json' },
    doNotFollow: { path: 'node_modules' },
    enhancedResolveOptions: { extensions: ['.ts', '.tsx', '.js', '.json'] },
    exclude: { path: 'node_modules' },
  },
};
