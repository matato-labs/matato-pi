const { rename, symlink } = require('node:fs/promises');
const { join } = require('node:path');

module.exports = {
  hooks: {
    postPackage: async (_config, { platform, outputPaths }) => {
      if (platform !== 'linux') return;
      for (const output of outputPaths) {
        await rename(join(output, 'piBot'), join(output, 'piBot.bin'));
        await symlink('resources/launcher.sh', join(output, 'piBot'));
      }
    },
  },
  packagerConfig: {
    asar: { unpackDir: 'dist/piPackage' },
    executableName: 'piBot',
    extraResource: [join(__dirname, 'src/cli/launcher.sh')],
    ignore: [/^\/(src|tests|test|lib|priv|assets|config|docs|pi-package|\.git|\.github|out)(\/|$)/],
  },
  rebuildConfig: {},
  makers: [
    { name: '@electron-forge/maker-zip', platforms: ['linux', 'darwin', 'win32'] },
    {
      name: '@electron-forge/maker-deb',
      config: { options: { name: 'pi-bot', bin: 'resources/launcher.sh' } },
    },
  ],
  plugins: [{ name: '@electron-forge/plugin-auto-unpack-natives', config: {} }],
};
