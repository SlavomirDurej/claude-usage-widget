const { app, BrowserWindow, ipcMain, Tray, Menu, session, shell, Notification, safeStorage, nativeImage, screen, powerMonitor, dialog } = require('electron');

// Linux/Wayland: force Xwayland compat mode so the second system tray icon
// (weekly) renders — Electron only gives the *first* Tray() instance real
// StatusNotifierItem support; later ones fall back to GtkStatusIcon, which
// doesn't work under native Wayland (Issue #119). GNOME uses a single
// combined tray icon instead (see SINGLE_TRAY_ICON), but the relaunch still
// covers the two-icon tray on KDE and other desktops. Done via a one-time
// self-relaunch with a real argv flag, not app.commandLine.appendSwitch()
// — Chromium picks its Ozone backend before appendSwitch() would take
// effect. Linux/Wayland only; X11, Windows, and macOS are untouched.
relaunchUnderXwaylandIfNeeded();

function relaunchUnderXwaylandIfNeeded() {
  const flag = '--ozone-platform=x11';
  if (process.platform !== 'linux' || process.env.XDG_SESSION_TYPE !== 'wayland' || process.argv.includes(flag)) {
    return;
  }

  const relaunchArgs = process.argv.slice(1).concat([flag]);

  if (process.env.APPIMAGE) {
    // app.relaunch() can't be used here: it spawns an intermediate
    // "relauncher" helper off the *current* (mounted) binary, which blocks
    // waiting for this process to exit — but this process exiting is what
    // unmounts the binary the helper is still running from, killing it
    // before it ever launches the real target. Spawning process.env.APPIMAGE
    // (the original .appimage file) ourselves sidesteps that entirely; it
    // gets its own independent mount. Trade-off: this process's own AppImage
    // mount can't fully unmount until the relaunched instance exits (it
    // inherits a few fds into it), so a harmless idle process+mount lingers
    // for the session's lifetime and cleans up on quit.
    const { spawn } = require('child_process');
    const child = spawn(process.env.APPIMAGE, relaunchArgs, { detached: true, stdio: 'ignore' });
    child.once('spawn', () => {
      child.unref();
      app.exit(0);
    });
    child.once('error', () => app.exit(0));
  } else {
    app.relaunch({ args: relaunchArgs });
    app.exit(0);
  }
}

const path = require('path');
const https = require('https');
const Store = require('electron-store');
const { fetchViaWindow, fetchMultipleViaWindow } = require('./src/fetch-via-window');
const { normalizeUsageLimits, isSessionLimitRemoved } = require('./src/normalize-usage-limits');
const { recoverBounds, clearsVisibilityThreshold } = require('./src/window-bounds');
const { detectActiveCreditSpend } = require('./src/detect-active-credit-spend');

const { createAccounts, initials, defaultName } = require('./src/accounts');
const { SessionStarter } = require('./src/session-starter');
const { SessionStarterAPI } = require('./src/session-starter-api');
const { sessionStarterRequest } = require('./src/session-starter-request');

const GITHUB_OWNER = 'SlavomirDurej';
const GITHUB_REPO = 'claude-usage-widget';

// Security: restrict login-window navigation to trusted domains only. Fixed,
// not user-editable — see src/domain-whitelist.js for the additive user layer
// on top of this (--whitelist-add/--whitelist-remove/--whitelist-list).
const LOGIN_ALLOWED_DOMAINS = [
  'claude.ai',
  'accounts.google.com',
  'appleid.apple.com',
  'login.microsoftonline.com'
];

// Google sign-in hops through the account's country domain mid-flow
// (accounts.google.co.kr/accounts/SetSID for a Korean account), so
// accounts.google.com alone closes the sign-in halfway. Exactly accounts.google
// plus one country suffix: .com, .de, .co.kr, .com.au — nothing longer.
const GOOGLE_ACCOUNTS_HOST = /^accounts\.google\.(com|[a-z]{2}|co\.[a-z]{2}|com\.[a-z]{2})$/;

// Profile isolation: --profile=<name> launches a fully separate instance with its own
// session, cookies, and settings. Must be set before anything reads app.getPath('userData').
const fs = require('fs');
const os = require('os');
const logger = require('./src/logger');
const {
  loadWhitelist,
  saveWhitelist,
  normalizeEntry,
  isCoveredByHardcoded,
  isHostnameAllowed,
  getWhitelistPath
} = require('./src/domain-whitelist');

// Captured before any --profile remapping below — the domain whitelist is a
// machine-level trust decision, not account data, so it lives in one place
// shared by every --profile instance rather than being duplicated per profile.
const baseUserDataPath = app.getPath('userData');

// Computed early (only depends on argv/env) so it's available to logger.init()
// below, before Store or anything else in the startup sequence exists.
// NOTE: the flag is --debug-log, not --debug — Electron/Node intercept --debug
// as a reserved legacy Node debugger switch (node --debug) and hard-reject it
// before argv ever reaches this file, regardless of what our code checks for.
const DEBUG = process.env.DEBUG_LOG === '1' || process.argv.includes('--debug-log');

const profileArg = process.argv.find(a => a.startsWith('--profile='));
let profileName = null;
if (profileArg) {
  profileName = profileArg.split('=')[1].replace(/[^a-zA-Z0-9_-]/g, '_');
  const profilePath = path.join(app.getPath('userData'), 'profiles', profileName);
  app.setPath('userData', profilePath);
  // Always logged (not gated behind DEBUG_LOG) so multi-instance bug reports can be
  // triaged from terminal output alone: confirms which profile resolved to which
  // userData root, distinguishing profile-folder isolation from org-ID isolation.
  console.log(`[Profile] Using profile "${profileName}" -> userData: ${profilePath}`);
}

// --whitelist-add / --whitelist-remove / --whitelist-list: manage the user's
// domain whitelist and exit immediately, without starting the app. Global —
// operates on baseUserDataPath regardless of any --profile also passed, since
// the whitelist is shared by every profile (see domain-whitelist.js header).
// Additive only: cannot remove or override LOGIN_ALLOWED_DOMAINS, only add to it.
{
  const addArg = process.argv.find(a => a.startsWith('--whitelist-add='));
  const removeArg = process.argv.find(a => a.startsWith('--whitelist-remove='));
  const listRequested = process.argv.includes('--whitelist-list');

  if (addArg || removeArg || listRequested) {
    const whitelistPath = getWhitelistPath(baseUserDataPath);

    if (addArg) {
      const rawValue = addArg.split('=').slice(1).join('=');
      const result = normalizeEntry(rawValue);
      if (!result.ok) {
        console.error(`[Whitelist] Not added: ${result.reason}`);
        app.exit(1);
        return;
      }
      const bareForCoverageCheck = result.value.startsWith('*.') ? result.value.slice(2) : result.value;
      if (isCoveredByHardcoded(bareForCoverageCheck, LOGIN_ALLOWED_DOMAINS)) {
        console.log(`[Whitelist] "${result.value}" is already trusted by default (${LOGIN_ALLOWED_DOMAINS.join(', ')}) — no need to add it.`);
        app.exit(0);
        return;
      }
      const entries = loadWhitelist(baseUserDataPath);
      if (entries.includes(result.value)) {
        console.log(`[Whitelist] "${result.value}" is already on the whitelist.`);
        app.exit(0);
        return;
      }
      entries.push(result.value);
      entries.sort();
      saveWhitelist(baseUserDataPath, entries);
      console.log(`[Whitelist] Added "${result.value}". Takes effect the next time a login window is opened. Saved to: ${whitelistPath}`);
      app.exit(0);
      return;
    }

    if (removeArg) {
      const rawValue = removeArg.split('=').slice(1).join('=').trim().toLowerCase();
      const entries = loadWhitelist(baseUserDataPath);
      const index = entries.indexOf(rawValue);
      if (index === -1) {
        console.log(`[Whitelist] "${rawValue}" was not found on the whitelist. Use --whitelist-list to see current entries — note that removal requires an exact match, including a leading "*." if the entry has one.`);
        app.exit(1);
        return;
      }
      entries.splice(index, 1);
      saveWhitelist(baseUserDataPath, entries);
      console.log(`[Whitelist] Removed "${rawValue}".`);
      app.exit(0);
      return;
    }

    if (listRequested) {
      const entries = loadWhitelist(baseUserDataPath);
      console.log(`[Whitelist] Always trusted (built-in, not editable): ${LOGIN_ALLOWED_DOMAINS.join(', ')}`);
      if (entries.length === 0) {
        console.log('[Whitelist] No user-added domains yet. Add one with --whitelist-add=<domain>, e.g. --whitelist-add=api.workos.com or --whitelist-add=*.workos.com');
      } else {
        console.log(`[Whitelist] User-added (${whitelistPath}):`);
        entries.forEach((entry) => console.log(`  ${entry}`));
      }
      app.exit(0);
      return;
    }
  }
}

// --reset-aumid: generate a new AppUserModelID for this profile and exit immediately,
// without starting the app. The next normal launch of this profile picks it up from
// aumid-override.json (checked below, before app.setAppUserModelId()). Self-serve
// recovery for Windows Shell state stuck against the current AUMID — see the
// "Windows Taskbar/AppUserModelID Icon Corruption" note in CONTRIBUTING.md — without
// needing a new --profile or a code release. Combine with --profile=<name> to target
// a specific profile; omitting --profile resets the default profile.
if (process.argv.includes('--reset-aumid')) {
  if (process.platform !== 'win32') {
    console.log('[Reset AUMID] AppUserModelID is a Windows-only concept — nothing to reset on this platform.');
    app.exit(0);
    return;
  }
  const overridePath = path.join(app.getPath('userData'), 'aumid-override.json');
  const newAumid = `com.claudeusage.widget${profileName ? `.profile-${profileName}` : ''}.reset-${Date.now()}`;
  try {
    fs.mkdirSync(path.dirname(overridePath), { recursive: true });
    fs.writeFileSync(overridePath, JSON.stringify({ aumid: newAumid }, null, 2), 'utf-8');
    console.log(`[Reset AUMID] New AppUserModelID saved for ${profileName ? `profile "${profileName}"` : 'the default profile'}: ${newAumid}`);
    console.log('[Reset AUMID] Takes effect on the next normal launch. Any taskbar pin made before this reset will need to be re-pinned afterward.');
    app.exit(0);
    return;
  } catch (err) {
    console.error('[Reset AUMID] Failed to write override:', err.message);
    app.exit(1);
    return;
  }
}

// Required for Windows taskbar features (notifications, Jump List tasks) to register
// reliably under one stable identity — without this, dev (npm start) and packaged
// builds show up as generic "Electron" and custom Jump List tasks may not appear.
// Matches package.json build.appId so dev and packaged runs share the same identity.
// Profile-scoped (not the same identity for every --profile instance): two profiles
// sharing one AUMID would have their taskbar buttons grouped by Windows into one
// entry. This suffix is stable per profile name, not regenerated per launch —
// each profile just gets its own permanent, separate identity, unless overridden
// by a prior --reset-aumid run (see above).
// Hoisted so it's available to the startup log line below, regardless of platform.
let aumidForLog = 'n/a (non-Windows)';

if (process.platform === 'win32') {
  let aumid = profileName
    ? `com.claudeusage.widget.profile-${profileName}`
    : 'com.claudeusage.widget';

  const overridePath = path.join(app.getPath('userData'), 'aumid-override.json');
  try {
    if (fs.existsSync(overridePath)) {
      const override = JSON.parse(fs.readFileSync(overridePath, 'utf-8'));
      if (override && typeof override.aumid === 'string' && override.aumid.trim()) {
        aumid = override.aumid.trim();
      }
    }
  } catch (err) {
    // Corrupt or unreadable override file — fall back to the default identity
    // rather than failing startup over a recovery file that itself needs recovery.
    console.error('[AUMID] Failed to read aumid-override.json, using default identity:', err.message);
  }

  // Always logged (not gated behind DEBUG_LOG), same reasoning as the [Profile] line
  // above — lets a reset be confirmed, or a corruption report be triaged, from
  // terminal output alone.
  console.log(`[AUMID] Using AppUserModelID: ${aumid}`);

  app.setAppUserModelId(aumid);
  aumidForLog = aumid;
}

// Baseline lifecycle logging starts here - identity (profile, userData path,
// AUMID) is fully resolved at this point. Always on; verbosity beyond this
// startup line is gated by DEBUG (see logger.debugLog / debugLog()).
logger.init(app.getPath('userData'), { debug: DEBUG });
logger.log(`App start - profile: ${profileName || 'default'}, userData: ${app.getPath('userData')}, AUMID: ${aumidForLog}, debug: ${DEBUG}`);

// Migration: Handle old encrypted config files from v1.7.0 and earlier
// Must happen BEFORE creating Store instance to prevent parse errors.
// Skipped for profile instances — they are always fresh installs.
if (!profileArg) {
  let configPath;
  if (process.platform === 'darwin') {
    configPath = path.join(os.homedir(), 'Library', 'Application Support', 'claude-usage-widget', 'config.json');
  } else if (process.platform === 'win32') {
    configPath = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'claude-usage-widget', 'config.json');
  } else {
    // Linux
    configPath = path.join(os.homedir(), '.config', 'claude-usage-widget', 'config.json');
  }

  try {
    if (fs.existsSync(configPath)) {
      const rawData = fs.readFileSync(configPath, 'utf-8');
      // Check if file looks encrypted (contains non-JSON garbage or doesn't start with {)
      if (rawData.includes('\u0000') || !rawData.trim().startsWith('{')) {
        console.log('[Migration] Detected old encrypted config from v1.7.0, deleting for fresh start');
        fs.unlinkSync(configPath);
      }
    }
  } catch (err) {
    console.error('[Migration] Error checking config file:', err.message);
    // If we can't read it, try to delete it
    try {
      if (fs.existsSync(configPath)) fs.unlinkSync(configPath);
    } catch {}
  }
}

// Non-sensitive settings storage (no encryption needed)
const store = new Store();

// Debug mode: set DEBUG_LOG=1 env var or pass --debug-log flag to see verbose logs.
// Regular users will only see critical errors in the console. DEBUG itself is
// computed earlier (before logger.init()) - see the comment near baseUserDataPath.
function debugLog(...args) {
  if (DEBUG) console.log('[Debug]', ...args);
  logger.debugLog(args.map(String).join(' '));
}

const CHROME_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

let mainWindow = null;
let sessionTray = null;  // Tray icon for Session usage (never created on GNOME)
let weeklyTray = null;   // Tray icon for Weekly usage (on GNOME: the single combined icon)

