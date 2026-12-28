module.exports = {
  packagerConfig: {
    asar: true,
    icon: 'assets/icon',
    executableName: 'git-warden',
    appCopyright: 'Copyright © 2026 Nathan Warden',
    protocols: [{ name: 'Git Warden', schemes: ['git-warden'] }],
    extraResource: ['bin/git-warden', 'bin/git-warden.cmd'],
    ignore: [/^\/(assets|bin|src|tests|scripts|docs|\.github|\.claude)(\/|$)/],
  },
  makers: [
    { name: '@electron-forge/maker-squirrel', config: { name: 'git_warden', setupIcon: 'assets/icon.ico' } },
    { name: '@electron-forge/maker-dmg', config: {} },
    { name: '@electron-forge/maker-deb', config: { options: { section: 'devel', icon: 'assets/icon.png', mimeType: ['x-scheme-handler/git-warden'] } } },
  ],
};
