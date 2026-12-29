# <img src="assets/icon.png" width="48" height="48" align="absmiddle" alt=""> Git Warden

Git Warden is a desktop Git client for reviewing code, artwork and audio in the same commit. It uses your installed Git, credential helpers, SSH agent and signing setup.

[Run locally](#run-locally) · [Command line](#open-a-branch-from-the-command-line) · [Keyboard shortcuts](#keyboard-shortcuts) · [Verify and package](#verify-and-package)

## See what changed after a color inversion

The trail badge below switched from light to dark. An exact comparison marks every pixel as changed. **Inversion-adjusted** compensates for the palette flip so you can spot the trees added along the slopes.

![The two North Pass badges and a diff highlighting the new trees in yellow](docs/screenshots/generated/images.png)

- Zoom or scroll the synchronized **Before**, **After** and **Diff** panels in Changes or History. Git Warden counts changes at full resolution and draws the visible area at your display scale. Choose **Actual size** to inspect individual pixels.
- Choose **Exact pixel mask** to see every changed pixel or **Change magnitude** to see how much each pixel changed. **Inversion-adjusted** uses the exact mask when it detects no inversion.

Image comparisons start in **Before / after wipe**. Drag the divider to compare the same area. Git Warden remembers your last **Diff mode** across Changes and History, even after a restart. The comparison stays open while other files change and reloads only when the image itself changes.

![The wipe divider reveals the original badge on the left and the updated badge on the right](docs/screenshots/generated/wipe.png)

### Compare icon sizes and cursor hotspots

For ICO, ICNS and CUR files, **Size** lists the sizes in either revision and marks additions and removals. The comparison opens at the largest shared size. If none match, it opens at the largest available size. ICNS previews support embedded PNGs and 32-bit Mac icons. JPEG 2000 entries are unsupported.

The **Hotspot** coordinates show where a cursor clicks. Here the click moved three pixels to the right while the artwork stayed the same.

![Cursor comparison at 128 × 128 showing the hotspot moving from 0, 0 to 3, 0](docs/screenshots/generated/cursor.png)

### Switch between SVG artwork and source

SVG files open in **Preview**. Choose **Source** to search the text diff or stage individual hunks. Previews show a static image without scripts or external resources. If the SVG cannot render, Git Warden opens the source automatically.

![SVG preview showing the sun moving behind a mountain, with Preview and Source above the comparison](docs/screenshots/generated/svg.png)

Git Warden also previews AVIF, PNG, JPEG, WebP, GIF and BMP. Image previews support up to 24 MiB per file and 16 megapixels per comparison. Animated images show the first frame. Git LFS pointers show the file type.

## See how far a change reaches

Switch to the **Blast radius** tab at the bottom of the review pane to see how much of the codebase a change touches and how risky it is. It takes the place of the diff until you choose the **Diff** tab, which keeps your place. The outer circle stands for every tracked text file. The solid circle is the share of lines the change adds or removes. The lighter halo adds the files that depend on the change. Each circle's area matches its share, so a small change stays small. The color shows the agent's risk score: green for very low (0–19), yellow-green for low, yellow for moderate (40–59), orange for elevated and red for high (80–100). Next to the graph are the score, percentages, line and file counts, the agent's reasons and each dependent file.

![The Blast radius tab fills the review pane and shows the uncommitted route change touching 1.4% of the codebase and reaching 3.4%, with a moderate risk of 46 and the two files that depend on it](docs/screenshots/generated/blast-radius.png)

- Switch between **Hunk**, **File**, **Commit**, **Branch**, **Working changes** and **Revisions**. The tab starts on **Branch**, which compares your branch with the main branch from where they split. If you have more than one remote, **Compare with** picks whose main branch to use, such as the original project when you work on a fork. A base chosen in the [Branch tab](#review-everything-a-branch-changes) applies here too. **Automatic** uses the remote your branch tracks. The choice lasts until you quit. **Working changes** covers everything you haven't committed, including untracked files. **Revisions** measures the two revisions chosen in **Compare revisions**.
- Choose **Blast radius** on a hunk, or in the History header for a commit or revision comparison, to open the tab at that level.
- Git measures the change and the codebase. **Analyze** asks your coding agent which files depend on the change and how risky it is. The agent only reads the repository, and its progress appears in the agent bar.
- Graphs are kept in memory and in the `blast-cache` folder inside Git Warden's settings folder. Returning to a change shows its graph without asking the agent again, even after a restart. Editing the code, switching agents or editing the prompt makes a new graph. **Analyze again** asks the agent anyway.
- A graph takes about 4 KB for a hunk and about 60 KB for a large branch. The cache holds up to 100 MB, which is about 1,700 large branch graphs. Past that, the oldest graphs are dropped first from both memory and disk. The tab shows how much the cache holds. To clear it, quit Git Warden and delete the folder.
- The dot uses the saved risk for the current branch comparison. Git Warden waits until you open Blast radius to count lines and measure the diff.

![The Branch level comparing main with upstream/main, with upstream chosen under Compare with](docs/screenshots/generated/blast-remote.png)

## Wipe between two versions of text

Text diffs start in **Before / after wipe**, with the original text on the left and the new text on the right. The divider starts at the left edge, so you see all of the new text first. Drag it right to uncover the original. Deleted files have no new text, so they open with the divider at the right edge.

You can also focus the divider and use the arrow keys. To read farther along a line, hold the divider near either edge. Scrolling starts before you reach the edge, speeds up as you get closer and stops when you move back or release. If a search match is in text the divider covers completely, the divider moves aside while that match is selected. The handle stays near the top of each visible hunk as you scroll down. The divider ends above the horizontal scrollbar so you can grab it anywhere.

![The divider at the left edge, showing the whole new list of trail markers and stopping above the horizontal scrollbar](docs/screenshots/generated/text-wipe.png)

In Changes and History, all hunks in a file scroll sideways together. When you use a trackpad or scrollbar, the text moves under the divider and the divider stays in place. Git Warden remembers your last **Text diff** mode, even after a restart.

## Listen to two revisions

Select an audio file in Changes or History. Play **Before**, then start **After**. The first player pauses and keeps its place so you can switch back without finding the same passage again.

![Before and After players for a chime extended from four seconds to six](docs/screenshots/generated/audio.png)

Git Warden previews WAV, MP3, Ogg Vorbis, Ogg Opus, FLAC and M4A up to 24 MiB per version. Playback depends on Electron’s codec support. If one side is a Git LFS pointer, its panel explains why the audio is unavailable.

## Hand a merge to your coding agent

The **Agent** menu runs one-click actions with a coding agent CLI installed on your computer, such as Claude Code or Codex. Git Warden runs the Git steps itself and calls the agent only for the parts that need judgment. You then review the result in Git Warden.

- **Group related files into commits.** Leave the summary and description empty and hold Option on macOS or Alt on Windows and Linux while clicking **Commit**. With two or more files to commit, the agent can group independent changes into separate commits or keep them together. Git Warden commits each group immediately. Only staged changes are included unless nothing is staged, in which case Git Warden stages everything first. If a later commit fails, earlier commits stay in history and the remaining changes stay staged.

  ![The Commit button reads Group 2 files into commits and shows a dot while Alt is held](docs/screenshots/generated/grouped-commit.png)

- **Update from main** fetches the remote’s main branch and merges it into your branch. If the merge stops with conflicts, the agent resolves them and Git Warden commits the merge. Hold Option on macOS, or Alt on Windows and Linux, while choosing it to pick the remote, such as the original project when you work on a fork. This works for any action in the menu that uses `{remote}`.
- **Resolve conflicts** appears in the merge or rebase bar and asks the agent to resolve the conflicted files and leaves them for you to review.
- **Draft commit message** appears under the commit form. It sends the staged diff and your recent commit subjects to the agent and fills in the summary and description.
- **Commit with an empty summary** to let the agent write the message. If nothing is staged, every change is staged first and the agent writes the message for all of them. Git Warden commits with that message right away. If you type a summary, **Commit** works as usual and doesn’t use the agent.
- **Explain conflict** appears on each conflicted file. The agent gets the conflicted sections with a few lines around them, or all three versions if the markers are gone. It explains what each side changed and how to combine them, without editing anything.
- **Blast radius** runs from the [Blast radius tab](#see-how-far-a-change-reaches). It sends the change, the changed files and a description of what was measured, and expects a JSON reply with a risk score, reasons and dependent files.
- **Summarize branch** gives you a short summary of a branch in everyday language, for someone who doesn’t write code. Choose it in the menu or in the [Branch tab](#review-everything-a-branch-changes). It uses the base chosen under **Compared with** and sends the agent the commit messages and combined diff. Uncommitted changes are left out, and very long diffs are shortened.
- **Clean up merged branches** finds local branches whose work is already on the remote’s main branch and lets you choose which to delete, along with their worktrees.

  ![The cleanup dialog with two merged branches checked and one that only the agent considers merged left unchecked](docs/screenshots/generated/cleanup.png)

  - Git Warden fetches first and drops remote branches that were deleted on the remote. Git then finds regular, squash and rebase merges. The agent is only asked about branches Git can’t decide on, up to 30 at a time.
  - Branches that Git verified start checked. A branch starts unchecked if only the agent considers it merged, or if its worktree has ignored files or unsaved drafts that would be lost.
  - The current branch, main branches, `develop` and new branches without commits stay. So do branches whose worktree has changes, is locked, is open in a tab or isn’t trusted yet. The result lists the merged branches it kept and why.
  - Branches on the remote are never deleted. **Agent output** shows the full commit ID of each deleted branch, so you can restore one with `git branch <name> <commit>`.
- **Explain hunk** and **Revise hunk** appear on each hunk in **Changes**. Explain also appears on hunks in **History** and revision comparisons, and shows the agent’s answer above the diff. Revise asks what to change, then lets the agent edit only those lines. It appears on unstaged hunks, and the edit shows up as a normal unstaged change.

![The agent resolved the guide conflict and its output sits at the bottom above the status bar, with the combined text in the Working result](docs/screenshots/generated/agent.png)

After **Update from main**, look over the merge commit in **History**. If a conflict still needs you, Git Warden leaves the merge open and names the files. This happens when conflict markers remain or when both sides changed an image or other binary file and the agent didn’t choose a version. New files are never added to the merge commit.

**Resolve conflicts** edits the files but doesn’t stage them. Each one stays in **Conflicts** until you check its **Working result** and stage it.

A bar at the bottom of the window, just above the status bar, shows each step and the agent’s output while the action runs. Use **Cancel** to stop it. After **Update from main**, **Undo** removes the merge, or aborts it if it is still open, and resets the branch to where it started, keeping new untracked files.

![The agent explains a route hunk above the side-by-side diff, with Explain hunk, Revise hunk and Blast radius beside Stage hunk](docs/screenshots/generated/hunk-agent.png)

![The Agent menu with Update from main available and the other actions explaining what they need](docs/screenshots/generated/agent-menu.png)

Git Warden uses the first agent it finds installed, so a computer with only Codex runs Codex. To always use one agent, choose it in **Settings**, where agents that can’t be found are marked. Choose **Edit actions…** to change the actions file, a JSON file in Git Warden’s settings folder. When an update adds a built-in action, Git Warden adds it to your file once; actions you delete stay deleted. When an update improves a built-in action, your file gets the new version unless you edited that action. **Reset agent actions** in **Settings** restores the built-in file after asking first. Each action lists Git argument lists and agent prompts to run in order, with placeholders such as `{branch}`, `{base}`, `{remote}`, `{conflictedFiles}`, `{stagedDiff}` and `{recentCommits}`. To commit a merge after the agent resolves it, add `"commit": true` to an agent step that has `"when": "conflicts"`; remove it from **Update from main** to review the files first. Actions shown on hunks or conflicted files also get `{file}`, `{hunk}` and `{hunkLines}`, and an action with an `input` question asks it first and passes the answer as `{input}`. For a whole branch, use `{branchBase}`, `{branchCommits}` and `{branchDiff}`, and add `branch` to an action’s `contexts` to show it in the Branch tab. The Blast radius action gets `{scope}`, `{changedFiles}` and `{diff}`, and the cleanup action gets `{cleanupBase}`, `{cleanupBranches}` and `{cleanupCommits}`. Each agent has a command for steps that edit files and one for steps that only answer. Git Warden passes the prompt on standard input and uses your login shell’s `PATH` to find the command. Actions that need a clean tree, staged changes or conflicts are disabled until the repository is ready, and the menu says why.

## Review everything a branch changes

Choose the **Branch** tab to see every change on the checked out branch in one diff, whichever commit made it. It compares the branch’s latest commit with the point where it split from the main branch, so later work on main stays out of the way. Use it to review a pull request, and **Changes** for edits you haven’t committed.

![The Branch tab showing two files changed across three commits on winter, opened at line 7 of the route file](docs/screenshots/generated/branch.png)

- Choose a file in the sidebar to jump to it. **Ctrl+F**, text and image modes, and hunk actions work as they do in **History**.
- **Compared with** picks a different base, such as a release branch. Git Warden remembers it for each branch. **Automatic** uses the main branch of the remote your branch tracks.
- Choose the commit count to see the commits in **History**, or **Blast radius** to measure the same comparison.
- Choose **Summarize branch** to have your coding agent explain the same changes in a few plain sentences. The summary appears in the bar at the bottom of the window.

![A plain-language summary of the winter branch below its diff, saying the route is now a shorter winter trip with the ranger hut marked](docs/screenshots/generated/branch-summary.png)

## Open a branch from the command line

Run `git-warden` in a terminal, or let your coding agent run it, to show a branch in the window you already have open. Ask the agent to “pull down this PR and open it in Git Warden” and you can start reviewing when it finishes.

```sh
git-warden --branch winter
```

If a worktree has the branch checked out, Git Warden opens that worktree. Otherwise it switches the folder to the branch, and Git refuses if that would overwrite your changes. Leave out `--branch` to open the folder as it is. To use a different folder, put it first, as in `git-warden ~/Projects/atlas --branch winter`.

![The winter branch opened in its own worktree, showing an edit to the trail guide](docs/screenshots/generated/open-command.png)

The command starts Git Warden if needed and waits until the branch is shown. It exits with 0 and prints the folder it opened, or exits with 1 and prints the reason it couldn’t. Git Warden still asks you to trust a new repository or worktree, unless it’s inside the folder of a repository you’ve already trusted. If you have a dialog open, the request waits until you close it. The command stops waiting after 100 seconds and exits with 2, but Git Warden still finishes the request. Run `git-warden --help` for the options, exit codes and examples.

### Go to a line from a code review

Add a file and line to open the [Branch tab](#review-everything-a-branch-changes) there. It works with the `file:line` form that reviews and coding agents use:

```sh
git-warden --branch winter --file src/routes.js:7
```

Git Warden marks the line. The number refers to the file as it is in the branch’s latest commit. If the branch didn’t change that line, Git Warden shows the unchanged lines around it, even in a file the branch didn’t touch. If the file or line doesn’t exist, the command says so. For a pull request into another branch, add its name, as in `--base release/2.0`. A plain name uses the remote’s copy when there is one.

### Link to a line

Add `--link` to print a link instead of opening the window. Code review reports and notes can then take you straight to the line when you click it:

```sh
git-warden --branch winter --file src/routes.js:7 --link
```

Links start with `git-warden://` and work on computers that have the packaged app and the same folder. Because any web page can hold a link, Git Warden only follows links into repositories you’ve already trusted, and it asks before switching a branch. Some apps show custom links as plain text.

### Set up the command

The command comes with the packaged app. On macOS, link it into a folder on your `PATH`, using the location of your copy of the app:

```sh
ln -s "/Applications/Git Warden.app/Contents/Resources/git-warden" ~/.local/bin/git-warden
```

On Linux, link `/usr/lib/git-warden/resources/git-warden` the same way and put that folder ahead of `/usr/bin`, where `git-warden` starts the app without opening a branch. On Windows, add the `resources` folder beside `git-warden.exe` to your `PATH`.

To let a coding agent use it in every project, add a line like this to its instructions, such as `~/.claude/CLAUDE.md`:

```md
To open a branch or worktree in Git Warden, run `git-warden <folder> --branch <name>` after checking out or fetching the branch. To show a code review finding, add `--file <path>:<line>`.
```

## Switch worktrees without losing your place

Open the repository menu to see branches, folders and change counts for trusted worktrees. Type in the search box to filter worktrees by branch or folder. Create a worktree with a new or existing branch, choose whether to switch immediately, or review a linked worktree before removing it.

![Worktree menu with a search box, three changes on main and a second worktree awaiting trust](docs/screenshots/generated/worktrees.png)

Each worktree keeps its own commit draft. When you switch back during a session, Git Warden restores your selected file and scroll position. It also keeps unfinished conflict edits available for recovery if the file changes elsewhere.

## Find a local branch, remote branch or tag from the branch menu

Open the branch menu to see your local branches, then the remote branches from your last fetch, then your local tags. Each list shows about five at a time and scrolls. Type in its search box to filter every branch or tag by name. Long names are cut off at the front so the end stays visible. Hover over one to see it in full.

![Branch menu with searchable lists of local branches, remote branches and tags, including a long remote branch name cut off at the front](docs/screenshots/generated/branches.png)

Choose a local branch to switch to it. Choose a remote branch to create a local branch that tracks it and switch there. If you already have a local branch with that name, Git Warden switches to it, unless it tracks a different remote branch. Choose a tag to check out its commit with a detached HEAD, and create a branch there before you commit. The default branch comes first, followed by the current branch. Tags with the highest version come first.

## Find the commit that changed a line

In **History**, choose **Diff** to find the commit that introduced or deleted a string. Choose **Commits** to filter loaded commits. You can also search Git by message or author, or choose **File history** from a file review.

Scroll through every changed file in a commit or revision comparison. The dropdown tracks the file at the top of the view. Choose any file to jump to it. Git Warden loads nearby previews as you scroll.

The header shows the commit title. Choose **Description** to show or hide the rest of the message; Git Warden remembers your choice. When a search matches the hidden description, it appears until the match is gone.

**Ctrl+F** searches the commit message and all searchable diffs, including files you haven't scrolled to yet. Use **Enter** and **Shift+Enter** to move between matches. Large reviews show search progress and a count of skipped previews.

![History showing the commit title with its description collapsed, and the trail markers and route file in one continuous diff](docs/screenshots/generated/history.png)

- Each row shows the short hash, date and author. Select a commit to inspect its files. For a merge, choose which parent to compare against.
- Use **Compare revisions** to review two revisions directly.
- Cherry-pick a commit onto the current branch or revert it.

## Manage tags across remotes

Open **Edit Tags** from the branch menu for the current commit or from History for an earlier one. Select a remote to check which tags are published, missing or different there.

![Tag editor showing v1.0 on the selected commit and its push status on origin](docs/screenshots/generated/tags.png)

Create, rename or delete a local tag, or move an unsigned tag to the selected commit. Renaming a local tag leaves published names unchanged. Push, update or delete a remote tag separately.

## Resolve conflicts

Compare the common base, current branch and incoming change. Pick a side, resolve as deleted, or edit the **Working result** and stage the resolved file. During a rebase, the current side is the upstream or already rebased history.

![A merge conflict with three versions of the trail guide above the editable result](docs/screenshots/generated/conflicts.png)

Use the operation bar to continue after resolving conflicts, abort the operation or skip a commit when Git allows it.

## Review and stage changes

**Changes** groups staged, unstaged, untracked and conflicted files. Use **Text diff** to switch between unified, side-by-side and wipe views. Side-by-side gives each version its own half of the view, with rows aligned and horizontal scrolling kept in step, so long lines never push the new version off screen. Long diffs draw only the part you are viewing, so files with thousands of lines or hunks stay responsive. Use **Stage hunk** or **Unstage hunk** to split a file’s changes across commits.

![Side-by-side route edits with both matches for ridge highlighted and the Stage hunk action visible](docs/screenshots/generated/hunks.png)

- Filter the file list by name or folder. Click a file or anywhere in the list, then press **Ctrl+F**. Press **Enter** to open the first match or **Esc** to clear the filter. This also works in **Branch**.
- Search a diff with **Ctrl+F** while the focus is outside the file list, or press it again from the file filter. Match case, use a regular expression or limit the file list to matches in names or changes.
- Shift-click a range or Ctrl-click individual files. Right-click to stage, unstage, ignore or discard the selection. Check the confirmation carefully when it includes untracked files to delete.
- Enter a commit summary and optional description, or amend the latest commit. With an agent installed, leave the summary empty to have it write the message.
- If nothing is staged, **Commit** stages and commits every change, including untracked files.
- Drag the divider beside the file list to make **Changes**, **Branch** and **History** wider or narrower. All three share one width, which Git Warden remembers after a restart. Double-click the divider to return to the default. You can also focus it and use the arrow keys, or **Home** and **End** for the narrowest and widest sizes.

![The file filter narrowing Changes to the one file under src](docs/screenshots/generated/file-filter.png)

![The highlighted divider being dragged right to give the History list more room](docs/screenshots/generated/resize-sidebar.png)

### Ignore files

Right-click files and choose **Ignore…** to ignore the exact files, every file with the same name, every file with the same extension, a containing folder or a custom pattern. The dialog previews which untracked files the patterns hide and warns about selected files they miss.

Save patterns to the repository’s root `.gitignore`, to an existing `.gitignore` in a folder that contains the files, or only on this computer in `.git/info/exclude`. Special characters in names are escaped, and patterns the file already has are skipped.

Ignoring doesn’t hide files that Git already tracks. For those, check **Also stop tracking** to remove them from the repository while keeping them on disk. Your next commit deletes them from the repository, and other people lose their copies when they pull it.

![Ignore dialog adding *.log to the root .gitignore and listing the two log files it hides](docs/screenshots/generated/ignore.png)

### Save work for later

Use the **+** beside **Stashes** to save changes, including untracked files, with an optional message. **Apply** keeps the stash, **Pop** removes it after a successful application and **Drop** deletes it.

![A saved winter detour with Apply, Pop and Drop actions](docs/screenshots/generated/stashes.png)

## Repositories, branches and remotes

- **Repositories.** Open recent projects in tabs, drag tabs to reorder them and retry disconnected repositories when they become available. Returning to a tab shows its last view right away while Git Warden checks for changes. Open tabs are restored on restart.
- **Branches.** Create, switch, rename or delete merged branches, or [clean up all of them at once](#hand-a-merge-to-your-coding-agent). Merge into the current branch or rebase it onto another revision.
- **Remotes.** Add or remove remotes, edit fetch and push URLs separately, publish a branch, fetch and push. Ahead and behind counts show how the branch compares with its upstream.
- **Pull.** A normal pull only fast-forwards. If the histories diverge, choose **Pull with merge** or **Pull with rebase**.
- **Choose a remote.** Hold Option on macOS, or Alt on Windows and Linux, while clicking **Fetch**, **Pull**, **Pull with merge**, **Pull with rebase** or **Push** to pick the remote for that one action. A [dot](#keyboard-shortcuts) marks these buttons while you hold the key. Pull and push use the branch with the same name on that remote, or your upstream branch if the remote is the one you track. Your upstream doesn’t change. Without the key, **Fetch** covers every remote. **Publish** and **Push tag** always ask.

![The Fetch from remote dialog with a list for choosing which remote to use](docs/screenshots/generated/choose-remote.png)

## Keyboard shortcuts

Use Command in place of Ctrl on macOS for the actions below.

Hold Option on macOS, or Alt on Windows and Linux, to see which buttons have an alternate behavior. A dot in a button’s upper right corner means that clicking it now does something different from a normal click. For fetch, pull, push, **Update from main** and **Clean up merged branches**, the alternate behavior is choosing a remote.

![Fetch, Pull and Push with a dot in the upper right corner while Option is held](docs/screenshots/generated/option-held.png)

| Shortcut | Action |
| --- | --- |
| Ctrl+O / Ctrl+R | Open a repository / refresh the current repository |
| Ctrl+Shift+Left / Right | Move the focused repository tab |
| Ctrl+F | Find in the diff, or filter files by name when the file list has focus |
| Ctrl+F in the file filter | Find in the diff |
| Enter / Shift+Enter | Next / previous match in the find box |
| Enter / Esc in the file filter | Open the first matching file / close the filter |
| Ctrl+T | Stage or unstage selected files |
| Ctrl+U | Unstage selected staged files |
| Ctrl+J | Review a discard or deletion before confirming |
| Option-click (macOS) / Alt-click **Commit** | Let the agent group two or more files into commits when the summary and description are empty |
| Option-click (macOS) / Alt-click | Choose the remote for a fetch, pull, push, **Update from main** or **Clean up merged branches** |
| Left / Right / Home / End on the sidebar divider | Resize Changes, Branch and History |
| Shift+F10 | Open the focused file’s menu |

## Run locally

Install Git and Node.js 24 LTS. From the project directory:

```sh
npm ci
npm start
```

Open an existing repository, clone into an empty folder, or initialize a new repository from the welcome screen. Use **Settings** to choose a dark, light or system theme, select a Git executable or pick the coding agent for **Agent** actions. Git Warden asks you to trust each repository before running commands that can invoke configured helpers, filters, or hooks. It remembers your approval when you reopen that repository, even after restarting the app. Your approval also covers any repositories, submodules and worktrees inside that repository’s folder.

![Git Warden welcome screen with options to open, clone or initialize a repository](docs/screenshots/generated/welcome.png)

## Verify and package

```sh
npm run check
npm test
npm run smoke
npm run benchmark
npm run benchmark:memory
npm run package
npm run make
```

`npm run benchmark` reports Git process counts and median times over five runs in a temporary repository with two remotes and 100 modified files. It measures a repository refresh, commit history, one text preview and a search across the commit.

`npm run benchmark:memory` opens a production build with a disposable profile. It measures a 1,003-file change list, two rounds of image comparisons at 3,072 × 3,072, a 15,000-line diff and memory after closing the tab. Keep the window visible. Reports in `out/memory/` include heap sizes after garbage collection, DOM counts and canvas pixel counts. Windows with PowerShell 7 and accessible GPU Process Memory counters also reports private bytes and dedicated and shared GPU usage. These overlap, so read them separately.

Use `npm run benchmark:memory -- --runs=3 --cycles=5 --idle=30` to repeat with fresh profiles, change the number of image cycles and set the final idle reading in seconds. Compare medians on the same machine with the same display scaling and GPU acceleration.

The Git and agent tests use disposable local repositories and a stand-in agent script. The desktop smoke test uses Electron, disposable repositories, and a local authentication endpoint.

`npm run smoke` and [`npm run screenshots`](docs/screenshots/README.md) run with a hidden, muted Electron window. Set `WARDEN_SHOW_WINDOW=1` for a run to watch it or test maximized window restoration on Windows. The hidden smoke test still checks that the window size survives a restart on Windows. On Linux without a display, append `-- --ozone-platform=headless` to either command.

`npm run package` builds the runnable app in `out/`. Run `npm run make` on each target OS for distribution. Electron Forge writes a Windows Squirrel installer, a macOS DMG, or a Debian package under `out/make/`. Linux packaging requires `fakeroot` and `dpkg-deb`. The desktop workflow builds and checks all three platforms. Signing and notarization credentials can be configured for public distribution.

See [Updating the README screenshots](docs/screenshots/README.md) to regenerate the examples with a disposable repository.

## License

Git Warden is available under the [MIT License](LICENSE). Copyright © 2026 Nathan Warden.