// Electron on Linux registers only the first Tray of a process as a
// StatusNotifierItem (AppIndicator). Any further Tray falls back to a legacy
// XEmbed icon (see Issue #119 and the Xwayland relaunch at the top of this
// file). KDE's xembed-sni-proxy renders that fallback fine, but GNOME's
// AppIndicator extension scales/crops the XEmbed window into a zoomed-in,
// blurry square whose size changes between runs. So GNOME gets one wide icon
// with both percentages instead, kept in weeklyTray (the icon that always
// exists, also for accounts without a 5-hour limit). Other desktops keep two
// icons: their trays may shrink a wide icon into a square slot.
const SINGLE_TRAY_ICON = process.platform === 'linux'
  && (process.env.XDG_CURRENT_DESKTOP || '').split(':').some((d) => d.toUpperCase() === 'GNOME');

// Set on 'before-quit', which fires before any window's 'close' event on
// every genuine quit path (Exit menu item, Cmd+Q, OS shutdown). Without
// this, app.quit() can't be told apart from a user clicking the close
// button to just minimize -- both arrive as the same window 'close' event.
let isQuitting = false;

const accounts = createAccounts({ store });

const sessionStarter = new SessionStarter({
  store,
  // Schedule requests use the active account's cookie jar.
  api: new SessionStarterAPI((org, endpoint, method, body, stream) =>
    sessionStarterRequest(org, endpoint, method, body, stream, accounts.activePartition())),
  getOrganization: () => store.get('organizationId'),
  onChange: snapshot => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('session-starter-status', snapshot);
  },
  onUsage: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('refresh-usage');
  }
});

// Single source of truth for "is there a recovery surface to bring the
// window back via". Hiding/minimizing-to-tray is only ever safe when this
// is true; otherwise it must behave like a normal close/minimize so the
// taskbar (or the act of relaunching) can still reach it.
function hasTrayIcon() {
  return (sessionTray && !sessionTray.isDestroyed()) || (weeklyTray && !weeklyTray.isDestroyed());
}

const WIDGET_WIDTH = process.platform === 'darwin' ? 590 : 560;
const WIDGET_HEIGHT = 155;
const COMPACT_WIDTH = 290;
const COMPACT_HEIGHT = 105;
const COMPACT_ROW_HEIGHT = 28; // extra height per optional row (Fable, Spend)
const COMPACT_CHEVRON_HEIGHT = 15; // the always-visible spend toggle chevron
const COMPACT_BANNER_HEIGHT = 28; // matches BANNER_HEIGHT in the renderer's resizeWidget()
const HISTORY_RETENTION_DAYS = 8;

// Compact mode always shows Session + Weekly plus the spend chevron; grows by
// one row when the account has a scoped Fable weekly limit
// (data.seven_day_fable, populated by normalize-usage-limits.js), by another
// when the user has toggled the spend row open (settings.compactSpendOpen),
// and by the banner height when an update is available (updateBannerVisible,
// set by the check-for-update handler below — compact mode has no separate
// update-check path of its own, it shares this one). Shrinks by one row when
// the account has no 5-hour session limit (Ultra) — the renderer hides the
// compact Session row in that case.
function getCompactHeight() {
  const data = store.get('latestUsageData');
  let height = COMPACT_HEIGHT + COMPACT_CHEVRON_HEIGHT;
  if (isSessionLimitRemoved(data)) height -= COMPACT_ROW_HEIGHT;
  if (data?.seven_day_fable) height += COMPACT_ROW_HEIGHT;
  if (store.get('settings.compactSpendOpen', false)) height += COMPACT_ROW_HEIGHT;
  if (store.get('updateBannerVisible', false)) height += COMPACT_BANNER_HEIGHT;
  return height;
}
const CHART_DAYS = 7;
const MAX_HISTORY_SAMPLES = 10000; // Cap total samples to prevent unbounded growth

function storeUsageHistory(data) {
  // Skip write if the session is invalid — a live session always has resets_at timestamps.
  // Absent timestamps mean the API returned empty/zeroed data (dead session, removed device, etc.)
  if (!data.five_hour?.resets_at && !data.seven_day?.resets_at) {
    debugLog('[History] Skipping write — no reset timestamps, likely invalid session data');
    return;
  }

  const organizationId = store.get('organizationId');
  const historyKey = organizationId ? `usageHistory_${organizationId}` : 'usageHistory';

  const timestamp = Date.now();
  let history = store.get(historyKey, []);

  history.push({
    timestamp,
    session: data.five_hour?.utilization || 0,
    weekly: data.seven_day?.utilization || 0,
    sonnet: data.seven_day_sonnet?.utilization || 0,
    opus: data.seven_day_opus?.utilization || 0,
    fable: data.seven_day_fable?.utilization || 0, // requires feature/fable-usage (normalize-usage-limits.js)
    cowork: data.seven_day_cowork?.utilization || 0,
    design: data.seven_day_omelette?.utilization || 0,
    oauthApps: data.seven_day_oauth_apps?.utilization || 0,
    extraUsage: data.extra_usage?.utilization || 0
  });

  // Rotation: apply both time-based and count-based limits
  const cutoff = timestamp - (HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  history = history.filter((entry) => entry.timestamp > cutoff);

  if (history.length > MAX_HISTORY_SAMPLES) {
    history = history.slice(history.length - MAX_HISTORY_SAMPLES);
  }

  store.set(historyKey, history);
}

// Migrate legacy single-key history to the per-org namespaced key at startup,
// so get-usage-history reads from the right place before any fetch has run.
function migrateUsageHistoryKey() {
  const organizationId = store.get('organizationId');
  if (!organizationId) return;
  const historyKey = `usageHistory_${organizationId}`;
  if (store.has(historyKey)) return;
  const legacy = store.get('usageHistory', []);
  if (legacy.length > 0) {
    store.set(historyKey, legacy);
    store.delete('usageHistory');
    debugLog('[History] Migrated legacy usageHistory →', historyKey);
  }
}

// Prune all per-org history keys at startup. Trims entries older than the retention
// window and deletes the key entirely if nothing remains — cleans up abandoned accounts.
function pruneStaleHistoryKeys() {
  const cutoff = Date.now() - (HISTORY_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const allKeys = Object.keys(store.store);
  for (const key of allKeys) {
    if (!key.startsWith('usageHistory_') && key !== 'usageHistory') continue;
    const history = store.get(key, []);
    const fresh = history.filter((entry) => entry.timestamp > cutoff);
    if (fresh.length === 0) {
      store.delete(key);
      debugLog('[History] Deleted stale key:', key);
    } else if (fresh.length < history.length) {
      store.set(key, fresh);
      debugLog('[History] Pruned', history.length - fresh.length, 'old entries from', key);
    }
  }
}

// Set session-level User-Agent to avoid Electron detection
app.on('ready', () => {
  session.defaultSession.setUserAgent(CHROME_USER_AGENT);
});

// Per-account partitions are created on demand and need the same User-Agent.
app.on('session-created', (ses) => ses.setUserAgent(CHROME_USER_AGENT));

// The Electron session (cookie jar) for a partition; null is the default one.
function sessionForPartition(partition) {
  return partition ? session.fromPartition(partition) : session.defaultSession;
}

// Remove all Claude.ai cookies and cached data from one cookie jar, so
// nothing lingers on shared machines.
async function clearClaudeSession(ses) {
  const cookies = await ses.cookies.get({ url: 'https://claude.ai' });
  for (const cookie of cookies) {
    await ses.cookies.remove('https://claude.ai', cookie.name);
  }
  await ses.clearStorageData({
    storages: ['localstorage', 'sessionstorage', 'cachestorage'],
    origin: 'https://claude.ai'
  });
}

// Set sessionKey as a cookie in Electron's session
async function setSessionCookie(sessionKey, partition = accounts.activePartition()) {
  await sessionForPartition(partition).cookies.set({
    url: 'https://claude.ai',
    name: 'sessionKey',
    value: sessionKey,
    domain: '.claude.ai',
    path: '/',
    secure: true,
    httpOnly: true
  });
  debugLog('sessionKey cookie set in Electron session');
}

// Displays ordered primary-first — recoverBounds treats the first entry as
// the primary for its recenter fallback.
function orderedDisplays() {
  const primary = screen.getPrimaryDisplay();
  return [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)];
}

// True only if the window is actually shown AND within some display's bounds.
// Electron's isVisible() alone is true even when the window is fully
// off-screen, which previously made the tray click-to-hide toggle treat an
// invisible-to-the-user off-screen window as "currently shown."
function isMainWindowShownOnScreen() {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (!mainWindow.isVisible() || mainWindow.isMinimized()) return false;
  // Same 80x32 threshold recoverBounds uses, so the tray toggle and every
  // recovery path agree on what "shown" means — an any-pixel-overlap check
  // here called a sliver-visible window "shown" and hid it on tray click.
  const bounds = mainWindow.getBounds();
  return orderedDisplays().some((display) =>
    clearsVisibilityThreshold(bounds, display.workArea || display.bounds, 80, 32));
}

// Captures whether the window is hidden, OS-minimized, or normally shown
// right before the app actually exits, so the next launch can restore that
// same state instead of always starting fully visible. Stored outside the
// settings.* namespace since this isn't a user preference — it's internal
// runtime state, same category as updateBannerVisible.
//
// There is no single quit path to hook this into: the X-close handler,
// the tray "Exit" menu item, and a genuine app.quit() (OS shutdown/logoff)
// each force-destroy independently by design (see the comments on each).
// This function is called from the top of the two that need it explicitly;
// the X-close path only ever fires while the window is visible in the
// first place, so it always captures 'normal' regardless.
function captureWindowVisibilityOnExit() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  let state = 'normal';
  // isMinimized() must be checked before isVisible() - on Windows, a
  // minimized window reports isVisible() === false too (confirmed via
  // debug log: isVisible=false, isMinimized=true simultaneously), so
  // checking isVisible() first misclassified every minimized exit as
  // 'hidden' instead of 'minimized'.
  if (mainWindow.isMinimized()) {
    state = 'minimized';
  } else if (!mainWindow.isVisible()) {
    state = 'hidden';
  }
  logger.debugLog(`Capturing exit visibility: isVisible=${mainWindow.isVisible()}, isMinimized=${mainWindow.isMinimized()} -> ${state}`);
  store.set('state.windowVisibilityOnExit', state);
}

