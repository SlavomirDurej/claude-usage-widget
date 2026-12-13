# Contributing to Claude Usage Widget

Thank you for your interest in contributing! This guide will help you set up your development environment and understand the codebase.

## Development Setup

### Prerequisites
- Node.js 18+ ([Download](https://nodejs.org))
- npm (comes with Node.js)
- Git

### Getting Started

1. **Fork and clone the repository**
   ```bash
   git clone https://github.com/YOUR_USERNAME/claude-usage-widget.git
   cd claude-usage-widget
   ```

2. **Install dependencies**
   ```bash
   npm install
   ```

3. **Run in development mode**
   ```bash
   npm start
   ```
   This will:
   - Launch the widget with DevTools open
   - Enable hot-reload for debugging
   - Show console logs in terminal

### First Run Testing

1. Widget appears (frameless window)
2. Click "Login to Claude"
3. Browser window opens to claude.ai
4. Login with your credentials
5. Widget automatically captures session
6. Usage data displays

**Features to test:**
- Drag widget around screen
- Refresh button updates data
- Minimize tucks away (taskbar/tray icon stays visible as the way back in, unless "Hide from taskbar" is on)
- The title bar close button hides or minimizes when tray or taskbar stats are on, and quits otherwise; Alt+F4 and "Close window" always quit
- Right-click tray icon shows menu, "Exit" fully quits
- System tray usage indicators (dual icons on Windows; one combined icon on Linux/GNOME)
- Taskbar usage icon (Windows, opt-in — split session/weekly panels on the taskbar icon)
- Progress bars animate smoothly
- Timers count down correctly
- Organization selector (if you have Teams + Personal)
- Settings panel (thresholds, time format, theme)

## Project Structure

```
claude-usage-widget/
├── main.js                      # Electron main process
├── preload.js                   # IPC bridge (secure context)
├── package.json                 # Dependencies & build config
├── src/
│   ├── fetch-via-window.js      # Login flow handler
│   ├── normalize-usage-limits.js # Usage-percentage normalization
│   ├── detect-active-credit-spend.js # Forces meter to 100% on active credit spend
│   ├── domain-whitelist.js      # User-editable login-window domain allowlist
│   └── renderer/
│       ├── index.html           # Widget UI
│       ├── app.js               # Frontend logic
│       └── chart-setup.js       # Chart.js configuration
├── assets/
│   ├── icon.ico                 # Windows app icon
│   ├── icon.icns                # macOS app icon
│   ├── icon.png                 # Linux app icon
│   ├── tray-icon.png            # Windows/Linux tray icon
│   └── tray-icon-mac.png        # macOS tray icon (template)
└── .github/
    └── workflows/
        └── build.yml            # Automated builds
```

## Building

**Platform-specific builds:**
```bash
npm run build:win    # Windows installer + portable exe
npm run build:mac    # macOS DMG (requires macOS, signed builds need Apple Developer ID)
npm run build:linux  # Linux AppImage
npm run build        # All platforms (cross-compile where possible)
```

**Output locations:**
- Windows: `dist/Claude-Usage-Widget-{version}-win-Setup.exe` & `-portable.exe`
- macOS: `dist/Claude-Usage-Widget-{version}-macOS-{arch}.dmg`
- Linux: `dist/Claude-Usage-Widget-{version}-linux-{arch}.AppImage`

## Development Tips

### Enable/Disable DevTools
DevTools auto-open in development. To disable, edit `main.js`:
```javascript
if (process.env.NODE_ENV === 'development') {
  // Comment out this line:
  // mainWindow.webContents.openDevTools({ mode: 'detach' });
}
```

### Debug Authentication
Check terminal console for:
- Cookie capture events
- Organization ID extraction
- API responses
- Session key validation

### Test Organization Selector
The org selector only appears if you have multiple Claude organizations (Personal + Teams). To test:
1. Log in with a Teams account that also has Personal access
2. Open Settings (⚙️)
3. Organization dropdown should appear

### Test Tray Icons (Windows)
Tray stats feature shows dual icons with usage percentages:
- Left icon (blue): Weekly usage
- Right icon (purple): Session usage
- Red X appears at 99-100% usage

Force specific percentages in `main.js` for testing:
```javascript
const weeklyIcon = generatePercentageIcon(99, weeklyColor); // Test Red X
```

### Test Tray Icon (Linux/GNOME)
On GNOME (`XDG_CURRENT_DESKTOP` contains `GNOME`) there is only one tray icon (`SINGLE_TRAY_ICON` in `main.js`): a 46x16 image from `generateCombinedTrayIcon(sessionPercent, weeklyPercent, warnThreshold, dangerThreshold, weeklyOnly)`, session panel left, weekly panel right (same order as the Windows tray and taskbar icons), same threshold colors and 99%+ X. It lives in `weeklyTray`, the icon that always exists; for accounts without a 5-hour limit (`weeklyOnly`) the weekly panel fills the whole icon and the tooltip has no session line. Other Linux desktops keep the two Windows-style icons. Why: see the GNOME paragraph in the Issue #119 note below.

- Keep the image at least 1.5x wider than tall: GNOME's AppIndicator extension then draws it at its real pixel size. A narrower image gets squeezed into the square 16px icon slot.
- Electron writes tray images to `/tmp/org.chromium.Chromium.*/status_icon_N.png`, which is the file the extension actually loads; `file` on it confirms size and alpha.

### Test Taskbar Icon (Windows)
Opt-in feature (Settings → "Show taskbar stats", off by default). Single icon on the main window's own taskbar button (`mainWindow.setIcon()`) — no second window, no separate AppUserModelID. Split into left (session) and right (weekly) panels with a divider between them.

Force specific percentages for testing via `generateTaskbarIcon(sessionPercent, weeklyPercent, warnThreshold, dangerThreshold)`, same threshold-color/99%-X-glyph logic as the tray icons, drawn at full 128px so both panels stay legible after Windows downscales to real taskbar size.

Known gotchas if you're working in this area:
- Drawn at 128x128 deliberately — a tray-sized (20px) icon upscaled to taskbar size would be blurry; drawing large and letting Windows downscale keeps both panels legible across DPI settings.
- If Windows taskbar icons look stuck, wrong-sized, or a test window won't behave, a stale Explorer process from a prior bad state is a common cause — Task Manager → Windows Explorer → Restart before concluding it's a code bug.
- See the "Windows Taskbar/AppUserModelID Icon Corruption (general)" note further down if an icon refuses to update no matter what the code does.

### Mock API Response
For testing UI without live API calls, add to `fetchUsageData()` in `app.js`:
```javascript
const mockData = {
  five_hour: { utilization: 45.5, resets_at: "2025-12-13T20:00:00Z" },
  seven_day: { utilization: 78.2, resets_at: "2025-12-17T07:00:00Z" },
  seven_day_sonnet: { utilization: 12.5, resets_at: "2025-12-17T07:00:00Z" },
  extra_usage: { utilization: 5.0, max_messages: 1000, used_messages: 50 }
};
updateUI(mockData);
return;
```

### Change Update Frequency
Edit `app.js` (default: 5 minutes):
```javascript
const UPDATE_INTERVAL = 1 * 60 * 1000; // 1 minute for testing
```

## Code Style

- Use `const` and `let`, avoid `var`
- Semicolons required
- 2-space indentation
- Descriptive variable names
- Comments for non-obvious logic
- Error handling with try/catch

## Adding Features

### Example: Add a notification alert
```javascript
// In app.js, inside updateUI():
if (weeklyUtilization >= 90 && !alertShown) {
  new Notification('Claude Usage Alert', {
    body: `You're at ${Math.round(weeklyUtilization)}% of weekly limit!`
  });
  alertShown = true;
}
```

### Example: Add a keyboard shortcut
```javascript
// In main.js:
const { globalShortcut } = require('electron');

