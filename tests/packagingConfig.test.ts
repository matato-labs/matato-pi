import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

import { expect, test } from 'vitest';

interface ForgeConfig {
  packagerConfig: { executableName: string; appBundleId: string; extraResource: Array<string> };
  makers: Array<{ name: string; config?: { options: { name: string; bin: string } } }>;
}

function packagingConfig(version: string): ForgeConfig {
  const module: { exports?: ForgeConfig } = {};
  const require = createRequire(import.meta.url);

  runInNewContext(readFileSync('forge.config.cjs', 'utf8'), {
    module,
    __dirname: process.cwd(),
    require: (name: string) => (name === './package.json' ? { version } : require(name)),
  });

  if (!module.exports) throw new Error('Forge config did not export a configuration.');
  return module.exports;
}

test.each([
  ['0.2.0', 'pi-bot', 'com.pibot.desktop'],
  ['0.2.0-nightly.20261105.123', 'pi-bot-nightly', 'com.pibot.desktop.nightly'],
])('version %s selects isolated package and bundle identities', (version, name, bundleId) => {
  const config = packagingConfig(version);
  const deb = config.makers.find((maker) => maker.name === '@electron-forge/maker-deb');

  // The Debian maker uses name for /usr/lib/<name>, /usr/bin/<name>, and the desktop file.
  expect(deb?.config?.options).toEqual({ name, bin: 'resources/launcher.sh' });
  expect(config.packagerConfig.appBundleId).toBe(bundleId);
  expect(config.packagerConfig.executableName).toBe('piBot');
  expect(config.packagerConfig.extraResource).toContain(`${process.cwd()}/src/cli/launcher.sh`);
});

test('nightly and stable retain separate installation and bundle identities', () => {
  const stable = packagingConfig('0.2.0');
  const nightly = packagingConfig('0.2.0-nightly.20261105.123');

  expect(nightly.packagerConfig.appBundleId).not.toBe(stable.packagerConfig.appBundleId);
  expect(
    nightly.makers.find((maker) => maker.name.endsWith('maker-deb'))?.config?.options.name,
  ).not.toBe(stable.makers.find((maker) => maker.name.endsWith('maker-deb'))?.config?.options.name);
});