// Implicit/automatic triggers (tray left-click, taskbar left-click/restore,
// app activate, "Show Widget" menu item). Re-validates the window's current
// position against connected displays first and only moves it if it's
// actually off-screen — a valid custom position is left untouched. This is
// the single recovery path for the whole app; any future trigger that brings
// the window forward should route through here too.
function showMainWindowSmart() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
    return;
  }
  const bounds = mainWindow.getBounds();
  const recovered = recoverBounds(bounds, orderedDisplays(), {
    fallbackWidth: WIDGET_WIDTH,
    fallbackHeight: WIDGET_HEIGHT
  });
  if (recovered.x !== bounds.x || recovered.y !== bounds.y
      || recovered.width !== bounds.width || recovered.height !== bounds.height) {
    debugLog('[Window] Recovering window from', bounds, 'to', recovered);
    mainWindow.setBounds(recovered);
    store.set('windowPosition', { x: recovered.x, y: recovered.y });
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow() {
  let savedPosition = store.get('windowPosition');
  if (savedPosition) {
    const recovered = recoverBounds(
      { x: savedPosition.x, y: savedPosition.y, width: WIDGET_WIDTH, height: WIDGET_HEIGHT },
      orderedDisplays(),
      { fallbackWidth: WIDGET_WIDTH, fallbackHeight: WIDGET_HEIGHT }
    );
    if (recovered.x !== savedPosition.x || recovered.y !== savedPosition.y) {
      debugLog('[Window] Saved position', savedPosition, 'recovered to', recovered);
    }
    savedPosition = { x: recovered.x, y: recovered.y };
  }
  const windowOptions = {
    width: WIDGET_WIDTH,
    height: WIDGET_HEIGHT,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: false,
    // Startup visibility is decided explicitly after the window and tray
    // exist (see the whenReady sequence) rather than shown automatically -
    // that's what makes restoring the hidden/minimized/normal state from
    // the last exit possible.
    show: false,
    icon: path.join(__dirname, process.platform === 'darwin' ? 'assets/icon.icns' : process.platform === 'linux' ? 'assets/logo.png' : 'assets/icon.ico'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js')
    }
  };

  if (savedPosition) {
    windowOptions.x = savedPosition.x;
    windowOptions.y = savedPosition.y;
  }

  mainWindow = new BrowserWindow(windowOptions);
  mainWindow.loadFile('src/renderer/index.html');

  let positionSaveTimer = null;
  mainWindow.on('move', () => {
    if (positionSaveTimer) clearTimeout(positionSaveTimer);
    positionSaveTimer = setTimeout(() => {
      // The window can be destroyed between the move and this debounce
      // firing (close/quit within 300ms of a drag) — getBounds on a
      // destroyed window throws. The sibling 'resize' handler already
      // guards; 'move' was missed.
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const position = mainWindow.getBounds();
      store.set('windowPosition', { x: position.x, y: position.y });
    }, 300);
  });

  // A window close signal (Alt+F4, or "Close window" from the taskbar button's
  // right-click menu) always quits the app outright. The widget's own × button
  // only reaches here when getCloseButtonAction() says it should quit.
  mainWindow.on('close', (event) => {
    captureWindowVisibilityOnExit();
    if (isQuitting) return;
    event.preventDefault();
    isQuitting = true;
    destroyTrayIcons();
    mainWindow.destroy();
    app.exit(0);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Taskbar left-click restore (Windows) lands here. Re-validate position —
  // covers the case where the window was minimized before a monitor change
  // and is now restoring to coordinates that no longer exist.
  mainWindow.on('restore', () => {
    logger.debugLog('mainWindow restore event fired');
    showMainWindowSmart();
  });

  // Taskbar left-click on an off-screen-but-not-minimized window fires
  // 'focus' without ever firing 'restore' (Electron's isVisible() is true
  // even when fully off-screen, so the window was never "minimized" in the
  // first place). This is what makes the very first click self-correct
  // instead of needing a focus -> minimize -> restore cycle first. Cheap
  // check, only acts when actually off-screen, so no effect on normal use.
  mainWindow.on('focus', () => {
    logger.debugLog('mainWindow focus event fired');
    showMainWindowSmart();
  });

  if (process.env.NODE_ENV === 'development') {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }
}

/**
 * Determine background color based on thresholds
 */
function getBackgroundColor(percent, isSession, warnThreshold, dangerThreshold) {
  if (percent >= dangerThreshold) {
    // Red #ef4444
    return { r: 239, g: 68, b: 68 };
  } else if (percent >= warnThreshold) {
    // Amber/Orange #f59e0b
    return { r: 245, g: 158, b: 11 };
  } else {
    // Default colors
    if (isSession) {
      // Purple #8b5cf6
      return { r: 139, g: 92, b: 246 };
    } else {
      // Blue #3b82f6
      return { r: 59, g: 130, b: 246 };
    }
  }
}

/**
 * Bold 8x11 bitmap font for numbers 0-9 (2-pixel strokes for bold look)
 * Each number is represented as an array of 11 rows, each row is 8 bits
 */
const BITMAP_FONT = {
  '0': [
    0b00111100,
    0b01111110,
    0b11100111,
    0b11000011,
    0b11000011,
    0b11000011,
    0b11000011,
    0b11000011,
    0b11100111,
    0b01111110,
    0b00111100
  ],
  '1': [
    0b00011000,
    0b00111000,
    0b01111000,
    0b00011000,
    0b00011000,
    0b00011000,
    0b00011000,
    0b00011000,
    0b00011000,
    0b01111110,
    0b01111110
  ],
  '2': [
    0b00111100,
    0b01111110,
    0b11100111,
    0b00000011,
    0b00000110,
    0b00011100,
    0b00111000,
    0b01110000,
    0b11100000,
    0b11111111,
    0b11111111
  ],
  '3': [
    0b00111100,
    0b01111110,
    0b11100111,
    0b00000011,
    0b00000110,
    0b00111100,
    0b00000110,
    0b00000011,
    0b11100111,
    0b01111110,
    0b00111100
  ],
  '4': [
    0b00000110,
    0b00001110,
    0b00011110,
    0b00110110,
    0b01100110,
    0b11111111,
    0b11111111,
    0b00000110,
    0b00000110,
    0b00000110,
    0b00000110
  ],
  '5': [
    0b11111111,
    0b11111111,
    0b11000000,
    0b11000000,
    0b11111100,
    0b00000110,
    0b00000011,
    0b00000011,
    0b11100111,
    0b01111110,
    0b00111100
  ],
  '6': [
    0b00111100,
    0b01111110,
    0b11100000,
    0b11000000,
    0b11111100,
    0b11100110,
    0b11000011,
    0b11000011,
    0b11100111,
    0b01111110,
    0b00111100
  ],
  '7': [
    0b11111111,
    0b11111111,
    0b00000011,
    0b00000110,
    0b00001100,
    0b00011000,
    0b00110000,
    0b00110000,
    0b01100000,
    0b01100000,
    0b01100000
  ],
  '8': [
    0b00111100,
    0b01111110,
    0b11100111,
    0b11000011,
    0b01111110,
    0b00111100,
    0b01111110,
    0b11000011,
    0b11100111,
    0b01111110,
    0b00111100
  ],
  '9': [
    0b00111100,
    0b01111110,
    0b11100111,
    0b11000011,
    0b11000011,
    0b01111111,
    0b00111111,
    0b00000011,
    0b00000111,
    0b01111110,
    0b00111100
  ]
};

/**
 * Narrow 6x11 bitmap font for 3-digit numbers (100%)
 * Bold version to match
 */
const BITMAP_FONT_NARROW = {
  '0': [
    0b011110,
    0b111111,
    0b110011,
    0b110011,
    0b110011,
    0b110011,
    0b110011,
    0b110011,
    0b110011,
    0b111111,
    0b011110
  ],
  '1': [
    0b001100,
    0b011100,
    0b111100,
    0b001100,
    0b001100,
    0b001100,
    0b001100,
    0b001100,
    0b001100,
    0b111111,
    0b111111
  ]
};

/**
 * Draw a crisp bitmap character at position (x, y) in the buffer
 */
function drawChar(buffer, width, height, char, x, y, color, useNarrow = false) {
  const bitmap = useNarrow ? BITMAP_FONT_NARROW[char] : BITMAP_FONT[char];
  if (!bitmap) return useNarrow ? 6 : 8;
  
  const charWidth = useNarrow ? 6 : 8;
  const charHeight = 11;
  const maxCol = useNarrow ? 5 : 7;
  
  for (let row = 0; row < charHeight; row++) {
    for (let col = 0; col < charWidth; col++) {
      if (bitmap[row] & (1 << (maxCol - col))) {
        const px = x + col;
        const py = y + row;
        if (px >= 0 && px < width && py >= 0 && py < height) {
          const offset = (py * width + px) * 4;
          buffer[offset] = color.b;
          buffer[offset + 1] = color.g;
          buffer[offset + 2] = color.r;
          buffer[offset + 3] = color.a;
        }
      }
    }
  }
  return charWidth;
}

/**
 * Generate a single percentage badge icon with colored background and bitmap text
 * @param {number} percent - Usage percentage (0-100)
 * @param {object} bgColor - Background color {r, g, b}
 * @returns {NativeImage} Generated tray icon
 */
function generatePercentageIcon(percent, bgColor) {
  const width = 20;  // Back to 20x20
  const height = 20;
  const buffer = Buffer.alloc(width * height * 4);
  
  // Draw filled square background
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      buffer[offset] = bgColor.b;
      buffer[offset + 1] = bgColor.g;
      buffer[offset + 2] = bgColor.r;
      buffer[offset + 3] = 255;
    }
  }
  
  // Draw white text
  const percentText = Math.round(percent).toString();
  const textColor = { r: 255, g: 255, b: 255, a: 255 };
  
  // Use narrow font for 3-digit numbers (100%)
  const useNarrow = percentText.length >= 3;
  const charWidth = useNarrow ? 6 : 8;
  const charHeight = 11;
  const gap = percentText.length >= 3 ? 0 : 1; // 1px gap for 1-2 digits, no gap for 100
  const totalWidth = percentText.length * charWidth + (percentText.length - 1) * gap;
  let startX = Math.floor((width - totalWidth) / 2);
  const startY = Math.floor((height - charHeight) / 2);
  
  // Draw each digit
  for (let i = 0; i < percentText.length; i++) {
    drawChar(buffer, width, height, percentText[i], startX, startY, textColor, useNarrow);
    startX += charWidth + gap;
  }
  
  return nativeImage.createFromBuffer(buffer, { width, height });
}

/**
 * Generate a Red X icon for 99-100% usage (maxed out)
 * @returns {NativeImage} Generated red X tray icon
 */
function generateRedXIcon() {
  const width = 20;
  const height = 20;
  const buffer = Buffer.alloc(width * height * 4);
  
  // Red background
  const red = { r: 220, g: 53, b: 69 }; // #dc3545
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      buffer[offset] = red.b;
      buffer[offset + 1] = red.g;
      buffer[offset + 2] = red.r;
      buffer[offset + 3] = 255;
    }
  }
  
  // Draw white X (2 pixel thick lines)
  const white = { r: 255, g: 255, b: 255, a: 255 };
  
  // Diagonal line from top-left to bottom-right
  for (let i = 0; i < 11; i++) {
    const x1 = 5 + i;
    const y1 = 5 + i;
    // Draw 2x2 pixel for thickness
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const px = x1 + dx;
        const py = y1 + dy;
        if (px < width && py < height) {
          const offset = (py * width + px) * 4;
          buffer[offset] = white.b;
          buffer[offset + 1] = white.g;
          buffer[offset + 2] = white.r;
          buffer[offset + 3] = white.a;
        }
      }
    }
  }
  
  // Diagonal line from top-right to bottom-left
  for (let i = 0; i < 11; i++) {
    const x1 = 15 - i;
    const y1 = 5 + i;
    // Draw 2x2 pixel for thickness
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const px = x1 + dx;
        const py = y1 + dy;
        if (px < width && py < height) {
          const offset = (py * width + px) * 4;
          buffer[offset] = white.b;
          buffer[offset + 1] = white.g;
          buffer[offset + 2] = white.r;
          buffer[offset + 3] = white.a;
        }
      }
    }
  }
  
  return nativeImage.createFromBuffer(buffer, { width, height });
}

/**
 * Taskbar icon geometry. The icon is drawn at 128x128 and handed to Windows,
 * which scales it down to whatever the taskbar/window needs (24-48px). Drawing
 * large keeps the two numbers readable after that downscale and avoids the
 * blurry upscale that a 20x20 tray-sized icon would produce on high-DPI screens.
 *
 * Single icon on mainWindow's own taskbar button (mainWindow.setIcon()), split
 * into two threshold-colored panels — session left, weekly right — rather than
 * a second invisible window with its own AppUserModelID. Ported from
 * bastionecho's PR #115 (credited below), which took this single-icon approach
 * from the start; the earlier two-window implementation (backed out) was a
 * different design built to work around a legibility problem that, on review,
 * this split-panel version at full 128px doesn't actually have.
 */
const TASKBAR_ICON_SIZE = 128;
const TASKBAR_PANEL_PADDING = 3;
const TASKBAR_MAX_GLYPH_SCALE = 4.5;
const TASKBAR_DIVIDER_COLOR = { r: 24, g: 24, b: 32 };

/**
 * Fill a rectangle in a BGRA buffer, clipping to the buffer bounds
 */
function fillRect(buffer, width, height, x, y, w, h, color, alpha = 255) {
  const x0 = Math.max(0, Math.round(x));
  const y0 = Math.max(0, Math.round(y));
  const x1 = Math.min(width, Math.round(x + w));
  const y1 = Math.min(height, Math.round(y + h));

  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const offset = (py * width + px) * 4;
      buffer[offset] = color.b;
      buffer[offset + 1] = color.g;
      buffer[offset + 2] = color.r;
      buffer[offset + 3] = alpha;
    }
  }
}

/**
 * Draw a bitmap character scaled by an arbitrary (possibly fractional) factor.
 * Nearest-neighbour sampling is fine here because the 128px master is always
 * resampled by Windows before it reaches the screen.
 */
function drawCharScaled(buffer, width, height, char, x, y, scale, color, useNarrow = false) {
  const charWidth = useNarrow ? 6 : 8;
  const bitmap = useNarrow ? BITMAP_FONT_NARROW[char] : BITMAP_FONT[char];
  if (!bitmap) return charWidth * scale;

  const charHeight = 11;
  const maxCol = charWidth - 1;
  const destWidth = Math.round(charWidth * scale);
  const destHeight = Math.round(charHeight * scale);
  const originX = Math.round(x);
  const originY = Math.round(y);

  for (let dy = 0; dy < destHeight; dy++) {
    const row = Math.min(charHeight - 1, Math.floor(dy / scale));
    for (let dx = 0; dx < destWidth; dx++) {
      const col = Math.min(charWidth - 1, Math.floor(dx / scale));
      if (!(bitmap[row] & (1 << (maxCol - col)))) continue;

      const px = originX + dx;
      const py = originY + dy;
      if (px < 0 || px >= width || py < 0 || py >= height) continue;

      const offset = (py * width + px) * 4;
      buffer[offset] = color.b;
      buffer[offset + 1] = color.g;
      buffer[offset + 2] = color.r;
      buffer[offset + 3] = color.a;
    }
  }
  return charWidth * scale;
}

/**
 * Draw an X glyph centered on (cx, cy), matching the tray's maxed-out icon
 */
function drawXGlyph(buffer, width, height, cx, cy, radius, thickness, color) {
  const halfThickness = thickness / 2;
  const steps = Math.max(1, Math.round(radius * 2));

  for (let i = 0; i <= steps; i++) {
    const offset = -radius + (i / steps) * radius * 2;
    const x = cx + offset;
    fillRect(buffer, width, height, x - halfThickness, cy + offset - halfThickness, thickness, thickness, color);
    fillRect(buffer, width, height, x - halfThickness, cy - offset - halfThickness, thickness, thickness, color);
  }
}

/**
 * Draw one half of the taskbar icon: a colored panel with the percentage on it
 */
function drawTaskbarPanel(buffer, size, panelX, panelWidth, percent, bgColor) {
  fillRect(buffer, size, size, panelX, 0, panelWidth, size, bgColor);

  const white = { r: 255, g: 255, b: 255, a: 255 };

  // 99%+ shows an X instead of a number, same as the tray icons
  if (percent >= 99) {
    const radius = (panelWidth - TASKBAR_PANEL_PADDING * 2) / 2.6;
    drawXGlyph(buffer, size, size, panelX + panelWidth / 2, size / 2, radius, Math.max(2, radius / 2.5), white);
    return;
  }

  const text = Math.round(percent).toString();
  const useNarrow = text.length >= 3;
  const glyphWidth = useNarrow ? 6 : 8;
  const gapUnits = 1;

  // Scale the digits to fill the panel width, capped so a single digit doesn't
  // balloon out of proportion with the two-digit case.
  const units = text.length * glyphWidth + (text.length - 1) * gapUnits;
  const usableWidth = panelWidth - TASKBAR_PANEL_PADDING * 2;
  const scale = Math.min(usableWidth / units, TASKBAR_MAX_GLYPH_SCALE);

  let x = panelX + (panelWidth - units * scale) / 2;
  const y = (size - 11 * scale) / 2;

  for (const char of text) {
    drawCharScaled(buffer, size, size, char, x, y, scale, white, useNarrow);
    x += (glyphWidth + gapUnits) * scale;
  }
}

/**
 * Generate the Windows taskbar icon: session usage on the left half,
 * weekly usage on the right half, each on its own threshold-colored panel.
 * @param {number} sessionPercent - 5-hour session usage percentage
 * @param {number} weeklyPercent - 7-day usage percentage
 * @param {number} warnThreshold - Percentage at which panels turn amber
 * @param {number} dangerThreshold - Percentage at which panels turn red
 * @param {boolean} [weeklyOnly] - No 5-hour session limit (Ultra): weekly fills the whole icon
 * @returns {NativeImage} Generated taskbar icon
 */
