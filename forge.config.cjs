const { writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { main, name, productName, type, version } = require('./package.json');

const appVersion = process.env.MATATO_DESKTOP_VERSION || version;

module.exports = {
  hooks: {
    packageAfterCopy: async (_config, buildPath) => {
      await writeFile(
        join(buildPath, 'package.json'),
        JSON.stringify({ main, name, productName, type, version: appVersion }),
      );
    },
  },
  packagerConfig: {
    appVersion,
    asar: true,
    executableName: 'matato-pi-desktop',
    extraResource: [
      join(__dirname, 'compose.yaml'),
      join(__dirname, 'deploy'),
      join(__dirname, 'dist', 'deployment', 'container'),
    ],
    // Everything the desktop needs, except Electron itself, is bundled under dist/desktop.
    ignore: (path) =>
      Boolean(path) &&
      path !== '/package.json' &&
      path !== '/dist' &&
      !/^\/dist\/desktop(\/|$)/.test(path),
    prune: false,
  },
  makers: [],
};
