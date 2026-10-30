module.exports = {
  packagerConfig: {
    asar: { unpackDir: 'dist/piPackage' },
    executableName: 'piBot',
    ignore: [
      /^\/(src|tests|test|lib|priv|assets|config|legacy|docs|pi-package|\.git|\.github|out)(\/|$)/,
      /^\/.*\.(exs|ex)$/,
    ],
  },
  rebuildConfig: {},
  makers: [{ name: '@electron-forge/maker-zip', platforms: ['linux', 'darwin', 'win32'] }],
  plugins: [{ name: '@electron-forge/plugin-auto-unpack-natives', config: {} }],
};