function generateTaskbarIcon(sessionPercent, weeklyPercent, warnThreshold, dangerThreshold, weeklyOnly = false) {
  const size = TASKBAR_ICON_SIZE;
  const panelWidth = size / 2;
  const buffer = Buffer.alloc(size * size * 4);
  const maxedColor = { r: 220, g: 53, b: 69 }; // #dc3545, same red as the tray X

  const sessionColor = sessionPercent >= 99
    ? maxedColor
    : getBackgroundColor(sessionPercent, true, warnThreshold, dangerThreshold);
  const weeklyColor = weeklyPercent >= 99
    ? maxedColor
    : getBackgroundColor(weeklyPercent, false, warnThreshold, dangerThreshold);

  if (weeklyOnly) {
    drawTaskbarPanel(buffer, size, 0, size, weeklyPercent, weeklyColor);
    return nativeImage.createFromBuffer(buffer, { width: size, height: size });
  }

  drawTaskbarPanel(buffer, size, 0, panelWidth, sessionPercent, sessionColor);
  drawTaskbarPanel(buffer, size, panelWidth, panelWidth, weeklyPercent, weeklyColor);

  // Divider keeps the two halves distinguishable when both panels share a color.
  // Kept at 3px on the 128px master so it survives the downscale to 24px.
  fillRect(buffer, size, size, panelWidth - 1.5, 0, 3, size, TASKBAR_DIVIDER_COLOR);

  return nativeImage.createFromBuffer(buffer, { width: size, height: size });
}

/**
 * Combined tray icon geometry (GNOME, see SINGLE_TRAY_ICON). Two 22x16 panels
 * with a transparent gap. Width >= 1.5x height matters: GNOME's AppIndicator
 * extension then draws the image at its native pixel size instead of
 * squeezing it into the square panel-icon slot. 16px is GNOME's panel icon size.
 */
const COMBINED_TRAY_PANEL_WIDTH = 22;
const COMBINED_TRAY_HEIGHT = 16;
const COMBINED_TRAY_GAP = 2;
const COMBINED_TRAY_WIDTH = COMBINED_TRAY_PANEL_WIDTH * 2 + COMBINED_TRAY_GAP;

/**
 * Draw one percentage panel of the combined tray icon at 1:1 pixel scale
 */
function drawTrayPanel(buffer, width, height, panelX, panelWidth, percent, bgColor) {
  fillRect(buffer, width, height, panelX, 0, panelWidth, height, bgColor);

  const white = { r: 255, g: 255, b: 255, a: 255 };

  // 99%+ shows an X instead of a number, same as the two-icon tray
  if (percent >= 99) {
    drawXGlyph(buffer, width, height, panelX + panelWidth / 2, height / 2, 5, 2, white);
    return;
  }

  const text = Math.round(percent).toString();
  const useNarrow = text.length >= 3;
  const charWidth = useNarrow ? 6 : 8;
  const gap = useNarrow ? 0 : 1;
  const totalWidth = text.length * charWidth + (text.length - 1) * gap;
  let x = panelX + Math.floor((panelWidth - totalWidth) / 2);
  const y = Math.floor((height - 11) / 2);

  for (const char of text) {
    drawChar(buffer, width, height, char, x, y, white, useNarrow);
    x += charWidth + gap;
  }
}

/**
 * Generate the single GNOME tray icon: session panel left, weekly panel right
 * (same order as the Windows tray and taskbar icons), each colored by its own
 * thresholds (red when maxed, like the X icon). Without a 5-hour limit the
 * weekly panel fills the whole icon, like the taskbar icon; the width stays the
 * same so GNOME keeps drawing it at native size.
 * @param {boolean} [weeklyOnly] - No 5-hour session limit (Ultra)
 * @returns {NativeImage} Generated tray icon
 */
function generateCombinedTrayIcon(sessionPercent, weeklyPercent, warnThreshold, dangerThreshold, weeklyOnly = false) {
  const width = COMBINED_TRAY_WIDTH;
  const height = COMBINED_TRAY_HEIGHT;
  const buffer = Buffer.alloc(width * height * 4); // zero-filled = transparent gap
  const maxedColor = { r: 220, g: 53, b: 69 }; // #dc3545, same red as the tray X

  const weeklyColor = weeklyPercent >= 99
    ? maxedColor
    : getBackgroundColor(weeklyPercent, false, warnThreshold, dangerThreshold);

  if (weeklyOnly) {
    drawTrayPanel(buffer, width, height, 0, width, weeklyPercent, weeklyColor);
    return nativeImage.createFromBuffer(buffer, { width, height });
  }

  const sessionColor = sessionPercent >= 99
    ? maxedColor
    : getBackgroundColor(sessionPercent, true, warnThreshold, dangerThreshold);

  drawTrayPanel(buffer, width, height, 0, COMBINED_TRAY_PANEL_WIDTH, sessionPercent, sessionColor);
  drawTrayPanel(buffer, width, height, COMBINED_TRAY_PANEL_WIDTH + COMBINED_TRAY_GAP, COMBINED_TRAY_PANEL_WIDTH, weeklyPercent, weeklyColor);

  return nativeImage.createFromBuffer(buffer, { width, height });
}

/**
 * Tracks what's currently drawn on mainWindow's taskbar icon so repeated
 * calls that would produce the same result skip the native setIcon() call
 * entirely, instead of hammering it every poll (every 15s in the stress
 * test config) regardless of whether the displayed percentages actually
 * changed. Same class of fix as the isAlwaysOnTop()-check-before-reasserting
 * guard already applied to the periodic always-on-top interval, which
 * measurably correlated with mainWindow's taskbar icon degrading over time.
 * 'default' means resetTaskbarIcon() drew the plain app icon; any other
 * value is the key string built from the last-drawn stats icon's inputs.
 */
let currentTaskbarIconKey = null;

/**
 * Restore the bundled application icon on the taskbar button
 */
function resetTaskbarIcon() {
  if (process.platform !== 'win32') return;
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (currentTaskbarIconKey === 'default') return;

  try {
    mainWindow.setIcon(path.join(__dirname, 'assets/icon.ico'));
    currentTaskbarIconKey = 'default';
  } catch (error) {
    console.error('Failed to reset taskbar icon:', error);
    logger.debugLog(`Failed to reset taskbar icon: ${error.message}`);
  }
}

/**
 * Update the Windows taskbar icon with the current session and weekly usage.
 * Windows only — setIcon() is a no-op on macOS, and Linux desktops generally
 * take the taskbar icon from the .desktop entry rather than the window.
 * @param {Object} usageData - Usage data object containing session and weekly percentages
 */
function updateTaskbarIcon(usageData) {
  if (process.platform !== 'win32') return;
  if (!mainWindow || mainWindow.isDestroyed()) return;

  // "Hide from taskbar" removes the taskbar button entirely, so there is nothing
  // to draw stats on — keep the plain app icon for the alt-tab entry instead.
  const hiddenFromTaskbar = store.get('settings.minimizeToTray', false);
  if (hiddenFromTaskbar || !store.get('settings.showTaskbarStats', false)) {
    resetTaskbarIcon();
    return;
  }

  // Keep the default icon until there is something real to draw
  if (!usageData) return;

  const warnThreshold = store.get('settings.warnThreshold', 75);
  const dangerThreshold = store.get('settings.dangerThreshold', 90);
  const sessionPercent = usageData?.five_hour?.utilization || 0;
  const weeklyPercent = usageData?.seven_day?.utilization || 0;
  const weeklyOnly = isSessionLimitRemoved(usageData);

  // Thresholds affect the drawn color, so they're part of the key too -
  // otherwise a threshold change with unchanged percentages would be missed.
  // Same for the weekly-only layout (account lost its 5-hour limit).
  const iconKey = `${weeklyOnly ? 'weekly-only' : sessionPercent}|${weeklyPercent}|${warnThreshold}|${dangerThreshold}`;
  if (iconKey === currentTaskbarIconKey) {
    logger.debugLog(`Skipping taskbar icon redraw, unchanged: ${iconKey}`);
    return;
  }

  try {
    mainWindow.setIcon(generateTaskbarIcon(sessionPercent, weeklyPercent, warnThreshold, dangerThreshold, weeklyOnly));
    logger.debugLog(`Redrew taskbar icon: ${currentTaskbarIconKey ?? '(none)'} -> ${iconKey}`);
    currentTaskbarIconKey = iconKey;
  } catch (error) {
    console.error('Failed to update taskbar icon:', error);
    logger.debugLog(`Failed to update taskbar icon: ${error.message}`);
  }
}

function getStaticTrayIconPath() {
  return path.join(__dirname, process.platform === 'darwin' ? 'assets/tray-icon-mac.png' : process.platform === 'linux' ? 'assets/tray-icon-linux.png' : 'assets/icon.ico');
}

// Who the tray icons belong to: the --profile name, plus the active account
// when there is more than one to tell apart.
function trayOwner() {
  const list = accountSummary().accounts;
  const account = list.length > 1 ? list.find(a => a.active)?.name : null;
  return [profileName, account].filter(Boolean).join(' / ');
}

// The weekly tray is the single combined icon on GNOME (see SINGLE_TRAY_ICON)
const WEEKLY_TRAY_KIND = SINGLE_TRAY_ICON ? 'Session & Weekly' : 'Weekly';

function idleTrayTooltip(kind) {
  const owner = trayOwner();
  return owner ? `${kind} Usage — ${owner}` : `${kind} Usage`;
}

function applyTrayMenu() {
  const accountItems = accountMenuItems(applyTrayMenu);
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show Widget',
      click: () => {
        showMainWindowSmart();
      }
    },
    {
      label: 'Refresh',
      click: () => {
        if (mainWindow) {
          mainWindow.webContents.send('refresh-usage');
        }
      }
    },
    ...(accountItems.length > 1 ? [{ label: 'Account', submenu: accountItems }] : []),
    { type: 'separator' },
    {
      label: 'Log Out',
      click: async () => {
        try { await sessionStarter.disableForAccountChange(); }
        catch (error) {
          if (Notification.isSupported()) new Notification({ title: 'Could not pause session starter', body: error.message }).show();
          return;
        }
        if (await logOutActiveAccount()) return;
        if (mainWindow) {
          mainWindow.webContents.send('session-expired');
        }
      }
    },
    { type: 'separator' },
    {
      label: 'Exit',
      click: () => {
        // Bypasses the normal close/before-quit/window-all-closed event
        // cascade entirely rather than relying on it to resolve correctly —
        // force-destroy everything directly, then hard-exit the process.
        captureWindowVisibilityOnExit();
        isQuitting = true;
        destroyTrayIcons();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy();
        }
        app.exit(0);
      }
    }
  ]);

  for (const tray of [sessionTray, weeklyTray]) {
    if (tray && !tray.isDestroyed()) tray.setContextMenu(contextMenu);
  }
}

// After an account change, drop the previous account's numbers right away so
// they never show under the new name while (or if) the next fetch is pending.
function resetTrayIdentity() {
  for (const [tray, kind] of [[weeklyTray, WEEKLY_TRAY_KIND], [sessionTray, 'Session']]) {
    if (!tray || tray.isDestroyed()) continue;
    tray.setImage(getStaticTrayIconPath());
    tray.setToolTip(idleTrayTooltip(kind));
  }
  applyTrayMenu();
}

function createTray(usageData = store.get('latestUsageData')) {
  // Respect the tray stats setting even when createTray is called from generic refresh paths.
  if (!store.get('settings.showTrayStats', false)) {
    destroyTrayIcons();
    return;
  }

  // Accounts without a 5-hour limit (Ultra) get the weekly icon only; a
  // session icon there would be a permanent 0 with nothing to show. GNOME
  // never gets a separate session icon: the weekly tray is the combined one.
  const wantSessionTray = !SINGLE_TRAY_ICON && !isSessionLimitRemoved(usageData);

  // Rebuild from a clean state if the live icons don't match the wanted set
  // (one of the two survived, or the account gained/lost its 5-hour limit).
  const hasSessionTray = !!sessionTray && !sessionTray.isDestroyed();
  const hasWeeklyTray = !!weeklyTray && !weeklyTray.isDestroyed();
  if (hasWeeklyTray && hasSessionTray === wantSessionTray) return;
  if (hasSessionTray || hasWeeklyTray) destroyTrayIcons();

  try {
    const staticIconPath = getStaticTrayIconPath();
    
    // Create Weekly tray icon FIRST (blue). Windows puts newer tray icons to
    // the left, so it ends up on the RIGHT there. On GNOME this is the single
    // combined icon (session left, weekly right).
    weeklyTray = new Tray(staticIconPath);
    weeklyTray.setToolTip(idleTrayTooltip(WEEKLY_TRAY_KIND));

    // Create Session tray icon SECOND (purple), which ends up on the LEFT on Windows
    if (wantSessionTray) {
      sessionTray = new Tray(staticIconPath);
      sessionTray.setToolTip(idleTrayTooltip('Session'));
    }

    logger.log(SINGLE_TRAY_ICON
      ? 'Tray created (single combined icon)'
      : wantSessionTray ? 'Tray created (session + weekly icons)' : 'Tray created (weekly icon only, no 5-hour limit)');

    applyTrayMenu();

    // Click handlers - swapped order
        weeklyTray.on('click', () => {
      if (isMainWindowShownOnScreen()) {
        mainWindow.hide();
      } else {
        showMainWindowSmart();
      }
    });
    
    if (sessionTray) {
      sessionTray.on('click', () => {
        if (isMainWindowShownOnScreen()) {
          mainWindow.hide();
        } else {
          showMainWindowSmart();
        }
      });
    }
  } catch (error) {
    console.error('Failed to create tray:', error);
    logger.debugLog(`Failed to create tray: ${error.message}`);
  }
}

function destroyTrayIcons() {
  // Centralized tray cleanup keeps Linux appindicator hosts from showing stale icons.
  const trays = [sessionTray, weeklyTray];
  const hadLiveTray = trays.some((t) => t && !t.isDestroyed());
  sessionTray = null;
  weeklyTray = null;
  // Only log a real teardown, not every no-op call (this is called defensively
  // from several paths even when there's nothing to destroy).
  if (hadLiveTray) logger.log('Tray destroyed');

  for (const tray of trays) {
    if (!tray || tray.isDestroyed()) continue;

    try {
      tray.removeAllListeners();
      tray.setContextMenu(null);
      tray.setToolTip('');

      // On Linux, some appindicator hosts repaint stale tray entries lazily.
      // Clearing the image before destroy gives the host an explicit update.
      if (process.platform === 'linux') {
        tray.setImage(nativeImage.createEmpty());
      }
    } catch (error) {
      console.error('Failed to clear tray icon:', error);
      logger.debugLog(`Failed to clear tray icon: ${error.message}`);
    }

    try {
      tray.destroy();
    } catch (error) {
      console.error('Failed to destroy tray icon:', error);
      logger.debugLog(`Failed to destroy tray icon: ${error.message}`);
    }
  }
}

