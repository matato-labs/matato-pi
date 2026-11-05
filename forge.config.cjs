const { rename, symlink } = require('node:fs/promises');
const { join } = require('node:path');

module.exports = {
  hooks: {
    postPackage: async (_config, { platform, outputPaths }) => {
      if (platform !== 'linux') return;
      for (const output of outputPaths) {
        await rename(join(output, 'matatoPi'), join(output, 'matatoPi.bin'));
        await symlink('resources/launcher.sh', join(output, 'matatoPi'));
      }
    },
  },
  packagerConfig: {
    asar: { unpackDir: 'dist/piPackage' },
    executableName: 'matatoPi',
    extraResource: [join(__dirname, 'src/cli/launcher.sh')],
    ignore: [
      /^\/(src|tests|test|lib|priv|assets|config|docs|experiments|pi-package|\.git|\.github|\.impeccable|out)(\/|$)/,
    ],
  },
  rebuildConfig: {},
  makers: [
    { name: '@electron-forge/maker-zip', platforms: ['linux', 'darwin', 'win32'] },
    {
      name: '@electron-forge/maker-deb',
      config: { options: { name: 'matato-pi', bin: 'resources/launcher.sh' } },
    },
  ],
  plugins: [{ name: '@electron-forge/plugin-auto-unpack-natives', config: {} }],
};
