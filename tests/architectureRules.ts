import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { filesOfProject } from 'tsarch';

// shortcut: TSArch checks static imports only; extend enforcement if re-exports or dynamic imports need checks.
export function architectureRules(tsconfigPath: string) {
  const files = filesOfProject(tsconfigPath);
  const domains = readdirSync(join(dirname(tsconfigPath), 'src/domain'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

  return [
    {
      name: 'UI must not depend on backend folders',
      rule: files
        .matchingPattern('^src/ui/')
        .shouldNot()
        .dependOnFiles()
        .matchingPattern('^src/(domain|storage|pi|channel|subscriptions|server|desktop|cli)/'),
    },
    {
      name: 'Domain must not depend on adapters, entrypoints, or UI',
      rule: files
        .matchingPattern('^src/domain/')
        .shouldNot()
        .dependOnFiles()
        .matchingPattern('^src/(storage|pi|channel|subscriptions|server|desktop|cli|ui)/'),
    },
    {
      name: 'Adapters must not depend on entrypoints or UI',
      rule: files
        .matchingPattern('^src/(storage|pi|channel|subscriptions)/')
        .shouldNot()
        .dependOnFiles()
        .matchingPattern('^src/(server|desktop|cli|ui)/'),
    },
    {
      name: 'API and webhook routes must not depend directly on storage or Pi',
      rule: files
        .matchingPattern('^src/server/(api|webhooks)/')
        .shouldNot()
        .dependOnFiles()
        .matchingPattern('^src/(storage|pi|subscriptions)/'),
    },
    ...domains.map((domain) => {
      const pattern = domain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

      return {
        name: `Domain ${domain} must use other domains' public index.ts exports`,
        rule: files
          .matchingPattern(`^src/domain/${pattern}/`)
          .shouldNot()
          .dependOnFiles()
          .matchingPattern(`^src/domain/(?!${pattern}/)[^/]+/(?!index\\.ts$)`),
      };
    }),
  ];
}