/**
 * Format reset time for tray tooltip
 * @param {string} resetsAt - ISO timestamp string
 * @param {string} timeFormat - '12h' or '24h'
 * @param {boolean} includeDate - Whether to include the date (for weekly resets)
 * @returns {string} Formatted time string
 */
function formatResetTime(resetsAt, timeFormat, includeDate = false) {
  if (!resetsAt) return null;
  const date = new Date(resetsAt);
  
  const formatTime = () => {
    if (timeFormat === '24h') {
      return `${date.getHours().toString().padStart(2, '0')}:${date.getMinutes().toString().padStart(2, '0')}`;
    } else {
      let hours = date.getHours();
      const minutes = date.getMinutes().toString().padStart(2, '0');
      const ampm = hours >= 12 ? 'PM' : 'AM';
      hours = hours % 12 || 12;
      return `${hours}:${minutes} ${ampm}`;
    }
  };
  
  if (includeDate) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthStr = months[date.getMonth()];
    const dayNum = date.getDate();
    return `${monthStr} ${dayNum}, ${formatTime()}`;
  } else {
    return formatTime();
  }
}

/**
 * Update tray icons with current usage data
 * @param {Object} usageData - Usage data object containing session and weekly percentages
 */
function updateTrayIcon(usageData) {
  const showTrayStats = store.get('settings.showTrayStats', false);
  
  if (!showTrayStats) {
    // Destroy only weeklyTray, keeping sessionTray alive as a persistent restore
    // icon. Without it, hide() on Windows leaves no way to restore the window.
    // Apply the same Linux appindicator cleanup that destroyTrayIcons() uses.
    if (weeklyTray && !weeklyTray.isDestroyed()) {
      try {
        weeklyTray.removeAllListeners();
        weeklyTray.setContextMenu(null);
        weeklyTray.setToolTip('');
        if (process.platform === 'linux') weeklyTray.setImage(nativeImage.createEmpty());
        weeklyTray.destroy();
      } catch (_) {}
      weeklyTray = null;
    }
    return;
  }

  // Recreate tray icons if they were destroyed, or if the account gained or
  // lost its 5-hour limit (createTray() leaves the session icon out then).
  // On GNOME there's only ever the combined weekly tray, so a lost 5-hour
  // limit doesn't recreate it - the icon is just redrawn below.
  const sessionLimitRemoved = isSessionLimitRemoved(usageData);
  const wantSessionTray = !SINGLE_TRAY_ICON && !sessionLimitRemoved;
  const hasLiveSessionTray = !!sessionTray && !sessionTray.isDestroyed();
  if (!weeklyTray || weeklyTray.isDestroyed() || hasLiveSessionTray !== wantSessionTray) {
    createTray(usageData);
  }

  if ((!sessionTray || sessionTray.isDestroyed()) && (!weeklyTray || weeklyTray.isDestroyed())) return;

  // Get threshold settings and time format
  const warnThreshold = store.get('settings.warnThreshold', 75);
  const dangerThreshold = store.get('settings.dangerThreshold', 90);
  const timeFormat = store.get('settings.timeFormat', '12h');

  // Extract percentages and reset times from usage data
  const sessionPercent = usageData?.five_hour?.utilization || 0;
  const sessionResetsAt = usageData?.five_hour?.resets_at;
  const weeklyPercent = usageData?.seven_day?.utilization || 0;
  const weeklyResetsAt = usageData?.seven_day?.resets_at;

  if (SINGLE_TRAY_ICON) {
    try {
      if (weeklyTray && !weeklyTray.isDestroyed()) {
        weeklyTray.setImage(generateCombinedTrayIcon(sessionPercent, weeklyPercent, warnThreshold, dangerThreshold, sessionLimitRemoved));
        // Same order as the icon's panels: session first, then weekly.
        // No session line for accounts without a 5-hour limit.
        const lines = [];
        const owner = trayOwner();
        if (owner) lines.push(owner);
        if (!sessionLimitRemoved) {
          let sessionLine = `Session: ${Math.round(sessionPercent)}%`;
          const sessionResetTime = formatResetTime(sessionResetsAt, timeFormat, false);
          if (sessionResetTime) sessionLine += ` (resets ${sessionResetTime})`;
          lines.push(sessionLine);
        }
        let weeklyLine = `Weekly: ${Math.round(weeklyPercent)}%`;
        const weeklyResetTime = formatResetTime(weeklyResetsAt, timeFormat, true);
        if (weeklyResetTime) weeklyLine += ` (resets ${weeklyResetTime})`;
        lines.push(weeklyLine);
        weeklyTray.setToolTip(lines.join('\n'));
      }
    } catch (error) {
      console.error('Failed to update tray icon:', error);
      logger.debugLog(`Failed to update tray icon: ${error.message}`);
    }
    return;
  }

  try {
    // Generate Weekly icon (blue background) - RIGHT position on Windows
    let weeklyIcon;
    if (weeklyPercent >= 99) {
      weeklyIcon = generateRedXIcon();
    } else {
      const weeklyColor = getBackgroundColor(weeklyPercent, false, warnThreshold, dangerThreshold);
      weeklyIcon = generatePercentageIcon(weeklyPercent, weeklyColor);
    }
    if (weeklyTray && !weeklyTray.isDestroyed()) {
      weeklyTray.setImage(weeklyIcon);
      const owner = trayOwner();
      let weeklyTooltip = owner ? `${owner} — Weekly: ${Math.round(weeklyPercent)}%` : `Weekly: ${Math.round(weeklyPercent)}%`;
      const weeklyResetTime = formatResetTime(weeklyResetsAt, timeFormat, true);
      if (weeklyResetTime) {
        weeklyTooltip += `\nResets: ${weeklyResetTime}`;
      }
      weeklyTray.setToolTip(weeklyTooltip);
    }
    
    // No 5-hour limit on this account (Ultra): createTray() didn't create a
    // session icon, so there's nothing to draw.
    if (!wantSessionTray) return;

    // Generate Session icon (purple background) - LEFT position on Windows
    let sessionIcon;
    if (sessionPercent >= 99) {
      sessionIcon = generateRedXIcon();
    } else {
      const sessionColor = getBackgroundColor(sessionPercent, true, warnThreshold, dangerThreshold);
      sessionIcon = generatePercentageIcon(sessionPercent, sessionColor);
    }
    if (sessionTray && !sessionTray.isDestroyed()) {
      sessionTray.setImage(sessionIcon);
      const owner = trayOwner();
      let sessionTooltip = owner ? `${owner} — Session: ${Math.round(sessionPercent)}%` : `Session: ${Math.round(sessionPercent)}%`;
      const sessionResetTime = formatResetTime(sessionResetsAt, timeFormat, false);
      if (sessionResetTime) {
        sessionTooltip += `\nResets: ${sessionResetTime}`;
      }
      sessionTray.setToolTip(sessionTooltip);
    }
  } catch (error) {
    console.error('Failed to update tray icons:', error);
    // console.error only reaches devtools, which the stress-test runs don't
    // have open - mirror it into the debug log so an icon-draw failure
    // during the corruption investigation actually leaves a trace instead
    // of a clean-looking log next to a corrupted icon.
    logger.debugLog(`Failed to update tray icons: ${error.message}`);
  }
}

// Retrieve the stored session key, decrypting if it was saved encrypted.
// Two distinct failure modes, handled differently (credit: adihebbalae,
// PR #110, for identifying both):
// 1. Encryption is available but no encrypted key exists — the key was
//    saved back when encryption wasn't available and landed in the legacy
//    plain `sessionKey` field instead. Fall back to that field: this is a
//    real, valid key, just stored under the old scheme.
// 2. Encryption is available, an encrypted key exists, but decryptString()
//    throws — this is genuine corrupted/unreadable ciphertext (DPAPI key
//    changed after an OS reinstall, a config folder copied to a different
//    machine, etc). There's no plain-text key hiding here to fall back to;
//    that case is already handled by branch 1 above. Returning the raw
//    ciphertext as if it were a usable key would just change what the
//    failure looks like (fails against the API instead of cleanly
//    prompting re-login) without actually fixing anything — so instead,
//    clear the corrupted entry and return null, which already correctly
//    routes to the login screen elsewhere in the app.
function getStoredSessionKey(context = '') {
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = store.get('sessionKey_encrypted');
    if (!encrypted) return store.get('sessionKey') || null;
    try {
      return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
    } catch (err) {
      console.error(`[Keychain] Failed to decrypt session key${context}, clearing corrupted entry:`, err.message);
      store.delete('sessionKey_encrypted');
      return null;
    }
  }
  // Fallback: plain storage (legacy or safeStorage unavailable)
  return store.get('sessionKey') || null;
}

// IPC Handlers
ipcMain.handle('get-profile-name', () => profileName);

ipcMain.handle('get-credentials', () => {
  return {
    sessionKey: getStoredSessionKey(),
    organizationId: store.get('organizationId'),
    organizations: accounts.getActive()?.organizations
  };
});

// ── Accounts ────────────────────────────────────────────────
// Set while a login for an additional account is in progress.
let pendingAccount = null;

const loginPartition = () => (pendingAccount ? pendingAccount.partition : accounts.activePartition());

async function cancelPendingAccount() {
  const draft = pendingAccount;
  pendingAccount = null;
  // Never clear the default jar here: it belongs to the first account.
  if (draft?.partition) await clearClaudeSession(sessionForPartition(draft.partition));
}

// Rebuild the window for whichever account is now active. A reload resets every
// per-account value in the renderer (usage, alerts, org list, history graph).
async function showActiveAccount() {
  const sessionKey = getStoredSessionKey();
  if (sessionKey) await setSessionCookie(sessionKey);
  resetTrayIdentity();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
}

function notifyScheduleBusy() {
  if (Notification.isSupported()) {
    new Notification({ title: 'Account not changed', body: 'A session starter operation is in progress. Please try again shortly.' }).show();
  }
}

async function switchAccount(id) {
  if (id === accounts.getActive()?.id) return;
  if (sessionStarter.busy) return notifyScheduleBusy();
  await cancelPendingAccount();
  accounts.activate(id);
  await showActiveAccount();
}

// Returns true when another account took over, false when none are left.
async function logOutActiveAccount() {
  await cancelPendingAccount();
  const ses = sessionForPartition(accounts.activePartition());
  const next = accounts.removeActive();
  await clearClaudeSession(ses);
  if (next) await showActiveAccount();
  else resetTrayIdentity();
  return !!next;
}

// Same effect as Log Out, after a confirmation that names the account.
async function confirmRemoveAccount() {
  const active = accountSummary().accounts.find(a => a.active);
  if (!active) return;
  // Without a working login a cloud schedule cannot be paused; say so instead.
  const schedule = sessionStarter.read(accounts.getActive().organizationId);
  const orphanedSchedule = active.needsLogin &&
    ((schedule.config?.enabled && schedule.config.mode === 'cloud') || schedule.cloudMayBeEnabled || schedule.creationPending);
  const scheduleNote = !active.needsLogin
    ? ', and its scheduled session start is paused if one is set up'
    : orphanedSchedule
      ? '. Its cloud scheduled session start cannot be paused without a working login, so turn it off in Claude'
      : '';
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: ['Remove', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: 'Remove account',
    message: `Remove "${active.name}" from the widget?`,
    detail: `Its saved login is deleted from this computer${scheduleNote}. Your Claude account is not affected.`
  });
  if (response !== 0 || accounts.getActive()?.id !== active.id) return;
  try {
    if (!active.needsLogin) await sessionStarter.disableForAccountChange();
  } catch (error) {
    if (Notification.isSupported()) new Notification({ title: 'Account not removed', body: error.message }).show();
    return;
  }
  if (!(await logOutActiveAccount())) mainWindow.webContents.send('session-expired');
}

// The migrated first account has no name until Claude has been asked for one.
async function nameActiveAccount() {
  const active = accounts.getActive();
  if (!active || active.name || !store.get('organizationId')) return;
  try {
    const data = await fetchViaWindow('https://claude.ai/api/organizations', { partition: active.partition });
    const organizations = chatOrganizations(data);
    if (organizations.length && accounts.getActive()?.id === active.id) {
      accounts.updateActive({ name: defaultName(organizations, 'Account 1'), organizations });
      applyTrayMenu();
    }
  } catch (error) {
    debugLog('Could not look up an account name:', error.message.split(':')[0]);
  }
}

function accountSummary() {
  const activeId = accounts.getActive()?.id;
  return {
    open: store.get('accountBarOpen', false),
    accounts: accounts.list().map((a, i) => {
      const name = a.name || `Account ${i + 1}`;
      // Only worth flagging when there is more than one account to tell apart
      const needsLogin = !!a.needsLogin && accounts.list().length > 1;
      return { id: a.id, name, initials: initials(name), color: a.color, active: a.id === activeId, needsLogin };
    })
  };
}

ipcMain.handle('get-account-summary', async () => {
  await nameActiveAccount();
  return accountSummary();
});

ipcMain.handle('set-account-bar-open', (event, open) => {
  store.set('accountBarOpen', !!open);
});

// One checkable entry per account, shared by the title bar and tray menus.
// Clicking toggles the native checkmark, so long-lived menus rebuild afterwards.
function accountMenuItems(afterClick = () => {}) {
  return accountSummary().accounts.map(a => ({
    label: a.name.replace(/&/g, '&&') + (a.needsLogin ? ' (sign-in needed)' : ''),
    type: 'checkbox',
    checked: a.active,
    click: () => switchAccount(a.id)
      .catch(error => console.error('Account switch failed:', error.message))
      .finally(afterClick)
  }));
}

// A native menu can extend past the small widget window.
ipcMain.on('show-account-menu', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  Menu.buildFromTemplate([
    ...accountMenuItems(),
    { type: 'separator' },
    { label: 'Add account…', click: () => mainWindow.webContents.send('add-account-requested') },
    { label: 'Rename account…', click: () => mainWindow.webContents.send('rename-account-requested') },
    { label: 'Remove account…', click: () => confirmRemoveAccount().catch(error => console.error('Account removal failed:', error.message)) }
  ]).popup({ window: mainWindow });
});

ipcMain.handle('rename-account', async (event, name) => {
  if (String(name || '').trim()) accounts.updateActive({ name });
  await showActiveAccount();
});

ipcMain.handle('begin-add-account', async () => {
  await cancelPendingAccount();
  accounts.syncFromStore();
  pendingAccount = accounts.createDraft();
});

ipcMain.handle('cancel-add-account', async () => {
  await cancelPendingAccount();
  await showActiveAccount();
});

