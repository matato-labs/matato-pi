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
    asar: { unpackDir: '{dist/piPackage,dist/server/pdf}' },
    executableName: 'matatoPi',
    extendInfo: {
      NSMicrophoneUsageDescription:
        'Record speech when you use dictation or live voice in a conversation.',
    },
    extraResource: [join(__dirname, 'src/cli/launcher.sh')],
    ignore: [
      /^\/(src|tests|test|lib|priv|assets|config|docs|pi-package|\.git|\.github|\.impeccable|out)(\/|$)/,
    ],
  },
  rebuildConfig: {},
  makers: [],
  plugins: [{ name: '@electron-forge/plugin-auto-unpack-natives', config: {} }],
};