app.whenReady().then(() => {
  globalShortcut.register('CommandOrControl+Shift+C', () => {
    if (mainWindow) {
      mainWindow.isVisible() ? mainWindow.hide() : mainWindow.show();
    }
  });
});
```

## Testing

### Manual Testing Checklist
- [ ] Clean install on target OS
- [ ] Login flow works
- [ ] Domain whitelist CLI (`--whitelist-add`/`--whitelist-remove`/`--whitelist-list`) works and is global across profiles
- [ ] Both system tray icons show on Linux/Wayland, not just weekly (Issue #119)
- [ ] Data refreshes correctly
- [ ] Tray icons display properly
- [ ] Taskbar icon displays properly (Windows, if enabled)
- [ ] Close button hides/minimizes with tray or taskbar stats on and quits otherwise; Alt+F4 always quits; minimize keeps a tray/taskbar icon as the way back in
- [ ] Settings persist across restarts
- [ ] Logout clears session
- [ ] Auto-update check works
- [ ] Window position/size persists
- [ ] Compact mode works
- [ ] Usage graph displays
- [ ] Organization switching (if applicable)

### Platform-Specific Testing
- **Windows:** Test on Windows 10 and 11
- **macOS:** Test on Intel and Apple Silicon
- **Linux:** Test AppImage on Ubuntu, Fedora, Arch

## Debugging

### Console Logs
- **Main process:** Terminal where you ran `npm start`
- **Renderer process:** DevTools console (automatically opens in dev mode)

### Network Requests
DevTools → Network tab shows all API calls to Claude.ai

### Electron Storage
Check stored data:
```javascript
// In DevTools console:
await window.electronAPI.getCredentials()
```

## Common Issues

### White Screen on Launch
Usually caused by:
- JavaScript errors in `app.js` (check DevTools console)
- Missing file paths
- CSS not loading

### Login Window Not Capturing Session
Check `main.js` → `did-finish-load` event handler:
1. URL should contain 'chat' or 'new'
2. sessionKey cookie must be present
3. Organization ID extraction may fail on new account types

### Login Window Blocked by Domain Allowlist
`[Security] Blocked login navigation to untrusted domain: ...` in the console means the login window tried to navigate somewhere outside `LOGIN_ALLOWED_DOMAINS` (`main.js`) and `src/domain-whitelist.js`'s user-added entries. This is expected behavior for genuinely untrusted domains — but enterprise SSO (WorkOS, Okta, custom SAML/OIDC IdPs) legitimately redirects through domains that can't all be hardcoded in advance, since they're customer-specific.

Two things worth knowing while working in this area:
- **This is by design, additive-only, not a bug to "fix" by loosening the hardcoded list.** `LOGIN_ALLOWED_DOMAINS` should stay minimal and fixed; `--whitelist-add`/`--whitelist-remove`/`--whitelist-list` (see README's "Custom Login Domain Whitelist" section) is the intended escape hatch, self-serviceable by whoever hits it, without needing a code change per-organization's IdP.
- **SSO can involve more than one redirect hop.** A user whitelisting the broker's domain (e.g. `api.workos.com`) may still get blocked on the *next* hop, when the broker redirects to their own org's actual IdP. That's expected, not a bug in this feature — check the console for which domain got blocked and whitelist that one too. Don't assume one report of "still blocked after whitelisting X" means the whitelist mechanism itself failed; check whether it's actually a *different* domain being blocked now.

### API Returns 401 Unauthorized
Session expired. Test re-login flow from tray menu.

### Tray Icons Not Updating
- Check `updateTrayIcons()` is called after data fetch
- Verify `generatePercentageIcon()` returns valid NativeImage
- Windows: Icon cache may need refresh (restart Explorer)

### Second Tray Icon Missing on Linux (Issue #119)
Root-caused and fixed — see the full writeup in `STAGED_CHANGES.md` for how this was diagnosed. Summary for anyone hitting a related symptom:

- **Mechanism:** Electron's Linux tray backend only gives the *first* `Tray()` instance in a process real StatusNotifierItem (SNI) support (documented in [Electron's own Tray docs](https://www.electronjs.org/docs/latest/api/tray)); every subsequent instance falls back to the older `GtkStatusIcon` protocol, which has no working implementation under native Wayland.
- **Fix is a self-relaunch, not `app.commandLine.appendSwitch()`.** A first attempt used `appendSwitch('ozone-platform', 'x11')` as `main.js`'s first executable statement — technically the earliest point in JS, but Chromium's native Ozone/platform-backend selection happens in C++ *before* Electron hands control to this script, so the switch landed too late and produced a broken half-X11/half-Wayland hybrid (confirmed live: zero tray icons, `XGetWindowAttributes` failures — worse than the original bug). The shipped fix instead relaunches the process once with the flag baked into real `argv` (`app.relaunch({ args: ... .concat(['--ozone-platform=x11']) })` + `app.exit(0)`, guarded against looping by checking whether the flag is already present) — a genuine command-line argument present from process start, which Chromium's native layer does parse in time. **If you ever need to force an Ozone/platform-level Chromium flag from within Electron's JS layer again, assume `appendSwitch()` won't be early enough and reach for a relaunch instead** — this cost real debugging time once already.
- **If you're debugging something that looks similar but isn't fixed by this:** confirm you're actually testing on a *real* Linux/Wayland session, not X11 — the fix is gated to Wayland only (`process.env.XDG_SESSION_TYPE === 'wayland'`) and does nothing on X11, where this was never broken.
- **`busctl --user introspect org.kde.StatusNotifierWatcher /StatusNotifierWatcher | grep -i registered`** is the fastest way to check ground truth on KDE — shows exactly which items are actually registered on the bus, independent of whether anything visually renders in the tray.
- **Known gap, not yet fixed:** this was only verified against Electron 41.x (this app's current pinned range, `^41.10.1`). Ad hoc testing against Electron 43.4.1 showed the fix *not* working — zero tray items registered at all, worse than the original bug. **Do not bump the Electron dependency past 41.x without manually re-testing both system tray icons on a real Linux/Wayland session first** — this isn't caught by any automated check, and is exactly the kind of platform-specific regression that shipped unnoticed in v1.7.6 originally.
- **GNOME renders that fallback badly — hence the single combined icon there.** With the Xwayland relaunch, the second `Tray()` becomes a legacy XEmbed icon. KDE's xembed-sni-proxy shows it fine, but GNOME's AppIndicator extension scales and crops the XEmbed window into a zoomed-in, blurry square, and the size it picks changes between runs (16x16 and 32x32 seen). Confirmed on GNOME Shell 50.1 with a bare two-tray Electron 41 test app: only one SNI item registered, the second icon showed up as an X11 window in the panel, and creating it 1.5s later didn't help. So on GNOME the app creates one tray with both values (`SINGLE_TRAY_ICON` in `main.js`); everywhere else it keeps two. To check what a desktop actually shows: `gdbus call --session --dest org.kde.StatusNotifierWatcher --object-path /StatusNotifierWatcher --method org.freedesktop.DBus.Properties.Get org.kde.StatusNotifierWatcher RegisteredStatusNotifierItems` lists the real SNI items, and `xwininfo -root -tree | grep <app name>` shows XEmbed fallback windows (a small window with a top-bar y-coordinate is one).
- **General approach if this resurfaces differently:** a real Linux VM (not a hand-layered hybrid — install the actual matching desktop-environment spin ISO, e.g. Fedora's real KDE Plasma spin, not a generic edition with the desktop package bolted on afterward) plus manually bisecting the Electron dependency version (hold app code fixed, only change `package.json`'s `electron` version, `rm -rf node_modules package-lock.json && npm install` between each) is what actually found the previous root cause. Reading the code alone did not — the regression was in Electron's own Linux tray backend, not this app's code.

### Windows Taskbar/AppUserModelID Icon Corruption (general)
Not specific to any current feature — this can affect `mainWindow`'s own taskbar icon, since it carries an AUMID (`app.setAppUserModelId()`) regardless of any per-feature icon drawing.

- If icons look visually stuck or wrong-sized, restart Explorer before assuming it's a code issue.
- If a taskbar icon refuses to update no matter what the code does — `setIcon()` completes without throwing, but the taskbar button shows a stale or generic default icon regardless — and a reboot, `ie4uinit -ClearIconCache`, and Explorer restart *all* fail to fix it, the cause is likely stale Windows Shell state cached against that window's AppUserModelID specifically (Jump List "Automatic Destinations" data persists separately from the general icon cache and doesn't get cleared by any of the above). Confirm and fix in one step with `--reset-aumid` (see README's "Recovering a Stuck Taskbar Icon" section) — it saves a fresh, never-before-seen AUMID for the target profile; if the icon comes back clean on the next launch, that confirms the cause.
- **Confirmed working against a real corrupted install** (Aug 2026): a default-profile install stuck showing Windows' generic fallback icon — not just visually wrong-sized, but unresolvable — was fixed by `--reset-aumid` followed by a normal relaunch. Root cause of *why* an identity's Shell state gets into this state is still not confirmed (see caveat below), but the reset itself is now a proven fix for the symptom, not just a diagnostic theory.
- **Caveat, still open:** the app previously shipped a fix based on this theory (scoping the AUMID per `--profile`, and guarding a periodic `setAlwaysOnTop()` interval that was hammering the icon ~720x/hour). The same symptom recurred on a long-running profile with that fix in place, so what triggers the corruption in the first place is still not confirmed — only that resetting the identity resolves it once it's happened. Don't assume a specific trigger (the interval, taskbar-stats refreshes, uptime, etc.) without fresh evidence; `--reset-aumid` is the reliable fix regardless of which trigger turns out to be responsible.
- **Worth watching, not a new risk:** `mainWindow`'s AUMID was never removed — it's baseline app identity (Jump Lists, taskbar grouping), unrelated to any taskbar-stats feature and present whether or not taskbar stats are on. What *is* new is the taskbar-stats feature calling `mainWindow.setIcon()` on every usage refresh (default every 5 minutes) via `updateTaskbarIcon()` — far less frequent than the ~720x/hour interval that was hammering it before, and without the extra per-window AUMID (`win.setAppDetails()`) the two-window version added for its second window. If taskbar-icon corruption is reported again, check whether it correlates with taskbar stats being enabled before assuming it's unrelated — but don't conflate this with "AUMID usage was reintroduced," since it never left.

## Submitting Contributions

### Pull Request Process

1. **Create a feature branch**
   ```bash
   git checkout -b feature/your-feature-name
   ```

2. **Make your changes**
   - Follow code style guidelines
   - Test thoroughly on your platform
   - Update documentation if needed

3. **Commit with clear messages**
   ```bash
   git commit -m "feat: add keyboard shortcuts for show/hide"
   ```

4. **Push to your fork**
   ```bash
   git push origin feature/your-feature-name
   ```

5. **Open a Pull Request**
   - Describe what your PR does
   - Reference any related issues
   - Include screenshots/videos if UI changes
   - List platforms tested

### Commit Message Convention
- `feat:` New feature
- `fix:` Bug fix
- `docs:` Documentation changes
- `chore:` Maintenance tasks
- `refactor:` Code refactoring
- `test:` Adding tests

### What Gets Merged
We merge contributions via feature branches (not PRs directly). This means:
1. Your PR is reviewed and approved
2. Changes are incorporated into a feature branch with `Co-authored-by` credit
3. Feature branch is merged to `develop`
4. You're added to README Contributors section

This process ensures proper attribution while maintaining a clean git history.

## Release Process

For maintainers only. See `RELEASE_PROCESS.md` for details.

## Questions?

- Open a [Discussion](https://github.com/SlavomirDurej/claude-usage-widget/discussions)
- Check existing [Issues](https://github.com/SlavomirDurej/claude-usage-widget/issues)
- Review [Changelog](CHANGELOG.md) for recent changes

---

Thank you for contributing! 🚀
