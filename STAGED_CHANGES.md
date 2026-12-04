# Staged Changes

Changes accumulating here have already been merged into `develop`.
We keep track of these changes/fixes/features and when we have enough for a new release we decide on the next version number.

This file is tracked in the repo and visible to everyone.

---

## Branches Staged

| Branch | Description |
|--------|-------------|
| `fix/close-button-behavior` | Close button hides or minimizes when stats are enabled; new circle icon and matching tooltip (Discussion #139) |
| PR #143 (akarce) | Hide the session row for accounts without a 5-hour limit (Ultra) |
| `fix/empty-limits-session-row` | Keep the session row for new and free accounts that return an empty limits list |
| `fix/close-button-startup-icon` | Show the correct close button icon and tooltip at startup |
| `fix/tray-idle-logo` | Use the app logo for the idle tray icon on Windows |
| `feature/account-switcher` | Add and switch between multiple Claude accounts; simpler compact view header (Discussion #135) |

---

## Changes

### PR #143: fix/optional-session-limit (akarce)

**Hide the session row for accounts without a 5-hour limit**
claude.ai removed the 5-hour limit for Ultra (formerly Max 20x) accounts, whose usage response returns `five_hour: null` with no `session` entry in `limits[]`. The widget showed a permanent 0% Current Session with no reset time (issue #137, reported by foxonabox1). When `limits[]` is present and has no session entry, the widget now hides the session row (normal and compact), the Session graph line and the session tray icon, draws weekly across the whole taskbar icon, and skips local scheduled session starts. A cloud routine cannot check this, so settings shows a caption advising to turn it off.

**Testing**
The author tested from source on macOS arm64 against a live Ultra account. On Windows, `node --test` passed 36/36 (7 of them new in this PR). With a temporary local mock of the Ultra payload, the normal view, compact view, expand panels, graph, tray icon and taskbar icon (checked in the hover preview) behaved as expected. Hide/restore from the tray and the scheduled start caption were not checked on Windows.

**To watch during RC testing**
That an idle 5-hour window on a non-Ultra account still includes a `session` entry in `limits[]`. If it does not, those accounts would lose the session row.

---

### fix/close-button-behavior

**The widget's close button follows the stats settings (Discussion #139, requested by Lilb1tty)**
The close button had been changed to always quit. People missed the earlier convenience, so it again keeps the app running when a stats display needs it. With Show Tray Stats on (with or without Hide from Taskbar) it hides to the tray, provided a tray icon exists. With Show Taskbar Stats on (Windows) it minimizes, so the taskbar button stays. With neither on it quits. Alt+F4, the taskbar "Close window" command and the tray Exit item are unchanged. The rule lives in one place in `main.js` (`getCloseButtonAction`), which both the click and the button appearance use.

**Release note points**
- The button shows a circle instead of an X when it will hide or minimize.
- The tooltip reads "Hide to Tray", "Minimize" or "Exit Application" to match, and updates on Save.
- The red hover appears only when the button will quit. This also applies in the light theme, where the generic hover style had been overriding it.

**Testing**
Tested on Windows from source: the settings scenarios behaved as designed, with the X shown only when the stats and Hide from Taskbar options are all off.

**Release day**
README, CONTRIBUTING and QUICKSTART close button wording was updated in the RC documentation review.

---

### fix/empty-limits-session-row

**New and free accounts keep the session row**
A newly added free account showed only the weekly limit. Its captured usage response had `five_hour: null`, `seven_day: null` and an empty `limits` array, and the Ultra rule from PR #143 treated the missing `session` entry as "no 5-hour limit". The session row is now hidden only when `limits` lists a weekly limit and no session entry. The rule is changed in both `src/normalize-usage-limits.js` and its inline copy in `src/renderer/app.js`.

**Testing**
On Windows, `node --test` passed 37/37, including a new case for the empty list. Ultra detection is covered by the test fixture only.

---

### fix/close-button-startup-icon

**The close button shows the right icon from startup**
The circle icon and tooltip added by `fix/close-button-behavior` were only applied when settings were opened or saved, so after a restart the button showed an X even though clicking it still hid to the tray. The window now sets the icon and tooltip during startup.

**Testing**
Tested on Windows from source and accepted. `node --test` passed 37/37.

---

### fix/tray-idle-logo

**The idle tray icon on Windows is the app logo**
Before the first usage figures arrive, the Windows tray icons showed a white robot (`assets/tray-icon.png`). They now use the app logo (`assets/icon.ico`). The macOS and Linux idle icons already showed the logo.

**Testing**
Tested on Windows from source: the logo showed briefly at startup before the figures.

**Release day**
`assets/tray-icon.png` is no longer used by the app; CONTRIBUTING still lists it.

---

### feature/account-switcher

**Multiple Claude accounts in one widget (Discussion #135)**
A chevron beside the title opens an account bar. Its menu lists the accounts and offers Add, Rename and Remove. Each added account signs in to its own cookie storage, and the existing login becomes the first account without signing in again. With tray stats on, the tray right-click menu has an Account submenu and the tooltips name the active account. Running separate `--profile` instances works as before.

An account that is blocked or expired is marked "sign-in needed". Its saved login is kept and retried when you switch back, and the sign-in screen will not accept another listed account's login. A scheduled session start belongs to the account it was saved on.

**Release note points**
- Add and switch between accounts from the title bar or the tray menu.
- Compact view no longer shows the settings or refresh buttons. This applies to everyone, including single-account users.
- In compact view the account badge appears only with two or more accounts.
- An expired login in compact view now widens the window for the sign-in screen.
- The sign-in steps are readable in the light theme, and an empty usage graph says "No history yet".

**Testing**
Tested on Windows from source with two accounts: adding, switching, renaming, removing, full and compact views, the tray menu and tooltips, and restarts. Blocked-account behavior was tested with a temporary simulated block that was removed before commit. `node --test` passed 48/48.

Not tested on screen: refusing another account's login when signing back in (the duplicate check has a unit test), the warning about a cloud schedule when removing a blocked account, a real expired session, and macOS or Linux.

**Release day**
README needs a section on multiple accounts, and its compact view description and screenshots should be checked.

---

*Add new entries above this line as additional branches are staged.*
