# Changelog

## 0.6.1
- Typing the whole name of a branch inside a folder drops the Back row, so the branch is the row selected and Enter opens it.

## 0.6.0
- A pull request raised in the browser now appears without a reload. GitHub is asked again whenever the window comes back into focus, and every four minutes while it is in front. Nothing on this machine changes when a pull request is opened, so until now nothing ever thought to ask again.
- The GitHub CLI is found even when VS Code was started from the Dock and has none of a shell's PATH: Homebrew's and the installers' paths are tried too. Not finding it is no longer final for the session either, it is tried again ten minutes later, so installing gh needs no restart.

## 0.5.14
- A click anywhere else closes the popup again. Nothing is lost by it: opening it again brings back the repository, the letters typed and the create dialog as they were.

## 0.5.13
- Create New Branch opens as the box alone. The row that makes the branch appears with the first letter typed.

## 0.5.12
- Create New Branch opens on one row, the one that makes the branch. The folders and branches that already exist appear as you type, because that is when they are a suggestion for what you are writing.

## 0.5.11
- Typing a new branch name is steady now. The list is redrawn only when it would look different, and the name is judged as each letter lands instead of waiting on a git process per keystroke; git's own check on the name runs once typing pauses.
- The popup and the Create New Branch dialog stay open when you click into the editor. Escape still closes them.
- Closed without choosing anything, the next click opens it where you left it: the same repository, the same letters typed, and the create dialog if that is what was open. Forgotten after five minutes.

## 0.5.10
- A repository nested in a workspace folder says which folder it is in: `02-Sakhi/02-Platforms/01-iOS`, not `02-Platforms/01-iOS`. Two products with the same inner path no longer read the same in the status bar, the popup and the pane.

## 0.5.9
- Creating or checking out a branch is one smooth step in the status bar: the sync icon spins while git works, then the branch name changes once. No second "now on" message beside it, and no redraw for each half-done git state.

## 0.5.8
- The branches popup has Recent too: the branch you are on and the last three you switched from, above the folders.

## 0.5.7
- Recent is back in the sidebar: the branch you are on and the last three you switched from.

## 0.5.6
- Opening a file from a repository VS Code's git panel never picked up (outside the workspace, or nested in another) now switches the status bar to it.
- No more "Channel has been closed" error when the extension restarts mid git call.

## 0.5.5
- The status bar and popup follow the repository of the file in the active editor first; with no file open, the repository a file last changed in.

## 0.5.4
- In the sidebar the Branches heading comes first, with the breadcrumb under it.
- README screenshot updated.

## 0.5.3
- The sidebar drops the Local and remote tabs and shows one merged list, like the popup. Each branch says `local` or names its remote.

## 0.5.2
- Create New Branch is one list: the create row, then Local and remote folders together, then branches that already match (picking one checks it out). The Checkout, Create from and Repository rows are gone.

## 0.5.1
- The popup shows Local and remote as one list. Folder counts cover both, a local branch says `local`, and a remote-only branch names its remote.

## 0.5.0
- First public release, as **Branch Navigator** (it was Branch Board while in development).
- Settings and commands are now under `branchNavigator.*`.
- Removed settings that no longer did anything: `grouped`, `collapseSingleFolders`, `recentCount`.

## 0.4.4
- The Recent section is gone from the sidebar.

## 0.4.3
- Folders and branches are one list called Branches, folders first.
- Folder cards have a chevron beside the count.

## 0.4.2
- Branches are cards like folders, with the branch mark: name, "Updated 3mo ago" and (not on remote) under it, counts on the right.

## 0.4.1
- Folders are cards again, one per line: name with "Updated 2d ago" under it, branch count on the right.

## 0.4.0
- The workspace name is the only heading; the repository dropdown is gone.
- Every repository is its own foldable group with its own folders and its own place in them.
- One search covers every repository, grouped by repository and folder.
- Fetch All sits in the view's title bar.

## 0.3.2
- The current-branch card is gone; the status bar already says it.
- Folders are one column, read like the branch list, with count, last change and a chevron.

## 0.3.1
- The activity bar icon is back. The Branches view lives under it again, not in Source Control.

## 0.3.0
- The Branches section is rebuilt: a current-branch card, search grouped by folder, Local and remote tabs, folders as a grid of tiles with counts and last change, and branches as a list with their state on the right.

## 0.2.4
- No activity bar icon. The Branches tree now lives in the Source Control sidebar.

## 0.2.3
- Pull requests are now proven by commits. A number in a branch name like pr-123-review is accepted only when the branch's commit is the PR's head or one of its commits.
- The GitHub icon says (older) when the branch is an older copy of the PR, and its tooltip names the PR's own branch and how far apart they are.
- Branches never pushed show (not on remote) in the branch list; a deleted remote shows (remote gone).

