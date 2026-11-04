const { version } = require('./package.json');

const nightly = version.includes('-nightly.');
const name = nightly ? 'pi-bot-nightly' : 'pi-bot';

module.exports = {
  packagerConfig: {
    asar: { unpackDir: 'dist/piPackage' },
    executableName: 'piBot',
    appBundleId: nightly ? 'com.pibot.desktop.nightly' : 'com.pibot.desktop',
    extraResource: [require('node:path').join(__dirname, 'src/cli/launcher.sh')],
    ignore: [
      /^\/(src|tests|test|lib|priv|assets|config|docs|pi-package|release-tools|\.git|\.github|out)(\/|$)/,
    ],
  },
  rebuildConfig: {},
  makers: [
    { name: '@electron-forge/maker-zip', platforms: ['linux', 'darwin', 'win32'] },
    {
      name: '@electron-forge/maker-deb',
      config: { options: { name, bin: 'resources/launcher.sh' } },
    },
  ],
  plugins: [{ name: '@electron-forge/plugin-auto-unpack-natives', config: {} }],
};