ipcMain.handle('confirm-add-account', async (event, { name, sessionKey, organizationId, organizations }) => {
  if (!pendingAccount) throw new Error('No account is being added.');
  if (sessionStarter.busy) throw new Error('A session starter operation is in progress. Please try again shortly.');
  const key = safeStorage.isEncryptionAvailable()
    ? { sessionKey_encrypted: safeStorage.encryptString(sessionKey).toString('base64') }
    : { sessionKey };
  accounts.add(pendingAccount, { name, organizationId, organizations, ...key });
  pendingAccount = null;
  await showActiveAccount();
});

ipcMain.handle('save-credentials', async (event, { sessionKey, organizationId, organizations }) => {
  if (store.get('organizationId') && organizationId !== store.get('organizationId')) {
    await sessionStarter.disableForAccountChange();
  }
  // Store session key in OS keychain if available
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(sessionKey);
    store.set('sessionKey_encrypted', encrypted.toString('base64'));
    store.delete('sessionKey'); // Remove legacy plain storage
  } else {
    // Fallback: plain storage
    store.set('sessionKey', sessionKey);
  }
  if (organizationId) {
    store.set('organizationId', organizationId);
  }
  accounts.syncFromStore();
  accounts.updateActive({ organizations, needsLogin: false });
  const active = accounts.getActive();
  if (active && !active.name && organizations?.length) {
    accounts.updateActive({ name: defaultName(organizations, 'Account 1') });
  }
  applyTrayMenu();
  // Also set cookie in Electron session for window-based fetching
  await setSessionCookie(sessionKey);
  return true;
});

ipcMain.handle('delete-credentials', async () => {
  await sessionStarter.disableForAccountChange();
  return { switched: await logOutActiveAccount() };
});

// Organizations usable by the widget, from /api/organizations.
function chatOrganizations(data) {
  if (!Array.isArray(data)) return [];
  return data
    .filter(org => org.capabilities && org.capabilities.includes('chat'))
    .map(org => ({ id: org.uuid || org.id, name: org.name, isTeam: org.raven_type === 'team' }));
}

// Validate a sessionKey by fetching org ID via hidden BrowserWindow
ipcMain.handle('validate-session-key', async (event, sessionKey) => {
  debugLog(`Validating session key (length: ${sessionKey ? sessionKey.length : 0})`);
  const partition = loginPartition();
  try {
    // Set the cookie in Electron's session first
    await setSessionCookie(sessionKey, partition);

    // Fetch organizations using hidden BrowserWindow (bypasses Cloudflare)
    const data = await fetchViaWindow('https://claude.ai/api/organizations', { partition });

    if (data && Array.isArray(data) && data.length > 0) {
      // Filter to orgs with 'chat' capability (excludes API-only orgs)
      const chatOrgs = data.filter(org => 
        org.capabilities && org.capabilities.includes('chat')
      );

      if (chatOrgs.length === 0) {
        return { success: false, error: 'No chat-enabled organizations found' };
      }

      // Prioritize Teams org if present, otherwise use first chat org
      const defaultOrg = chatOrgs.find(org => org.raven_type === 'team') || chatOrgs[0];
      const orgId = defaultOrg.uuid || defaultOrg.id;
      
      debugLog(`Session key validated, found ${chatOrgs.length} chat org(s), default org ID:`, orgId);
      
      const organizations = chatOrganizations(data);
      const organizationIds = organizations.map(o => o.id);
      if (pendingAccount && accounts.isDuplicate(organizationIds)) {
        return { success: false, duplicate: true, error: 'That account is already added.' };
      }
      // Signing back in must not turn one account into a copy of another
      const current = accountSummary().accounts.find(a => a.active);
      if (!pendingAccount && current?.needsLogin && accounts.isDuplicate(organizationIds, current.id)) {
        await clearClaudeSession(sessionForPartition(partition));
        return { success: false, duplicate: true, error: 'That login belongs to another account in your list.' };
      }

      return {
        success: true,
        organizationId: orgId,
        organizations,
        suggestedName: defaultName(organizations, `Account ${accounts.list().length + 1}`)
      };
    }

    // Check if it's an error response
    if (data && data.error) {
      return { success: false, error: data.error.message || data.error };
    }

    return { success: false, error: 'No organization found' };
  } catch (error) {
    console.error('Session key validation failed:', error.message);
    // Clean up the invalid cookie
    await sessionForPartition(partition).cookies.remove('https://claude.ai', 'sessionKey');
    return { success: false, error: error.message };
  }
});

ipcMain.on('minimize-window', () => {
  if (mainWindow) {
    if (process.platform === 'darwin') {
      mainWindow.minimize();
    } else {
      const minimizeToTray = store.get('settings.minimizeToTray', false);
      if (minimizeToTray && hasTrayIcon()) {
        mainWindow.hide();
      } else {
        mainWindow.minimize();
      }
    }
  }
});

// What the widget's own × button does (Discussion #139). A stats display that
// needs the app running keeps it running; otherwise × quits. This is the single
// source of truth for both the click and the button's icon/tooltip.
function getCloseButtonAction() {
  // Only hide when a tray icon really exists to bring the window back.
  if (store.get('settings.showTrayStats', false) && hasTrayIcon()) return 'hide';
  // Minimize, never hide: the taskbar button is what shows the stats. Skipped
  // under "Hide from taskbar", where there is no button to restore from.
  if (process.platform === 'win32'
    && store.get('settings.showTaskbarStats', false)
    && !store.get('settings.minimizeToTray', false)) return 'minimize';
  return 'quit';
}

ipcMain.handle('get-close-action', () => getCloseButtonAction());

// Only the × button comes through here. Alt+F4 and the taskbar's "Close window"
// go straight to the mainWindow 'close' handler and always quit.
ipcMain.on('close-window', () => {
  if (!mainWindow) return;
  const action = getCloseButtonAction();
  if (action === 'hide') {
    mainWindow.hide();
  } else if (action === 'minimize') {
    mainWindow.minimize();
  } else {
    mainWindow.close();
  }
});

ipcMain.on('resize-window', (event, height) => {
  if (mainWindow) {
    // setContentSize is a native binding requiring integer pixels — a stray
    // float or NaN from any renderer call site throws an uncaught exception
    // in the main process, which crashes the entire app (not just the
    // renderer). Guarding here protects every current and future caller in
    // one place, not just whichever call site happened to send bad input
    // this time. See chat discussion Sep 2026.
    const safeHeight = Math.round(Number(height));
    if (!Number.isFinite(safeHeight) || safeHeight <= 0) {
      logger.debugLog(`resize-window: rejected invalid height ${height}`);
      return;
    }
    mainWindow.setContentSize(WIDGET_WIDTH, safeHeight);
  }
});

ipcMain.handle('get-window-position', () => {
  if (mainWindow) {
    return mainWindow.getBounds();
  }
  return null;
});

ipcMain.handle('set-window-position', (event, { x, y }) => {
  if (mainWindow) {
    mainWindow.setPosition(x, y);
    return true;
  }
  return false;
});

ipcMain.on('open-external', (event, url) => {
  // Trust boundary enforcement: duplicate allowlist check in main process
  const allowedDomains = ['claude.ai', 'github.com', 'paypal.me'];
  try {
    const parsedUrl = new URL(url);
    const isAllowed = allowedDomains.some(domain => 
      parsedUrl.hostname === domain || parsedUrl.hostname.endsWith('.' + domain)
    );
    if (isAllowed) {
      shell.openExternal(url);
    } else {
      console.warn(`[Security] Blocked openExternal call to disallowed domain: ${parsedUrl.hostname}`);
    }
  } catch (err) {
    console.warn(`[Security] Blocked openExternal call with invalid URL: ${url}`);
  }
});

ipcMain.handle('get-app-version', () => {
  return app.getVersion();
});

ipcMain.handle('get-usage-history', () => {
  const organizationId = store.get('organizationId');
  const historyKey = organizationId ? `usageHistory_${organizationId}` : 'usageHistory';
  const history = store.get(historyKey, []);
  const cutoff = Date.now() - (CHART_DAYS * 24 * 60 * 60 * 1000);
  return history
    .filter((entry) => entry.timestamp > cutoff)
    .sort((a, b) => a.timestamp - b.timestamp);
});

// Show a native OS desktop notification (Windows toast, macOS NC, Linux libnotify)
ipcMain.on('show-notification', (event, { title, body }) => {
  if (Notification.isSupported()) {
    const n = new Notification({ title, body, silent: false });
    n.show();
  }
});

// Resize window for compact vs normal mode
// Compact: 290px wide, normal: 530px wide. Height stays managed by renderer.
ipcMain.on('set-compact-mode', (event, compact) => {
  if (mainWindow) {
    const bounds = mainWindow.getBounds();
    const width = compact ? COMPACT_WIDTH : WIDGET_WIDTH;
    const height = compact ? getCompactHeight() : WIDGET_HEIGHT;
    mainWindow.setBounds({ x: bounds.x, y: bounds.y, width, height });
  }
});

// Settings handlers
ipcMain.handle('get-session-starter', () => sessionStarter.refreshCloud());
ipcMain.handle('save-session-starter', async (event, config) => {
  try { return { success: true, snapshot: await sessionStarter.save(config) }; }
  catch (error) { return { success: false, error: error.message, snapshot: sessionStarter.snapshot() }; }
});
ipcMain.handle('get-settings', () => {
  return {
    autoStart: store.get('settings.autoStart', false),
    minimizeToTray: store.get('settings.minimizeToTray', false),
    alwaysOnTop: store.get('settings.alwaysOnTop', true),
    theme: store.get('settings.theme', 'dark'),
    warnThreshold: store.get('settings.warnThreshold', 75),
    dangerThreshold: store.get('settings.dangerThreshold', 90),
    timeFormat: store.get('settings.timeFormat', '12h'),
    weeklyDateFormat: store.get('settings.weeklyDateFormat', 'date'),
    usageAlerts: store.get('settings.usageAlerts', true),
    compactMode: store.get('settings.compactMode', false),
    refreshInterval: store.get('settings.refreshInterval', '300'),
    graphVisible: store.get('settings.graphVisible', false),
    expandedOpen: store.get('settings.expandedOpen', false),
    compactSpendOpen: store.get('settings.compactSpendOpen', false),
    showTrayStats: store.get('settings.showTrayStats', false),
    showTaskbarStats: store.get('settings.showTaskbarStats', false)
  };
});

ipcMain.handle('save-settings', async (event, settings) => {
  // Full snapshot on every save, not just a "settings saved" marker - lets
  // consecutive debug-log entries be diffed by hand to see exactly what
  // changed between one Done click and the next.
  logger.debugLog(`Settings saved: ${JSON.stringify(settings)}`);

  const supportsLoginItems = process.platform !== 'linux';
  const autoStart = supportsLoginItems ? settings.autoStart : false;

  store.set('settings.autoStart', autoStart);
  store.set('settings.minimizeToTray', settings.minimizeToTray);
  store.set('settings.alwaysOnTop', settings.alwaysOnTop);
  store.set('settings.theme', settings.theme);
  store.set('settings.warnThreshold', settings.warnThreshold);
  store.set('settings.dangerThreshold', settings.dangerThreshold);
  store.set('settings.timeFormat', settings.timeFormat);
  store.set('settings.weeklyDateFormat', settings.weeklyDateFormat);
  store.set('settings.usageAlerts', settings.usageAlerts);
  store.set('settings.compactMode', settings.compactMode);
  store.set('settings.refreshInterval', settings.refreshInterval);
  store.set('settings.graphVisible', settings.graphVisible);
  store.set('settings.expandedOpen', settings.expandedOpen);
  // Guarded: settings objects cached by the renderer before this field
  // existed would otherwise overwrite the stored value with undefined.
  if (settings.compactSpendOpen !== undefined) {
    store.set('settings.compactSpendOpen', settings.compactSpendOpen);
  }
  store.set('settings.showTrayStats', settings.showTrayStats);
  store.set('settings.showTaskbarStats', settings.showTaskbarStats);

  const isPortable = process.platform === 'win32' && !!process.env.PORTABLE_EXECUTABLE_FILE;

  // openAtLogin is not supported on Linux — Electron silently ignores it.
  // Skip the call entirely to avoid misleading behaviour.
  // Also skip for portable builds — autorun via registry is unreliable when the
  // exe path changes with each version. Users should use shell:startup instead.
  if (supportsLoginItems && !isPortable) {
    app.setLoginItemSettings({
      openAtLogin: autoStart,
      ...(process.platform !== 'darwin' && { path: app.getPath('exe') })
    });
  }

  if (mainWindow) {
    if (process.platform === 'darwin') {
      if (settings.minimizeToTray) { app.dock.hide(); } else { app.dock.show(); }
    } else {
      mainWindow.setSkipTaskbar(settings.minimizeToTray);
    }
    mainWindow.setAlwaysOnTop(settings.alwaysOnTop, 'floating');
  }

  // Experimental, tied to the taskbar-icon-corruption investigation: setSkipTaskbar
  // above and the tray destroy/recreate below are two separate native Windows
  // shell icon-registration calls, previously fired back-to-back in the same
  // tick with zero gap. Theory is Explorer's icon cache can't always keep up
  // with two rapid consecutive calls.
  //
  // Status as of Sep 2026: kept in indefinitely. It's cheap (unnoticeable to
  // the user) and correlates with clean test runs so far, but "correlates
  // with one clean run" is not confirmation - we do not know this is the
  // actual fix, and haven't done a controlled before/after test (repro
  // without it, then confirm clean with it) the way other fixes from this
  // same investigation were validated. Do not read its presence as proof
  // the root cause is understood.
  //
  // The real test is time: if the corruption stays gone for an extended
  // period (months) with this in place, that's supporting evidence, not
  // proof, since plenty of other changes landed in the same window. The
  // only way to actually confirm causation is to deliberately remove this
  // later and watch for recurrence - if corruption comes back, this was
  // load-bearing; if it doesn't, something else fixed it and this can stay
  // removed. Don't strip it out casually without doing that comparison.
  const TRAY_SETTINGS_APPLY_DELAY_MS = 200;
  logger.debugLog(`Pausing ${TRAY_SETTINGS_APPLY_DELAY_MS}ms between setSkipTaskbar and tray icon update`);
  await new Promise((resolve) => setTimeout(resolve, TRAY_SETTINGS_APPLY_DELAY_MS));
  logger.debugLog('Pause complete, proceeding to tray icon update');

  const latestUsageData = store.get('latestUsageData');

  if (!settings.showTrayStats) {
    // Remove tray icons immediately when the setting is turned off from the UI.
    destroyTrayIcons();
  } else {
    // Refresh tray icons immediately with new threshold settings
    if (latestUsageData) {
      updateTrayIcon(latestUsageData);
    } else {
      // Create empty tray icons now; the next usage refresh will draw the stats.
      createTray();
    }
  }

  // Apply the taskbar icon change (or restore the app icon) without waiting
  // for the next refresh. Handles threshold changes too.
  updateTaskbarIcon(latestUsageData);

  return true;
});