## 0.1.0

- Branches popup on the status bar: search, Favourites, Recent, Local and Remote, every repository in the window
- Branch actions menu: checkout, new branch from, checkout and rebase, compare, diff with working tree, merge, rebase, update, push, rename, delete
- Create New Branch dialog with a Checkout branch tick, a base picker and the folders this project already uses
- Branches pane in the activity bar, grouped into folders, with ahead and behind, uncommitted counts and unpublished markers
- Smart Checkout and Force Checkout when local changes are in the way
- `--no-track` on create, with the upstream read back and unset if git set one
- Ref path clash, protected branch, length, case and pattern checks before git runs
- Check Upstream Tracking, which finds branches pointing at the wrong remote branch

## 0.1.1

- The create dialog offers folders one level at a time, Local and each remote kept apart, and shows nothing when nothing matches
- A half typed name, ending in a slash or a dash, no longer draws an error
- The status bar is now the two items VS Code's own git extension draws: branch with an asterisk for uncommitted work, and sync arrows with the ahead and behind counts, or a cloud when the branch is unpublished
- Sync pulls then pushes, and offers rebase or merge when both sides have moved on

## 0.1.2

- The popup shows one repository at a time, chosen from the button beside the search, with its branches split into Local and one section per remote
- Hovering a branch gives a ＋ for a new branch from it and a ⋯ for everything else; clicking the row checks it out, and F2 renames
- `--no-track` is now unconditional and the `branchBoard.noTrack` setting is gone, so nothing can switch off the guarantee that a new branch has no upstream

## 0.1.3

- The popup's first row names the repository with a chevron, so switching does not depend on recognising an icon
- The repository picker shows each one's branch, ahead and behind, uncommitted count and branch total

## 0.1.4

- Favourites and Recent are grouped into folders in the pane, the same as Local and the remotes
- A local branch row names the remote branch it tracks, with the ahead and behind counts after it

## 0.1.5

- The popup is a folder tree you type through: nothing typed shows the top level, a folder name narrows to it, Enter or a slash opens it, and a back row climbs out
- A word that is not a folder at the current level searches every branch name, so buried branches are still found
- Typing no longer shows the same branch three times under Recent, Local and the remote

## 0.1.6

- The repository row under the search is gone. The icon beside the search switches repository and the title names the one that is open

## 0.1.7

- The repository picker is one row per repository: the name, then its branch with an asterisk for uncommitted work. No circles, no second line
- The pane's repository rows read the same way, with the behind and ahead arrows after

## 0.1.8

- The popup and the status bar follow the repository a file last changed in: typing, saving, opening, or anything writing to disk, with build and dependency folders ignored
- On a fresh window they start on the repository whose uncommitted files were written most recently
- Picking a repository by hand holds until a file changes in another one
- Files changed outside the editor now refresh that repository's uncommitted marker straight away
- A change in one repository is no longer dropped from the refresh because another changed a moment later

## 0.1.9

- Fetch moved out of the list into an icon beside the search. It spins while it runs and the list refreshes in place, without closing the popup

## 0.1.10

- The status bar sync arrows spin while a fetch, pull, push, update or sync runs in that repository, and ignore clicks until it finishes
- The popup's fetch icon turns into spinning arrows while fetching, including a fetch started from the sidebar or the status bar

## 0.1.11

- Every row in the popup and the Create from list is one line. The last commit message no longer sits under each branch, and a starred branch no longer repeats the star in its text

## 0.2.0

- A GitHub item beside the sync arrows when the branch has a pull request, showing its number; click to open it. Found through gh by branch name, by a number in names like pr-123, then by commit, never by commit for protected branches
- The ⋯ menu offers Open Pull Request when there is one
- Inside a folder the popup shows a plain Back to row, and the title carries the path: web-app › alex › feature
- "not on remote" is no longer written on each row; an unpublished branch gets a publish icon on the right instead
- The three status bar items sit at priorities a hair apart so nothing can land between them

## 0.2.1

- Enter or a click on a branch in the popup checks it out. The current branch opens its menu instead
- Hovering a branch shows a plus for a new branch from it and three dots for everything else; star, publish and checkout moved into that menu
- The menu is tidied: plain dividers, no headings on the right, no long notes beside each action
- Searching sorts by the most recently updated branch, and folders by their newest branch
- VS Code no longer re-ranks the rows while searching, so the Local and remote headings stay

## 0.2.2

- The three-dot menu's title is the branch's path as a breadcrumb, web-app › alex › fix › login, with the remote named for a remote branch
- A Back button in that menu returns to the popup at the folder you were in, with what you had typed
