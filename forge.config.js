module.exports = {
  packagerConfig: {
    asar: true,
    icon: 'assets/icon',
    executableName: 'git-warden',
    appCopyright: 'Copyright © 2026 Nathan Warden',
    ignore: [/^\/(assets|src|tests|scripts|docs|\.github)(\/|$)/],
  },
  makers: [
    { name: '@electron-forge/maker-squirrel', config: { name: 'git_warden', setupIcon: 'assets/icon.ico' } },
    { name: '@electron-forge/maker-dmg', config: {} },
    { name: '@electron-forge/maker-deb', config: { options: { section: 'devel', icon: 'assets/icon.png' } } },
  ],
};