// Open a visible BrowserWindow for the user to log in to Claude.ai.
//
// Why we don't embed login directly in the app:
// Claude.ai (via Cloudflare) detects and blocks Electron-embedded logins.
// Instead, we open a standalone browser window, let the user authenticate
// normally, then capture the sessionKey cookie once login completes.
// Do NOT attempt to "fix" this back to an embedded login without verifying
// that Claude.ai/Cloudflare no longer blocks it.
//
// SECURITY: Navigation is restricted to trusted domains (claude.ai and OAuth
// providers) to prevent phishing attacks. Popup windows are blocked. Current
// URL is displayed in the window title bar for transparency.
ipcMain.handle('detect-session-key', async () => {
  const partition = loginPartition();
  const loginSession = sessionForPartition(partition);

  // Clear any leftover sessionKey cookie
  try {
    await loginSession.cookies.remove('https://claude.ai', 'sessionKey');
  } catch (e) { /* ignore */ }

  return new Promise((resolve) => {
    const loginWin = new BrowserWindow({
      width: 1000,
      height: 700,
      title: 'Claude Login - https://claude.ai/login',
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        partition: partition || undefined
      }
    });

    let resolved = false;

    // Security: navigation allowlist. Combines the fixed LOGIN_ALLOWED_DOMAINS
    // list above with any additional domains from the user's own whitelist
    // (see src/domain-whitelist.js) — loaded fresh per login-window open so a
    // --whitelist-add made between launches takes effect without a restart of
    // the whole app, just of the login window itself.
    const userWhitelist = loadWhitelist(baseUserDataPath);

    // Sign-in URLs carry session tokens in their query strings; log the host only.
    const hostOf = (url) => {
      try { return new URL(url).host; } catch (err) { return '(invalid URL)'; }
    };

    // One trust decision for the login window and any sign-in popup it opens.
    const checkLoginUrl = (url) => {
      let hostname;
      try { hostname = new URL(url).hostname; } catch (err) { return { allowed: false }; }
      if (GOOGLE_ACCOUNTS_HOST.test(hostname)) return { allowed: true, source: 'builtin' };
      return isHostnameAllowed(hostname, LOGIN_ALLOWED_DOMAINS, userWhitelist);
    };

    const guardNavigation = (win) => {
      win.webContents.on('will-navigate', (event, url) => {
        const result = checkLoginUrl(url);
        if (!result.allowed) {
          event.preventDefault();
          console.warn('[Security] Blocked login navigation to untrusted domain:', hostOf(url));
        } else {
          if (result.source === 'user') {
            console.log(`[Security] Allowed navigation to ${hostOf(url)} (user-whitelisted via "${result.matchedEntry}")`);
          }
          // Update title bar to show current URL (read-only)
          win.setTitle(`Claude Login - ${url}`);
        }
      });
    };
    guardNavigation(loginWin);

    // Update title on OAuth redirects and in-page navigation
    loginWin.webContents.on('did-navigate', (event, url) => {
      loginWin.setTitle(`Claude Login - ${url}`);
    });

    loginWin.webContents.on('did-navigate-in-page', (event, url) => {
      loginWin.setTitle(`Claude Login - ${url}`);
    });

    // Security: popups only toward trusted domains. claude.ai runs its
    // provider sign-in (Google) in a popup, and denying every popup surfaced
    // on the page as a bare "error during login". about:blank is allowed
    // because a sign-in popup is often opened blank and pointed at the
    // provider afterwards; the did-navigate check below closes it if it lands
    // anywhere untrusted, and it may not open popups of its own.
    loginWin.webContents.setWindowOpenHandler(({ url }) => {
      if (url === 'about:blank' || checkLoginUrl(url).allowed) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: loginWin,
            width: 500,
            height: 650,
            autoHideMenuBar: true,
            webPreferences: { nodeIntegration: false, contextIsolation: true, partition: partition || undefined }
          }
        };
      }
      console.warn('[Security] Blocked popup window from login page:', hostOf(url));
      return { action: 'deny' };
    });

    loginWin.webContents.on('did-create-window', (popup) => {
      guardNavigation(popup);
      popup.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      popup.webContents.on('did-navigate', (event, url) => {
        if (!checkLoginUrl(url).allowed) {
          console.warn('[Security] Closed login popup on untrusted domain:', hostOf(url));
          popup.close();
        }
      });
    });

    // Listen for sessionKey cookie being set after login
    const onCookieChanged = (event, cookie, cause, removed) => {
      if (
        cookie.name === 'sessionKey' &&
        cookie.domain.includes('claude.ai') &&
        !removed &&
        cookie.value
      ) {
        resolved = true;
        loginSession.cookies.removeListener('changed', onCookieChanged);
        loginWin.close();
        resolve({ success: true, sessionKey: cookie.value });
      }
    };

    loginSession.cookies.on('changed', onCookieChanged);

    loginWin.on('closed', () => {
      loginSession.cookies.removeListener('changed', onCookieChanged);
      if (!resolved) {
        resolve({ success: false, error: 'Login window closed' });
      }
    });

    loginWin.loadURL('https://claude.ai/login');
  });
});

// Fetches and JSON-parses a GitHub API path. Resolves null on any failure
// (network error, timeout, non-JSON body) rather than rejecting, so callers
// can treat "couldn't check" the same as "nothing new" without a try/catch.
function fetchGithubJson(path) {
  return new Promise((resolve) => {
    const options = {
      hostname: 'api.github.com',
      path,
      method: 'GET',
      headers: {
        'User-Agent': 'claude-usage-widget',
        'Accept': 'application/vnd.github+json'
      },
      timeout: 5000
    };
    const req = https.request(options, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch { resolve(null); }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.end();
  });
}

// Check GitHub releases for a newer version. Runs the stable-release check
// for everyone; if the local build is itself a pre-release and no stable
// update supersedes it, also checks for a newer pre-release specifically —
// GitHub's /releases/latest endpoint never returns pre-releases, so that
// requires a second call to the plural /releases endpoint, which returns
// every release (stable and pre-release) with a "prerelease" boolean.
ipcMain.handle('check-for-update', async () => {
  const current = app.getVersion();

  const latest = await fetchGithubJson(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`);
  const latestTag = (latest?.tag_name || '').replace(/^v/, '');
  if (latestTag && isNewerVersion(latestTag, current)) {
    store.set('updateBannerVisible', true);
    return { hasUpdate: true, version: latestTag };
  }

  // 'dev' is the constant placeholder version checked into develop itself —
  // not a numbered pre-release track like rc/beta. A dev-branch runner is
  // always at least as new as whatever RC was last cut from develop, so
  // "there's a newer pre-release" would be backwards information for them.
  const localVersion = parseVersion(current);
  if (localVersion.preRelease !== null && localVersion.preReleaseLabel !== 'dev') {
    const all = await fetchGithubJson(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases`);
    const newestPreRelease = Array.isArray(all) ? all.find((r) => r.prerelease) : null;
    const preTag = (newestPreRelease?.tag_name || '').replace(/^v/, '');
    if (preTag && isNewerPreRelease(preTag, current)) {
      store.set('updateBannerVisible', true);
      return { hasUpdate: true, version: preTag };
    }
  }

  store.set('updateBannerVisible', false);
  return { hasUpdate: false, version: null };
});

// Parses "1.7.6-rc.10" into comparable parts. preReleaseNum is parsed as an
// integer specifically so "rc.10" sorts after "rc.9" — comparing the raw
// preRelease string ("rc.10" vs "rc.9") breaks past single digits.
function parseVersion(ver) {
  const [mainVer, preRelease] = ver.split('-');
  const parts = mainVer.split('.').map(Number);
  let preReleaseLabel = null;
  let preReleaseNum = 0;
  if (preRelease) {
    const match = preRelease.match(/^([a-zA-Z]+)\.?(\d+)?$/);
    if (match) {
      preReleaseLabel = match[1];
      preReleaseNum = match[2] ? parseInt(match[2], 10) : 0;
    } else {
      preReleaseLabel = preRelease; // unrecognized suffix format — fall back to raw string
    }
  }
  return {
    major: parts[0] || 0,
    minor: parts[1] || 0,
    patch: parts[2] || 0,
    preRelease: preRelease || null,
    preReleaseLabel,
    preReleaseNum
  };
}

// Returns 1 if a > b, -1 if a < b, 0 if equal. A stable version (no
// preRelease) outranks any pre-release of the same major.minor.patch.
function compareVersions(a, b) {
  if (a.major !== b.major) return a.major > b.major ? 1 : -1;
  if (a.minor !== b.minor) return a.minor > b.minor ? 1 : -1;
  if (a.patch !== b.patch) return a.patch > b.patch ? 1 : -1;
  if (a.preRelease === null && b.preRelease === null) return 0;
  if (a.preRelease === null) return 1;
  if (b.preRelease === null) return -1;
  if (a.preReleaseLabel !== b.preReleaseLabel) {
    return a.preReleaseLabel > b.preReleaseLabel ? 1 : -1; // e.g. rc vs beta — not currently used, but won't crash
  }
  return a.preReleaseNum > b.preReleaseNum ? 1 : (a.preReleaseNum < b.preReleaseNum ? -1 : 0);
}

// Used for the stable-release check that runs for every user. Never
// surfaces a pre-release as an update, regardless of what the local build is.
function isNewerVersion(remote, local) {
  try {
    const r = parseVersion(remote);
    if (r.preRelease !== null) return false;
    return compareVersions(r, parseVersion(local)) > 0;
  } catch { return false; }
}

// Only meaningful when the local build is itself a pre-release. Compares
// remote against local including the pre-release number, so an rc.2 user is
// correctly notified about rc.3 (numeric comparison, not string comparison —
// see parseVersion). Also correctly surfaces a newer pre-release for a later
// major/minor/patch, not just a higher rc number on the same base version.
function isNewerPreRelease(remote, local) {
  try {
    const l = parseVersion(local);
    if (l.preRelease === null) return false;
    return compareVersions(parseVersion(remote), l) > 0;
  } catch { return false; }
}

