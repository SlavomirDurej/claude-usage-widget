# Staged Changes

Changes accumulating here have already been merged into `develop`.
We keep track of these changes/fixes/features and when we have enough for a new release we decide on the next version number.

This file is tracked in the repo and visible to everyone.

---

## Branches Staged

| Branch | Description |
|--------|-------------|
| PR #143 (akarce) | Hide the session row for accounts without a 5-hour limit (Ultra) |

---

## Changes

### PR #143: fix/optional-session-limit (akarce)

**Hide the session row for accounts without a 5-hour limit**
claude.ai removed the 5-hour limit for Ultra (formerly Max 20x) accounts, whose usage response returns `five_hour: null` with no `session` entry in `limits[]`. The widget showed a permanent 0% Current Session with no reset time (issue #137). When `limits[]` is present and has no session entry, the widget now hides the session row (normal and compact), the Session graph line and the session tray icon, draws weekly across the whole taskbar icon, and skips local scheduled session starts. A cloud routine cannot check this, so settings shows a caption advising to turn it off.

**Testing**
The author tested from source on macOS arm64 against a live Ultra account. On Windows, `node --test` passed 36/36 (7 of them new in this PR). With a temporary local mock of the Ultra payload, the normal view, compact view, expand panels, graph, tray icon and taskbar icon (checked in the hover preview) behaved as expected. Hide/restore from the tray and the scheduled start caption were not checked on Windows.

**Still to verify before release**
That an idle 5-hour window on a non-Ultra account still includes a `session` entry in `limits[]`. If it does not, those accounts would lose the session row.

---

*Add new entries above this line as additional branches are staged.*
