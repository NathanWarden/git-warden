# Git Warden

Git Warden is a dark-first desktop Git client for reviewing changes, staging individual text hunks, resolving conflicts, and comparing raster images side by side. It uses your installed Git, credential helpers, SSH agent, and signing setup.

## Run locally

Install Git and Node.js 24 LTS. From the project directory:

```sh
npm ci
npm start
```

Open an existing repository, clone into an empty folder, or initialize a new repository from the welcome screen. Use **Settings** to change the theme or select a Git executable. Git Warden asks you to trust each repository before running commands that can invoke configured helpers, filters, or hooks. It remembers your approval when you reopen that repository, even after restarting the app.

**Changes** shows staged, unstaged, untracked, and conflicted files. Select a file to review, stage, or unstage it. **History** shows the commit graph and provides revision comparisons. PNG, JPEG, WebP, GIF, and BMP have three synchronized image panels. The **Diff mode** dropdown offers an inversion-adjusted diff, an exact pixel mask, change magnitude, and a before/after wipe. Drag the divider on the diff image to reveal either version. The default mode shows the exact mask when it detects no color inversion. Animated files use a first-frame preview. The image limit is 24 MiB per file and 16 megapixels per comparison. SVG uses the text view, and Git LFS pointers display their file type.

Review WAV, MP3, Ogg Vorbis, Ogg Opus, FLAC, and M4A files in the **Before** and **After** audio players in Changes and History. Starting either player pauses the other at its current position. Each version has a 24 MiB preview limit. Playback depends on codec support in Electron, and Git LFS pointers show a message in the affected panel.

Pull uses fast-forward only. For a diverged upstream, select **Pull with merge** or **Pull with rebase**. The conflict view shows the base, current, and incoming versions alongside the editable result. During rebase, the current side is the upstream or rebased history.

## Verify and package

```sh
npm run check
npm test
npm run smoke
npm run make
```

The Git tests use disposable local repositories. The desktop smoke test uses Electron, disposable repositories, and a local authentication endpoint. On headless Linux, run `npm run smoke -- --ozone-platform=headless`.

Run packaging on each target OS. Electron Forge writes a Windows Squirrel installer, a macOS DMG, or a Debian package under `out/make/`. Linux packaging requires `fakeroot` and `dpkg-deb`. The desktop workflow builds and checks all three platforms. Signing and notarization credentials can be configured for public distribution.