ipcMain.handle('fetch-usage-data', async (event, options = {}) => {
  // Use the same credential retrieval logic as get-credentials
  const sessionKey = getStoredSessionKey();

  const organizationId = store.get('organizationId');

  if (!sessionKey || !organizationId) {
    throw new Error('Missing credentials');
  }

  // Pin the account for this whole request, in case it changes mid-flight
  const accountId = accounts.getActive()?.id;
  const partition = accounts.activePartition();

  // Ensure cookie is set
  await setSessionCookie(sessionKey, partition);

  // Conditional API polling: Only fetch overage/prepaid if the expand panel is open
  // or if compact mode is disabled (normal mode). This reduces API calls when the
  // user won't see the extra usage data anyway.
  // If forceExtended is passed (e.g., when user clicks expand), use that instead of saved setting
  const expandedOpen = options.forceExtended !== undefined ? options.forceExtended : store.get('settings.expandedOpen', false);
  const compactMode = store.get('settings.compactMode', false);
  // Compact mode forces the main expanded panel closed, so spend/credit
  // endpoints are additionally polled while the compact spend row is toggled
  // open. Collapsed compact mode does not poll the extended endpoints at all.
  const compactSpendOpen = compactMode && store.get('settings.compactSpendOpen', false);
  const shouldFetchExtended = expandedOpen || compactSpendOpen;

  const usageUrl = `https://claude.ai/api/organizations/${organizationId}/usage`;
  const overageUrl = `https://claude.ai/api/organizations/${organizationId}/overage_spend_limit`;
  const prepaidUrl = `https://claude.ai/api/organizations/${organizationId}/prepaid/credits`;

  // Build URL array based on UI state
  const urls = [usageUrl];
  if (shouldFetchExtended) {
    urls.push(overageUrl, prepaidUrl);
    debugLog('[Conditional Polling] Fetching extended data (overage + prepaid) - panel is visible');
  } else {
    debugLog('[Conditional Polling] Skipping extended data - panel not visible');
  }

  // Fetch endpoints sequentially using a single reused BrowserWindow.
  // This reduces memory overhead compared to creating 3 separate windows.
  // Usage is always required; overage and prepaid are conditional based on UI state.
  //
  // Retry policy: transient rate-limit responses (HTTP 429) are retried with
  // exponential backoff (1s, 5s, 30s, each ±25% jitter) — 1 initial attempt
  // plus up to MAX_RETRIES retries, 4 attempts total. Session-bound blocks
  // (Cloudflare challenge, expired cookie, unexpected HTML) are NOT retried —
  // they would just waste time and rate-limit budget on the same failure.
  // (credit: mtspl, PR #114, for the retry design)
  const MAX_RETRIES = 3;
  const BASE_BACKOFF_MS = [1000, 5000, 30000];
  let usageResult, overageResult, prepaidResult;

  let attempt = 0;
  while (attempt <= MAX_RETRIES) {
    try {
      const results = await fetchMultipleViaWindow(urls, { partition });

      // Always have usage result (first in array)
      usageResult = { status: 'fulfilled', value: results[0] };

      // Conditionally map overage/prepaid results
      if (shouldFetchExtended) {
        overageResult = { status: 'fulfilled', value: results[1] };
        prepaidResult = { status: 'fulfilled', value: results[2] };
      } else {
        // Mark as skipped (not an error, just not fetched)
        overageResult = { status: 'skipped', reason: 'UI panel not visible' };
        prepaidResult = { status: 'skipped', reason: 'UI panel not visible' };
      }
      break;
    } catch (error) {
      const isRateLimit = error.message.startsWith('RateLimited');
      const isSessionBound = error.message.startsWith('CloudflareBlocked')
        || error.message.startsWith('CloudflareChallenge')
        || error.message.startsWith('UnexpectedHTML');

      // Session-bound errors: do not retry — propagate immediately so the
      // caller can prompt re-login. Rate-limited: retry with backoff.
      if (!isRateLimit || isSessionBound) {
        usageResult = { status: 'rejected', reason: error };
        overageResult = { status: 'rejected', reason: error };
        prepaidResult = { status: 'rejected', reason: error };
        break;
      }

      if (attempt >= MAX_RETRIES) {
        debugLog(`[Retry] Exhausted ${MAX_RETRIES} retries on rate-limit`);
        usageResult = { status: 'rejected', reason: error };
        overageResult = { status: 'rejected', reason: error };
        prepaidResult = { status: 'rejected', reason: error };
        break;
      }

      const base = BASE_BACKOFF_MS[attempt];
      const jitter = base * (0.75 + Math.random() * 0.5); // ±25%
      debugLog(`[Retry] Rate-limited (attempt ${attempt + 1}/${MAX_RETRIES}); sleeping ${Math.round(jitter)}ms`);
      await new Promise((r) => setTimeout(r, jitter));
      attempt++;
    }
  }

  // A result for an account that is no longer active must not be stored under,
  // or log out, the new one.
  if (accounts.getActive()?.id !== accountId) throw new Error('AccountChanged');

  // Usage endpoint is mandatory
  if (usageResult.status === 'rejected') {
    const error = usageResult.reason;
    debugLog('API request failed:', error.message);
    // Baseline-level (not gated by DEBUG) so a plain, non-debug soak test still
    // captures fetch failures - this is the actual signal for correlating fetch
    // errors with the taskbar/AUMID corruption investigation. Some error types
    // (InvalidJSON/CloudflareBlocked/CloudflareChallenge/UnexpectedHTML/RateLimited)
    // embed up to 200 chars of raw page text in their message (this is what
    // produced the "Salt Lake City / Cloudflare" page-diagram text seen in an
    // earlier console dump) - strip those to just the category. Other types
    // (LoadFailed's Chromium error code, timeouts, SessionExpired) carry no page
    // text and stay in full, since e.g. the QUIC error code is exactly the kind
    // of detail worth keeping.
    const PAGE_TEXT_ERROR_TYPES = ['InvalidJSON', 'CloudflareBlocked', 'CloudflareChallenge', 'UnexpectedHTML', 'RateLimited'];
    const errorType = error.message.split(':')[0];
    const fetchFailureSummary = PAGE_TEXT_ERROR_TYPES.includes(errorType) ? errorType : error.message;
    logger.log(`Fetch failed: ${fetchFailureSummary}`);
    const isBlocked = error.message.startsWith('CloudflareBlocked')
      || error.message.startsWith('CloudflareChallenge')
      || error.message.startsWith('UnexpectedHTML');
    if (isBlocked || errorType === 'SessionExpired') {
      // The account keeps its saved copy; switching back retries it
      accounts.updateActive({ needsLogin: true });
      applyTrayMenu();
    }
    if (isBlocked) {
      store.delete('sessionKey');
      store.delete('organizationId');
      if (mainWindow) {
        mainWindow.webContents.send('session-expired');
      }
      throw new Error('SessionExpired');
    }
    // A RateLimited error that exhausted its retries (or any other
    // unclassified error) falls through here and propagates as-is, keeping
    // the session intact — the user is not forced to re-login for a
    // transient upstream throttle. The error message starts with
    // 'RateLimited:' so the renderer can surface a distinct indicator
    // rather than treating it like a session expiry.
    throw error;
  }

  const data = usageResult.value;

  if (accounts.getActive()?.needsLogin) {
    accounts.updateActive({ needsLogin: false });
    applyTrayMenu();
  }

  // Normalize per-model weekly limits (e.g. Fable) from the `limits` array into
  // synthetic seven_day_<name> top-level fields BEFORE they are stored to
  // history or returned to the renderer, so both consumers share one source of
  // truth. Must run before storeUsageHistory() and before `return data`.
  normalizeUsageLimits(data);

  // Merge overage spending data into data.extra_usage
  if (overageResult.status === 'fulfilled' && overageResult.value) {
    const overage = overageResult.value;
    // /usage already carries the signed-in member's own extra_usage figures
    // (monthly_limit / used_credits, minor units). /overage_spend_limit is the
    // organization-wide cap, so on Enterprise/Team seats it reports the org
    // total instead of the individual limit shown on claude.ai. Prefer the
    // member figures whenever /usage provides a numeric monthly_limit, and
    // fall back to the org endpoint only when it does not.
    const personal = data.extra_usage;
    const hasPersonal = !!personal && typeof personal.monthly_limit === 'number';
    const limit = hasPersonal
      ? personal.monthly_limit
      : (overage.monthly_credit_limit ?? overage.spend_limit_amount_cents);
    const used = hasPersonal
      ? personal.used_credits
      : (overage.used_credits ?? overage.balance_cents);
    const enabled = hasPersonal
      ? personal.is_enabled !== false
      : (overage.is_enabled !== undefined ? overage.is_enabled : (limit != null));

    if (enabled && typeof limit === 'number' && limit > 0 && typeof used === 'number') {
      data.extra_usage = {
        utilization: (used / limit) * 100,
        resets_at: null,
        used_cents: used,
        limit_cents: limit,
        is_enabled: true,
        currency: (hasPersonal && personal.currency) || overage.currency || 'USD',
      };
    } else if (!enabled) {
      // Extra usage is off — still pass the flag so the renderer can show status
      if (!data.extra_usage) data.extra_usage = {};
      data.extra_usage.is_enabled = false;
      data.extra_usage.currency = overage.currency || 'USD';
    }
  } else {
    debugLog('Overage fetch skipped or failed:', overageResult.reason?.message || 'no data');
  }

  // Merge prepaid balance into data.extra_usage
  if (prepaidResult.status === 'fulfilled' && prepaidResult.value) {
    const prepaid = prepaidResult.value;
    if (typeof prepaid.amount === 'number') {
      if (!data.extra_usage) data.extra_usage = {};
      data.extra_usage.balance_cents = prepaid.amount;
      // Use prepaid currency if overage didn't already set one
      if (!data.extra_usage.currency && prepaid.currency) {
        data.extra_usage.currency = prepaid.currency;
      }

      // Credit clarity: split promotional vs purchased tranches so the
      // renderer can show "money at risk" and expiry warnings.
      const sumTranches = (arr) => Array.isArray(arr)
        ? arr.reduce((s, t) => s + (t.remaining_amount_minor_units || 0), 0)
        : null;
      const promoCents = sumTranches(prepaid.promo_tranches);
      const paidCents = sumTranches(prepaid.tranches);
      if (promoCents != null) data.extra_usage.promo_cents = promoCents;
      if (paidCents != null) data.extra_usage.paid_cents = paidCents;

      if (prepaid.next_expires_at) {
        data.extra_usage.next_expires_at = prepaid.next_expires_at;
        // Amount expiring at that date = sum of all tranches sharing it
        const allTranches = [
          ...(Array.isArray(prepaid.promo_tranches) ? prepaid.promo_tranches : []),
          ...(Array.isArray(prepaid.tranches) ? prepaid.tranches : []),
        ];
        data.extra_usage.next_expiry_cents = allTranches
          .filter((t) => t.expires_at === prepaid.next_expires_at)
          .reduce((s, t) => s + (t.remaining_amount_minor_units || 0), 0);
      }
    }
  } else {
    debugLog('Prepaid fetch skipped or failed:', prepaidResult.reason?.message || 'no data');
  }

  storeUsageHistory(data);

  // Force the meter to 100%/critical if credit spend increased since the last
  // poll while the reported percentage is already near the ceiling — see
  // detectActiveCreditSpend for the full reasoning. Deliberately AFTER
  // storeUsageHistory(), not before: the history graph keeps the true
  // reported percentages, only the live display/icons get the correction.
  // The comparison value is per-organization, since credit spend is
  // org-scoped, not per-user or per-installation.
  {
    const organizationId = store.get('organizationId');
    const creditSpendKey = organizationId
      ? `previousUsedCents_${organizationId}`
      : 'previousUsedCents';
    const previousUsedCents = store.get(creditSpendKey, null);
    const result = detectActiveCreditSpend(data, previousUsedCents);
    store.set(creditSpendKey, result.usedCents);
  }

  // Store latest usage data for settings refresh
  store.set('latestUsageData', data);

  // Update tray and taskbar icons with current usage data
  updateTrayIcon(data);
  updateTaskbarIcon(data);

  // Keep the compact window sized correctly if the Fable row just appeared/disappeared
  if (mainWindow && !mainWindow.isDestroyed() && store.get('settings.compactMode', false)) {
    const bounds = mainWindow.getBounds();
    mainWindow.setBounds({ x: bounds.x, y: bounds.y, width: COMPACT_WIDTH, height: getCompactHeight() });
  }

  // Re-assert always-on-top after hidden BrowserWindows from fetchViaWindow
  // are destroyed — creating/destroying BrowserWindows can temporarily disrupt
  // the main window's z-order on some OS/window manager combinations.
  if (mainWindow && !mainWindow.isDestroyed()) {
    const alwaysOnTop = store.get('settings.alwaysOnTop', true);
    if (alwaysOnTop) {
      mainWindow.setAlwaysOnTop(true, 'floating');
    }
  }

  return data;
});

// App lifecycle
app.whenReady().then(async () => {
  // Restore session cookie if we have stored credentials
  const sessionKey = getStoredSessionKey(' on startup');

  // Turns an existing login into the first account
  accounts.syncFromStore();

  if (sessionKey) {
    await setSessionCookie(sessionKey);
  }

  migrateUsageHistoryKey();
  pruneStaleHistoryKeys();

  createMainWindow();
  sessionStarter.start();
  powerMonitor.on('resume', () => sessionStarter.tick().catch(() => {}));
  // Avoid creating temporary tray icons during startup when tray stats are disabled.
  if (store.get('settings.showTrayStats', false)) {
    createTray();
  }

  // Restore the window to whatever state it was last exited in, instead of
  // always starting fully visible. Only trusted when there's a live tray
  // icon this run to actually verify - if tray creation failed or is
  // disabled, always fall back to showing rather than risk a window the
  // user has no way back into. See captureWindowVisibilityOnExit() for
  // where this gets written.
  const lastVisibility = store.get('state.windowVisibilityOnExit', 'normal');
  const minimizeToTray = store.get('settings.minimizeToTray', false);
  const showTrayStats = store.get('settings.showTrayStats', false);
  if (lastVisibility === 'hidden' && minimizeToTray && showTrayStats && hasTrayIcon()) {
    logger.debugLog('Restoring startup state: hidden (tray verified)');
    // Leave the window unshown - hide() isn't needed on a window created
    // with show: false, but calling it keeps isVisible()/state tracking
    // consistent with the hidden-via-minimize path during the session.
    mainWindow.hide();
  } else if (lastVisibility === 'minimized') {
    logger.debugLog('Restoring startup state: minimized');
    // No show() here on purpose - it fired a native 'focus' event, which
    // triggers showMainWindowSmart(), which triggered a 'restore' event,
    // which called showMainWindowSmart() again and undid the minimize
    // entirely (confirmed via debug log: the very next exit capture on
    // that session read back isVisible=true, isMinimized=false). The
    // window already exists (created with show: false) - minimize()
    // alone is enough to give it a minimized taskbar presence.
    mainWindow.minimize();
  } else {
    if (lastVisibility === 'hidden') {
      logger.debugLog('Startup state was hidden but tray unavailable this run - showing window instead');
    }
    mainWindow.show();
  }

  // Show the last known usage on the taskbar immediately instead of waiting
  // for the first refresh to come back.
  updateTaskbarIcon(store.get('latestUsageData'));

  // Clear any stale Jump List tasks from earlier builds (the removed
  // taskbar "Center App" task). Windows caches setUserTasks() entries
  // against the AppUserModelID independently of whether the app still
  // calls it, so simply removing the code that set it isn't enough.
  if (process.platform === 'win32') {
    app.setUserTasks([]);
  }

  // Apply persisted settings
  const alwaysOnTop = store.get('settings.alwaysOnTop', true);
  if (mainWindow) {
    if (process.platform === 'darwin') {
      if (minimizeToTray) app.dock.hide();
    } else {
      if (minimizeToTray) mainWindow.setSkipTaskbar(true);
    }
    mainWindow.setAlwaysOnTop(alwaysOnTop, 'floating');
  }

  // Periodic always-on-top re-assertion to recover from z-order disruptions
  // (hidden window spawns, window manager shortcuts, alt-tab, etc.)
  setInterval(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      // Skip entirely while hidden or minimized - there's no visible z-order
      // to defend on a window that isn't on screen, and isAlwaysOnTop() was
      // found to read false in both states (same isVisible()-goes-false-
      // while-minimized quirk that broke the exit-visibility capture), so
      // without this guard the interval would keep calling setAlwaysOnTop()
      // every 5s on a minimized/hidden window - repeated native icon-
      // adjacent calls being exactly the pattern already correlated with
      // taskbar icon corruption elsewhere in this codebase. Confirmed via
      // debug log: a window restored minimized at startup drifted back to
      // isVisible=true/isMinimized=false within ~80s with no user input,
      // matching this interval's cadence.
      if (!mainWindow.isVisible() || mainWindow.isMinimized()) return;

      const alwaysOnTopSetting = store.get('settings.alwaysOnTop', true);
      // Only actually call setAlwaysOnTop() when it's genuinely needed (the
      // window has actually been knocked off top), not unconditionally every
      // 5 seconds regardless of state. Calling it ~720 times/hour regardless
      // was found to correlate with the main window's taskbar icon eventually
      // degrading to the generic Electron icon on a long-running session
      // (see the now-reverted taskbar-stats feature) — checking first means
      // the call only fires on actual disruptions, which should be rare.
      if (alwaysOnTopSetting && !mainWindow.isAlwaysOnTop()) {
        mainWindow.setAlwaysOnTop(true, 'floating');
      }
    }
  }, 5000);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    // Safety net: the 'close' handler above is the primary gate, but if
    // something else ever destroys the window without going through it,
    // don't leave a headless zombie process with no tray icon to recover
    // through. Keep running only when a tray icon actually exists.
    if (!hasTrayIcon()) {
      app.quit();
    }
  }
});

// Fires before any window's 'close' event on every genuine quit path.
// Without this flag, the mainWindow 'close' handler can't tell a real
// quit apart from a click on the close button to just minimize.
app.on('before-quit', () => {
  isQuitting = true;
  logger.log('App quitting');

  sessionStarter.stop();
});

app.on('activate', () => {
  showMainWindowSmart();
});

// Prevent multiple instances
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindowSmart();
  });
}
