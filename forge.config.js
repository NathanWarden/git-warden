module.exports = {
  packagerConfig: {
    asar: true,
    executableName: 'git-warden',
    ignore: [/^\/(src|tests|scripts|docs|\.github)(\/|$)/],
  },
  makers: [
    { name: '@electron-forge/maker-squirrel', config: { name: 'git_warden' } },
    { name: '@electron-forge/maker-dmg', config: {} },
    { name: '@electron-forge/maker-deb', config: { options: { section: 'devel' } } },
  ],
};
