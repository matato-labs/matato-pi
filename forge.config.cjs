module.exports = {
  packagerConfig: {
    asar: { unpackDir: 'dist/piPackage' },
    executableName: 'piBot',
    extraResource: [require('node:path').join(__dirname, 'src/cli/launcher.sh')],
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
