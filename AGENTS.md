# Repository instructions

For every user-facing change, review `README.md` and its screenshots in the same change. Add new features, correct changed behavior, remove obsolete entries and refresh affected images. Include screenshots wherever possible. Follow [the screenshot guide](docs/screenshots/README.md) for automated capture and manual fallback. Preview the rendered README and check its links before handing off.

List the least common features first. Use GitKraken, Fork, Sourcetree, GitHub Desktop and Tower as internal references when ranking features. Compare specific capabilities and treat missing documentation as uncertain. Keep competitor names, comparisons and exclusivity claims out of the README.

When a button does something different while Option (Alt on Windows and Linux) is held, mark it with the alternate behavior dot. The dot appears in the button's upper right corner only while the key is held, and only when the alternate action is available. Use `useOptionKey` from `src/renderer/remotes.tsx` and set `data-alternate` on the button; `style.css` draws the dot. Name the alternate action in the button's tooltip, read `event.altKey` in the click handler, and list the action under Keyboard shortcuts in the README. Don't use this dot for anything else.

Document every command-line command and option in its `--help` output in the same change. Include arguments and their defaults, exit codes, waits or time limits, prompts that need the user, and examples. Write it so a person or a coding agent can use the command from `--help` alone, and keep the README consistent with it.

Run tests and screenshot captures hidden, so they never show a window, play sound or take focus from the user. `npm run smoke` and `npm run screenshots` do this by default. Keep new desktop checks working while hidden, and send input through `webContents` instead of focusing the window. Set `WARDEN_SHOW_WINDOW=1` only when a check needs a visible window, such as debugging or testing maximized window restoration on Windows.

After every change to the repository, run `npm run package` to rebuild the runnable desktop app in `out` before handing off. Run `npm run make` when an installer or other distributable is needed.

After every change to the repository, ask the user in the final response to commit and push the changes. Ask even when the change only updates documentation or repository instructions.
