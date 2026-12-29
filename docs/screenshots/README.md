# Updating the README screenshots

From the project root, run `npm run screenshots` after installing dependencies. On headless Linux, use `npm run screenshots -- --ozone-platform=headless`.

The command builds the app and opens a disposable Alpine Atlas repository in a hidden Electron window with an isolated profile. It writes PNGs to [generated](generated/) and removes the temporary repository. You can keep working during capture. It does not need a network remote.

To watch a capture for debugging, set `WARDEN_SHOW_WINDOW=1` for that run. In visible mode, keep the pointer outside the window to avoid hover effects.

To refresh only the SVG and cursor examples, set `WARDEN_PREVIEWS_ONLY=1` for the command. This also checks icon sizes, AVIF transparency and animation, SVG fallback, zoom and the History pixel comparison.

1. For a new view, add demo data and a capture in [scripts/screenshots.cjs](../../scripts/screenshots.cjs). Wait for the relevant content to load. Pass a selector to `capture` to focus on a control or dialog.
2. Run the command twice. Inspect the images for loading states, clipping, local paths and private data. Keep only relevant changes. Fonts, dates and native controls may vary between systems.
3. If a view cannot be reproduced reliably, use a demo repository and capture the app manually. Match the dark theme and 1360 × 820 content area where practical. Save the PNG under `docs/screenshots/manual/` so regeneration leaves it alone.
4. Link each image beside the feature in the [project README](../../README.md) with alt text describing the example. Preview the Markdown, check the links and remove obsolete images.
