// Application state
let credentials = null;
let updateInterval = null;
let countdownInterval = null;
let latestUsageData = null;
let isExpanded = false;
let isCompactMode = false;
let compactSpendOpen = false; // spend row toggled open within compact mode
let _settingsOpenedFromCompact = false;
let usageChart = null;
let graphVisible = false;
let graphWasVisible = false; // preserves graph state across compact mode toggle
let appInitializing = true;  // suppresses _saveViewState during startup restore
let isFetching = false;       // in-flight guard — prevents overlapping fetchUsageData calls
const UPDATE_INTERVAL = 5 * 60 * 1000; // 5 minutes
const WIDGET_HEIGHT_COLLAPSED = 155;
const SESSION_ROW_HEIGHT = 34; // .usage-section height(32) + margin-bottom(2)
const WIDGET_ROW_HEIGHT = 30;
const GRAPH_HEIGHT = 232;

// Elapsed-time ring thresholds (session/weekly/extra-row countdown circles).
// Deliberately hardcoded and independent from the user-configurable
// warnThreshold/dangerThreshold settings below, which describe *usage volume*
// getting close to a limit. Time elapsing toward a reset is a different,
// unrelated metric — nearing 100% elapsed just means the window is about to
// refresh, which is a neutral-to-good thing, not a warning. Reusing the usage
// thresholds/colors here was accidental coupling, not a deliberate choice.
const ELAPSED_AMBER_THRESHOLD = 75;
const ELAPSED_GREEN_THRESHOLD = 90;

// Debug logging — only shows in DevTools (development mode).
// Regular users won't see verbose logs in production.
const DEBUG = (new URLSearchParams(window.location.search)).has('debug');
function debugLog(...args) {
  if (DEBUG) console.log('[Debug]', ...args);
}

// DOM elements
const elements = {
    loadingContainer: document.getElementById('loadingContainer'),
    loginContainer: document.getElementById('loginContainer'),
    noUsageContainer: document.getElementById('noUsageContainer'),
    mainContent: document.getElementById('mainContent'),
    loginStep1: document.getElementById('loginStep1'),
    loginStep2: document.getElementById('loginStep2'),
    autoDetectBtn: document.getElementById('autoDetectBtn'),
    autoDetectError: document.getElementById('autoDetectError'),
    openBrowserLink: document.getElementById('openBrowserLink'),
    nextStepBtn: document.getElementById('nextStepBtn'),
    backStepBtn: document.getElementById('backStepBtn'),
    sessionKeyInput: document.getElementById('sessionKeyInput'),
    connectBtn: document.getElementById('connectBtn'),
    sessionKeyError: document.getElementById('sessionKeyError'),
    refreshBtn: document.getElementById('refreshBtn'),
    graphBtn: document.getElementById('graphBtn'),
    minimizeBtn: document.getElementById('minimizeBtn'),
    closeBtn: document.getElementById('closeBtn'),

    sessionSection: document.getElementById('sessionSection'),
    usedColumnHeader: document.getElementById('usedColumnHeader'),
    sessionPercentage: document.getElementById('sessionPercentage'),
    sessionProgress: document.getElementById('sessionProgress'),
    sessionTimer: document.getElementById('sessionTimer'),
    sessionTimeText: document.getElementById('sessionTimeText'),

    weeklyPercentage: document.getElementById('weeklyPercentage'),
    weeklyProgress: document.getElementById('weeklyProgress'),
    weeklyTimer: document.getElementById('weeklyTimer'),
    weeklyTimeText: document.getElementById('weeklyTimeText'),
    weeklyResetsAt: document.getElementById('weeklyResetsAt'),

    sessionResetsAt: document.getElementById('sessionResetsAt'),

    expandToggle: document.getElementById('expandToggle'),
    expandArrow: document.getElementById('expandArrow'),
    expandSection: document.getElementById('expandSection'),
    extraRows: document.getElementById('extraRows'),
    graphSection: document.getElementById('graphSection'),
    usageChart: document.getElementById('usageChart'),

    settingsBtn: document.getElementById('settingsBtn'),
    settingsOverlay: document.getElementById('settingsOverlay'),
    closeSettingsBtn: document.getElementById('closeSettingsBtn'),
    logoutBtn: document.getElementById('logoutBtn'),
    coffeeBtn: document.getElementById('coffeeBtn'),
    autoStartCol: document.getElementById('autoStartCol'),
    autoStartToggle: document.getElementById('autoStartToggle'),
    autoStartHint: document.getElementById('autoStartHint'),
    minimizeToTrayToggle: document.getElementById('minimizeToTrayToggle'),
    alwaysOnTopToggle: document.getElementById('alwaysOnTopToggle'),
    showTrayStatsToggle: document.getElementById('showTrayStatsToggle'),
    showTaskbarStatsToggle: document.getElementById('showTaskbarStatsToggle'),
    taskbarStatsCol: document.getElementById('taskbarStatsCol'),
    taskbarStatsHint: document.getElementById('taskbarStatsHint'),
    warnThreshold: document.getElementById('warnThreshold'),
    dangerThreshold: document.getElementById('dangerThreshold'),
    themeBtns: document.querySelectorAll('.theme-btn'),
    timeFormat: document.getElementById('timeFormat'),
    weeklyDateFormat: document.getElementById('weeklyDateFormat'),
    refreshInterval: document.getElementById('refreshInterval'),
    orgSelector: document.getElementById('orgSelector'),
    orgSelectorCol: document.getElementById('orgSelectorCol'),
    titleBarLabel: document.getElementById('titleBarLabel'),
    accountBar: document.getElementById('accountBar'),
    accountToggle: document.getElementById('accountToggle'),
    accountButton: document.getElementById('accountButton'),
    accountBadge: document.getElementById('accountBadge'),
    accountName: document.getElementById('accountName'),
    loginStep3: document.getElementById('loginStep3'),
    accountNameInput: document.getElementById('accountNameInput'),
    accountNameBtn: document.getElementById('accountNameBtn'),
    accountNameError: document.getElementById('accountNameError'),
    cancelAddBtn: document.getElementById('cancelAddBtn'),

    updateBanner: document.getElementById('updateBanner'),
    updateBannerText: document.getElementById('updateBannerText'),
    updateBannerDismiss: document.getElementById('updateBannerDismiss'),
    settingsVersionLabel: document.getElementById('settingsVersionLabel'),
    settingsUpdateLink: document.getElementById('settingsUpdateLink'),
    usageAlertsToggle: document.getElementById('usageAlertsToggle'),
    compactModeToggle: document.getElementById('compactModeToggle'),
    compactModeToggleCompact: document.getElementById('compactModeToggleCompact'),
    compactContent: document.getElementById('compactContent'),
    compactCollapseBtn: document.getElementById('compactCollapseBtn'),
    compactExpandBtn: document.getElementById('compactExpandBtn'),
    compactSessionRow: document.getElementById('compactSessionRow'),
    compactSessionFill: document.getElementById('compactSessionFill'),
    compactSessionPct: document.getElementById('compactSessionPct'),
    compactWeeklyFill: document.getElementById('compactWeeklyFill'),
    compactWeeklyPct: document.getElementById('compactWeeklyPct'),
    compactFableRow: document.getElementById('compactFableRow'),
    compactFableFill: document.getElementById('compactFableFill'),
    compactFablePct: document.getElementById('compactFablePct'),
    compactSpendToggle: document.getElementById('compactSpendToggle'),
    compactSpendArrow: document.getElementById('compactSpendArrow'),
    compactSpendRow: document.getElementById('compactSpendRow'),
    compactSpendFill: document.getElementById('compactSpendFill'),
    compactSpendPct: document.getElementById('compactSpendPct'),
    compactSettingsOverlay: document.getElementById('compactSettingsOverlay'),
    closeCompactSettingsBtn: document.getElementById('closeCompactSettingsBtn')
};

// Populate organization selector dropdown
function populateOrgSelector(organizations, selectedOrgId) {
    if (!organizations || organizations.length === 0) {
        // No orgs - hide selector column
        elements.orgSelectorCol.style.display = 'none';
        return;
    }

    // Only show selector if user has multiple chat orgs
    if (organizations.length > 1) {
        elements.orgSelectorCol.style.display = '';  // Show column (use default flex display)
        
        // Clear existing options
        elements.orgSelector.innerHTML = '';
        
        // Add each org as an option
        organizations.forEach(org => {
            const option = document.createElement('option');
            option.value = org.id;
            option.textContent = `${org.name}${org.isTeam ? ' (Team)' : ' (Personal)'}`;
            if (org.id === selectedOrgId) {
                option.selected = true;
            }
            elements.orgSelector.appendChild(option);
        });
    } else {
        // Single org - hide selector column
        elements.orgSelectorCol.style.display = 'none';
    }
}

// Handle organization change
async function handleOrgChange() {
    const newOrgId = elements.orgSelector.value;
    if (newOrgId && newOrgId !== credentials.organizationId) {
        try { await window.electronAPI.saveCredentials({ ...credentials, organizationId: newOrgId }); }
        catch (error) {
            elements.orgSelector.value = credentials.organizationId;
            document.getElementById('sessionStartStatus').hidden = false;
            document.getElementById('sessionStartStatus').textContent = error.message;
            resizeSettingsPanel();
            return;
        }
        credentials.organizationId = newOrgId;
        await loadSessionStarterSettings();
        // Refresh usage data with new org
        await fetchUsageData();
    }
}

// ── Accounts ────────────────────────────────────────────────
let addingAccount = false;
let newAccountLogin = null; // validated login waiting for its name
let renamingAccount = false;

// Adding and renaming both borrow the login screen
const accountScreenOpen = () => addingAccount || renamingAccount;

async function refreshAccountBar() {
    const summary = await window.electronAPI.getAccountSummary();
    const active = summary.accounts.find(a => a.active);
    const loggedIn = !!(credentials.sessionKey && credentials.organizationId);
    // On the login screen the bar only helps if there is another account to pick
    const visible = !accountScreenOpen() && !!active && (loggedIn || summary.accounts.length > 1);
    elements.accountBar.hidden = !visible;
    if (!loggedIn && !accountScreenOpen()) {
        document.querySelector('#loginStep1 .step-text h3').textContent =
            active?.needsLogin ? `Sign in to ${active.name} again` : 'Connect to Claude.ai';
    }
    if (!visible) return;
    elements.accountBar.classList.toggle('open', summary.open);
    elements.accountBar.classList.toggle('multi', summary.accounts.length > 1);
    elements.accountToggle.title = summary.open ? 'Hide account' : 'Show account';
    elements.accountButton.title = `${active.name} (switch account)`;
    elements.accountBadge.textContent = active.initials;
    elements.accountBadge.style.background = active.color;
    elements.accountName.textContent = active.name;
}

async function toggleAccountBar() {
    const open = !elements.accountBar.classList.contains('open');
    await window.electronAPI.setAccountBarOpen(open);
    await refreshAccountBar();
}

// Reuses the login screen. Cancelling or finishing reloads the window, which
// restores compact mode and everything else from saved settings.
async function startAddAccount() {
    await window.electronAPI.beginAddAccount();
    addingAccount = true;
    showLoginRequired();
    elements.autoDetectError.textContent = '';
    document.querySelector('#loginStep1 .step-text h3').textContent = 'Add a Claude account';
    elements.cancelAddBtn.style.display = 'block';
}

function showNameStep(sessionKey, validation) {
    newAccountLogin = {
        sessionKey,
        organizationId: validation.organizationId,
        organizations: validation.organizations || []
    };
    showNameField(validation.suggestedName || '');
}

function showNameField(value) {
    elements.loginStep1.style.display = 'none';
    elements.loginStep2.style.display = 'none';
    elements.loginStep3.style.display = 'block';
    elements.accountNameError.textContent = '';
    elements.accountNameInput.value = value;
    elements.accountNameInput.focus();
    elements.accountNameInput.select();
}

async function startRenameAccount() {
    const active = (await window.electronAPI.getAccountSummary()).accounts.find(a => a.active);
    if (!active) return;
    renamingAccount = true;
    showLoginRequired();
    document.querySelector('#loginStep3 h3').textContent = 'Rename account';
    elements.accountNameBtn.textContent = 'Save';
    elements.cancelAddBtn.textContent = 'Cancel';
    elements.cancelAddBtn.style.display = 'block';
    showNameField(active.name);
}

async function confirmAccountName() {
    if ((!renamingAccount && !newAccountLogin) || elements.accountNameBtn.disabled) return;
    const name = elements.accountNameInput.value;
    if (renamingAccount && !name.trim()) {
        elements.accountNameError.textContent = 'Enter a name for this account.';
        return;
    }
    elements.accountNameBtn.disabled = true;
    try {
        if (renamingAccount) await window.electronAPI.renameAccount(name);
        else await window.electronAPI.confirmAddAccount({ ...newAccountLogin, name });
    } catch (error) {
        elements.accountNameError.textContent = error.message;
        elements.accountNameBtn.disabled = false;
    }
}

function setupAccountListeners() {
    elements.accountToggle.addEventListener('click', toggleAccountBar);
    elements.accountButton.addEventListener('click', () => window.electronAPI.showAccountMenu());
    elements.accountNameBtn.addEventListener('click', confirmAccountName);
    elements.accountNameInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') confirmAccountName();
    });
    elements.cancelAddBtn.addEventListener('click', () => window.electronAPI.cancelAddAccount());
    window.electronAPI.onAddAccountRequested(startAddAccount);
    window.electronAPI.onRenameAccountRequested(startRenameAccount);
}

// Initialize
async function init() {
    setupEventListeners();
    setupAccountListeners();

    const profileName = await window.electronAPI.getProfileName();
    if (profileName && elements.titleBarLabel) {
        elements.titleBarLabel.textContent = `Claude Usage — ${profileName}`;
    }

    credentials = await window.electronAPI.getCredentials();

    // Apply saved theme and load thresholds immediately
    const settings = await window.electronAPI.getSettings();
    window._cachedSettings = settings;
    applyTheme(settings.theme);
    if (window.electronAPI.platform === 'darwin') {
        document.getElementById('trayLabel').textContent = 'Hide from Dock';
    }
    warnThreshold = settings.warnThreshold;
    dangerThreshold = settings.dangerThreshold;
    compactSpendOpen = !!settings.compactSpendOpen;
    applyCompactSpendRow();
    await refreshCloseButton();

    // Restore compact mode from saved settings
    if (settings.compactMode) {
        applyCompactMode(true);
    } else {
        // Ensure compact overlay is hidden in normal mode
        if (elements.compactSettingsOverlay) elements.compactSettingsOverlay.style.display = 'none';
    }

    // Restore graph visibility
    if (settings.graphVisible) {
        if (!settings.compactMode) {
            // Normal mode — show graph immediately
            graphVisible = true;
            elements.graphBtn.classList.add('active');
            elements.graphSection.style.display = 'block';
        } else {
            // Compact mode — store so it restores when exiting compact
            graphWasVisible = true;
        }
    }

    // Restore expanded state
    if (settings.expandedOpen) {
        isExpanded = true;
        elements.expandArrow.classList.add('expanded');
        elements.expandSection.style.display = 'block';
    }

    if (credentials.sessionKey && credentials.organizationId) {
        // Populate org selector if user has multiple orgs
        if (credentials.organizations && credentials.organizations.length > 0) {
            populateOrgSelector(credentials.organizations, credentials.organizationId);
        }
        showMainContent();
        await fetchUsageData();
        startAutoUpdate();
    } else {
        showLoginRequired();
    }

    // Populate version label then check for updates after a short delay
    const version = await window.electronAPI.getAppVersion();
    if (elements.settingsVersionLabel) {
        elements.settingsVersionLabel.textContent = `Application Version: v${version}`;
    }
    setTimeout(checkForUpdate, 2000);
    // Also check once every 24 hours for users who never close the app
    setInterval(checkForUpdate, 24 * 60 * 60 * 1000);

    // Startup restore complete — allow _saveViewState to persist changes
    appInitializing = false;
}

// Event Listeners
function setupEventListeners() {
    // Step 1: Login via BrowserWindow
    elements.autoDetectBtn.addEventListener('click', handleAutoDetect);

    // Step navigation
    elements.nextStepBtn.addEventListener('click', () => {
        elements.loginStep1.style.display = 'none';
        elements.loginStep2.style.display = 'block';
        elements.sessionKeyInput.focus();
    });

    elements.backStepBtn.addEventListener('click', () => {
        elements.loginStep2.style.display = 'none';
        elements.loginStep1.style.display = 'flex';
        elements.sessionKeyError.textContent = '';
    });

    // Open browser link in step 2
    elements.openBrowserLink.addEventListener('click', (e) => {
        e.preventDefault();
        window.electronAPI.openExternal('https://claude.ai');
    });

    // Step 2: Manual sessionKey connect
    elements.connectBtn.addEventListener('click', handleConnect);
    elements.sessionKeyInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') handleConnect();
        elements.sessionKeyError.textContent = '';
    });

    elements.refreshBtn.addEventListener('click', async () => {
        debugLog('Refresh button clicked');
        elements.refreshBtn.classList.add('spinning');
        await fetchUsageData();
        elements.refreshBtn.classList.remove('spinning');
    });

    elements.graphBtn.addEventListener('click', async () => {
        graphVisible = !graphVisible;
        elements.graphBtn.classList.toggle('active', graphVisible);
        elements.graphSection.style.display = graphVisible ? 'block' : 'none';
        if (graphVisible) {
            await loadChart();
        }
        if (!isCompactMode) resizeWidget();
        _saveViewState();
    });

    elements.minimizeBtn.addEventListener('click', () => {
        window.electronAPI.minimizeWindow();
    });

    elements.closeBtn.addEventListener('click', () => {
        window.electronAPI.closeWindow();
    });

    // Expand/collapse toggle
    elements.expandToggle.addEventListener('click', async () => {
        const wasExpanded = isExpanded;
        isExpanded = !isExpanded;
        elements.expandArrow.classList.toggle('expanded', isExpanded);
        elements.expandSection.style.display = isExpanded ? 'block' : 'none';
        if (graphVisible) {
            loadChart();
        }
        resizeWidget();
        
        // CRITICAL: Update expandedOpen setting IMMEDIATELY (no debounce) to prevent race condition
        // If we wait for the debounced save, auto-refresh might fetch with stale expandedOpen=false
        const settings = window._cachedSettings || await window.electronAPI.getSettings();
        settings.expandedOpen = isExpanded;
        window._cachedSettings = settings;
        await window.electronAPI.saveSettings(settings);
        
        // Trigger immediate fetch if panel was just opened (collapsed → expanded)
        // This ensures fresh overage/prepaid data is available when user expands the panel
        // Pass forceExtended to bypass any cached setting and fetch extended data immediately
        if (!wasExpanded && isExpanded) {
            debugLog('[Conditional Polling] Panel expanded - triggering immediate fetch with extended data');
            await fetchUsageData({ forceExtended: true });
        }
    });

    // Settings close
    elements.closeSettingsBtn.addEventListener('click', async () => {
        if (elements.closeSettingsBtn.disabled) return;
        elements.closeSettingsBtn.disabled = true;
        elements.closeSettingsBtn.textContent = 'Saving…';
        document.querySelectorAll('.session-starter input, .session-starter select').forEach(input => { input.disabled = true; });
        try {
            await saveSessionStarterSettings();
            await saveSettings();
        } catch (error) {
            document.getElementById('sessionStartStatus').hidden = false;
            document.getElementById('sessionStartStatus').textContent = error.message;
            document.getElementById('sessionStartStatus').classList.add('error');
            resizeSettingsPanel();
            return;
        } finally {
            elements.closeSettingsBtn.disabled = false;
            elements.closeSettingsBtn.textContent = 'Save';
            document.querySelectorAll('.session-starter input, .session-starter select').forEach(input => { input.disabled = false; });
        }
        elements.settingsOverlay.style.display = 'none';
        if (_settingsOpenedFromCompact) {
            _settingsOpenedFromCompact = false;
            if (isCompactMode) {
                window.electronAPI.setCompactMode(true);
            } else {
                resizeWidget();
            }
        } else if (!isCompactMode) {
            resizeWidget();
        }
        startAutoUpdate();
    });

    elements.logoutBtn.addEventListener('click', async () => {
        try {
            // Another account took over: the window is already reloading
            if ((await window.electronAPI.deleteCredentials()).switched) return;
        }
        catch (error) {
            document.getElementById('sessionStartStatus').hidden = false;
            document.getElementById('sessionStartStatus').textContent = `Could not log out: ${error.message}`;
            document.getElementById('sessionStartStatus').classList.add('error');
            resizeSettingsPanel();
            return;
        }
        credentials = { sessionKey: null, organizationId: null };
        elements.settingsOverlay.style.display = 'none';
        showLoginRequired();
    });

    elements.coffeeBtn.addEventListener('click', () => {
        window.electronAPI.openExternal('https://paypal.me/SlavomirDurej?country.x=GB&locale.x=en_GB');
    });

    // Theme buttons
    elements.themeBtns.forEach(btn => {
        btn.addEventListener('click', () => {
            elements.themeBtns.forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            applyTheme(btn.dataset.theme);
        });
    });

    // Show tray stats / Show taskbar stats / Hide from taskbar are a single
    // three-way relationship. All three listeners funnel into one function
    // (applyTrayTaskbarRules, defined below) instead of each toggle reaching
    // into the others directly - one place decides the resulting state.
    elements.showTrayStatsToggle.addEventListener('change', () => applyTrayTaskbarRules('tray'));
    if (elements.showTaskbarStatsToggle) {
        elements.showTaskbarStatsToggle.addEventListener('change', () => applyTrayTaskbarRules('taskbar'));
    }
    elements.minimizeToTrayToggle.addEventListener('change', () => applyTrayTaskbarRules('hide'));

    // Listen for refresh requests from tray
    window.electronAPI.onRefreshUsage(async () => {
        if (elements.refreshBtn) elements.refreshBtn.classList.add('spinning');
        await fetchUsageData();
        if (elements.refreshBtn) elements.refreshBtn.classList.remove('spinning');
    });

    // Listen for session expiration events (403 errors)
    window.electronAPI.onSessionExpired(() => {
        debugLog('Session expired event received');
        if (accountScreenOpen()) return;
        credentials = { sessionKey: null, organizationId: null };
        showLoginRequired();
    });

    // Update banner
    elements.updateBannerDismiss.addEventListener('click', () => {
        elements.updateBanner.style.display = 'none';
        resizeWidget();
    });
    elements.updateBannerText.addEventListener('click', () => {
        window.electronAPI.openExternal(`https://github.com/SlavomirDurej/claude-usage-widget/releases/latest`);
    });
    elements.settingsUpdateLink.addEventListener('click', () => {
        window.electronAPI.openExternal(`https://github.com/SlavomirDurej/claude-usage-widget/releases/latest`);
    });

    // Compact mode — collapse chevron (normal → compact)
    elements.compactCollapseBtn.addEventListener('click', async () => {
        applyCompactMode(true);
        await _saveCompactSetting(true);
    });

    // Compact mode — expand chevron (compact → normal)
    elements.compactExpandBtn.addEventListener('click', async () => {
        applyCompactMode(false);
        await _saveCompactSetting(false);
    });

    // Compact mode — spend row chevron (show/hide the Spend bar)
    elements.compactSpendToggle.addEventListener('click', async () => {
        compactSpendOpen = !compactSpendOpen;
        applyCompactSpendRow();

        // Persist immediately (not debounced): main's getCompactHeight() reads
        // this setting when re-sizing right below, so it must be stored first.
        const settings = window._cachedSettings || await window.electronAPI.getSettings();
        settings.compactSpendOpen = compactSpendOpen;
        window._cachedSettings = settings;
        await window.electronAPI.saveSettings(settings);

        // Re-assert compact bounds so the window grows/shrinks for the row
        if (isCompactMode) window.electronAPI.setCompactMode(true);

        // Opening the row: fetch fresh spend data right away — collapsed
        // compact mode doesn't poll the spend endpoints, so whatever is in
        // latestUsageData.extra_usage may be stale or missing until this lands
        if (compactSpendOpen) {
            await fetchUsageData({ forceExtended: true });
        }
    });

    // Compact mode toggle in normal settings panel — deferred to Save click

    // Compact mode toggle in compact settings panel — just updates the checkbox, Save applies it
    elements.compactModeToggleCompact.addEventListener('change', () => {
        // No immediate action — Save button reads this value and applies
    });

    // Organization selector — change triggers immediate save and refresh
    elements.orgSelector.addEventListener('change', handleOrgChange);

    // Settings button — always open full settings; if in compact mode, temporarily expand the window first
    elements.settingsBtn.addEventListener('click', async () => {
        stopAutoUpdate();
        if (isCompactMode) {
            _settingsOpenedFromCompact = true;
            window.electronAPI.setCompactMode(false);
        }
        await loadSettings();
        elements.settingsOverlay.style.display = 'flex';
        resizeSettingsPanel();
    });

    // Close compact settings — apply compact toggle value then close
    elements.closeCompactSettingsBtn.addEventListener('click', async () => {
        const compact = elements.compactModeToggleCompact.checked;
        if (compact !== isCompactMode) {
            applyCompactMode(compact);
            await _saveCompactSetting(compact);
        }
        elements.compactSettingsOverlay.style.display = 'none';
        startAutoUpdate();
    });
}

// Handle manual sessionKey connect
async function handleConnect() {
    const sessionKey = elements.sessionKeyInput.value.trim();
    if (!sessionKey) {
        elements.sessionKeyError.textContent = 'Please paste your session key';
        return;
    }

    elements.connectBtn.disabled = true;
    elements.connectBtn.textContent = '...';
    elements.sessionKeyError.textContent = '';

    try {
        const result = await window.electronAPI.validateSessionKey(sessionKey);
        if (result.success && addingAccount) {
            elements.sessionKeyInput.value = '';
            showNameStep(sessionKey, result);
        } else if (result.success) {
            credentials = { 
                sessionKey, 
                organizationId: result.organizationId,
                organizations: result.organizations || []
            };
            await window.electronAPI.saveCredentials(credentials);
            populateOrgSelector(result.organizations || [], result.organizationId);
            elements.sessionKeyInput.value = '';
            showMainContent();
            await fetchUsageData();
            startAutoUpdate();
        } else {
            elements.sessionKeyError.textContent = result.error || 'Invalid session key';
        }
    } catch (error) {
        elements.sessionKeyError.textContent = 'Connection failed. Check your key.';
    } finally {
        elements.connectBtn.disabled = false;
        elements.connectBtn.textContent = 'Connect';
    }
}

// Handle auto-detect from browser cookies
async function handleAutoDetect() {
    elements.autoDetectBtn.disabled = true;
    elements.autoDetectBtn.textContent = 'Waiting...';
    elements.autoDetectError.textContent = '';
    // The login window has to be finished or closed before adding can be cancelled
    elements.cancelAddBtn.disabled = true;

    try {
        const result = await window.electronAPI.detectSessionKey();
        if (!result.success) {
            elements.autoDetectError.textContent = result.error || 'Login failed';
            return;
        }

        // Got sessionKey from login, now validate it
        elements.autoDetectBtn.textContent = 'Validating...';
        const validation = await window.electronAPI.validateSessionKey(result.sessionKey);

        if (validation.success && addingAccount) {
            showNameStep(result.sessionKey, validation);
        } else if (validation.success) {
            credentials = {
                sessionKey: result.sessionKey,
                organizationId: validation.organizationId,
                organizations: validation.organizations || []
            };
            await window.electronAPI.saveCredentials(credentials);
            populateOrgSelector(validation.organizations || [], validation.organizationId);
            showMainContent();
            await fetchUsageData();
            startAutoUpdate();
        } else {
            elements.autoDetectError.textContent = (addingAccount || validation.duplicate) && validation.error
                ? validation.error
                : 'Session invalid. Try again or use Manual →';
        }
    } catch (error) {
        elements.autoDetectError.textContent = error.message || 'Login failed';
    } finally {
        elements.autoDetectBtn.disabled = false;
        elements.autoDetectBtn.textContent = 'Log in';
        elements.cancelAddBtn.disabled = false;
    }
}

// Fetch usage data from Claude API
async function fetchUsageData(options = {}) {
    debugLog('fetchUsageData called');

    // Keep refreshes from replacing the add or rename account screen
    if (accountScreenOpen()) return;

    if (isFetching) {
        debugLog('Fetch already in flight — skipping');
        return;
    }

    if (!credentials.sessionKey || !credentials.organizationId) {
        debugLog('Missing credentials, showing login');
        showLoginRequired();
        return;
    }

    isFetching = true;
    try {
        debugLog('Calling electronAPI.fetchUsageData...');
        const data = await window.electronAPI.fetchUsageData(options);
        debugLog('Received usage data:', data);
        if (accountScreenOpen()) return;
        updateUI(data);
    } catch (error) {
        console.error('Error fetching usage data:', error);
        if (accountScreenOpen()) return;
        if (error.message.includes('SessionExpired') || error.message.includes('Unauthorized')) {
            credentials = { sessionKey: null, organizationId: null };
            showLoginRequired();
        } else {
            debugLog('Failed to fetch usage data');
        }
    } finally {
        isFetching = false;
    }
}


// Update UI with usage data
// Format a cent-based amount with the correct currency symbol.
// Known unambiguous symbols are used; everything else falls back to the
// ISO 4217 code as a suffix so the display is always correct.
function formatCurrency(amountCents, currencyCode) {
  const amount = (amountCents / 100).toFixed(2);
  const symbols = { USD: '$', EUR: '€', GBP: '£' };
  const sym = symbols[currencyCode];
  return sym ? `${sym}${amount}` : `${amount} ${currencyCode || 'USD'}`;
}

// Extra row label mapping for API fields
const EXTRA_ROW_CONFIG = {
    seven_day_sonnet: { label: 'Sonnet (7d)', color: 'sonnet' },
    seven_day_opus: { label: 'Opus (7d)', color: 'opus' },
    seven_day_fable: { label: 'Fable (7d)', color: 'fable' },
    seven_day_cowork: { label: 'Cowork (7d)', color: 'cowork' },
    seven_day_omelette: { label: 'Design (7d)', color: 'design' },
    seven_day_oauth_apps: { label: 'OAuth Apps (7d)', color: 'oauth' },
    extra_usage: { label: 'Extra Usage', color: 'extra' },
};

// Expiry warning thresholds for the credits row (days until next_expires_at)
const CREDIT_EXPIRY_WARN_DAYS = 21;
const CREDIT_EXPIRY_DANGER_DAYS = 7;

// Builds the self-contained Monthly Spend + balance card. Deliberately not
// built from the shared .usage-section grid markup used by session/weekly/
// model rows below — that fixed-column grid fought every attempt to add a
// second line (reset date, disclaimer, balance) without overflowing into
// neighboring columns. See chat discussion Sep 2026 for the two rounds of
// layout bugs that came from patching the grid instead of leaving it.
function buildSpendCard(value, isPaused) {
    const card = document.createElement('div');
    card.className = 'spend-card';

    // Header: label and reset date on one line, opposite ends
    const header = document.createElement('div');
    header.className = 'spend-card-header';

    const label = document.createElement('span');
    label.className = 'spend-card-label';
    if (value.is_enabled === true) {
        const statusTag = document.createElement('span');
        statusTag.className = 'extra-status on';
        statusTag.textContent = 'ON';
        label.appendChild(statusTag);
    } else if (value.is_enabled === false) {
        const statusTag = document.createElement('span');
        statusTag.className = 'extra-status off';
        statusTag.textContent = 'OFF';
        label.appendChild(statusTag);
    }
    label.appendChild(document.createTextNode(' Monthly spend'));
    header.appendChild(label);

    const rowSettings = window._cachedSettings || {};
    const resetSpan = document.createElement('span');
    resetSpan.className = 'spend-card-reset';
    resetSpan.textContent = `Resets ${formatResetsAt(getSpendCapResetIso(), true, rowSettings.timeFormat || '12h', rowSettings.weeklyDateFormat || 'date')}`;
    header.appendChild(resetSpan);
    card.appendChild(header);

    // Bar — a neutral consumption indicator, not styled to look like a bill
    const barWrap = document.createElement('div');
    barWrap.className = 'spend-card-bar-wrap';
    const progressBar = document.createElement('div');
    progressBar.className = 'progress-bar spend-progress-bar';
    const progressFill = document.createElement('div');
    progressFill.className = 'progress-fill extra';
    const utilization = value.utilization || 0;
    progressFill.style.width = `${Math.min(utilization, 100)}%`;

    // Paused overrides warning/danger — a muted bar regardless of utilization
    // is the whole point: it must not look like there's still room just
    // because the cap hasn't been reached.
    if (isPaused) {
        progressFill.classList.add('paused');
    } else if (utilization >= dangerThreshold) {
        progressFill.classList.add('danger');
    } else if (utilization >= warnThreshold) {
        progressFill.classList.add('warning');
    }
    progressBar.appendChild(progressFill);

    // Funding-stops-here marker: the real ceiling is min(cap, balance), not
    // just the cap. Only draw it when balance actually constrains before the
    // cap would (markerPct < 100) — otherwise it's noise.
    if (typeof value.balance_cents === 'number' && value.limit_cents) {
        const markerPct = Math.min(100, (value.balance_cents / value.limit_cents) * 100);
        if (markerPct < 100) {
            const marker = document.createElement('div');
            marker.className = 'funding-stop-marker';
            marker.style.left = `${markerPct}%`;
            marker.title = 'Funding stops here — credit balance runs out before the cap';
            progressBar.appendChild(marker);
        }
    }
    barWrap.appendChild(progressBar);
    card.appendChild(barWrap);

    // Caption: disambiguates usage from a bill, carries the paused reason
    const caption = document.createElement('div');
    caption.className = 'spend-card-caption';
    if (isPaused) {
        caption.classList.add('spend-card-caption-paused');
        let unusedStr = '';
        if (value.limit_cents != null && value.used_cents != null) {
            unusedStr = ` ${formatCurrency(value.limit_cents - value.used_cents, value.currency)} of cap unused, but balance is $0.`;
        }
        caption.textContent = `Paused — add funds to keep going.${unusedStr}`;
    } else if (value.used_cents != null && value.limit_cents != null) {
        let limitStr = formatCurrency(value.limit_cents, value.currency);
        if (value.limit_cents % 100 === 0) limitStr = limitStr.replace('.00', '');
        const usedStr = formatCurrency(value.used_cents, value.currency);
        const coveredNote = (typeof value.balance_cents === 'number' && value.balance_cents > 0)
            ? ' · covered by your credit balance, not charged'
            : '';
        caption.textContent = `${usedStr} used of ${limitStr} cap${coveredNote}`;
    } else {
        caption.textContent = `${Math.round(utilization)}% used`;
    }
    card.appendChild(caption);

    // Balance section — only when we actually have prepaid data
    if (value.balance_cents != null) {
        const divider = document.createElement('div');
        divider.className = 'spend-card-divider';
        card.appendChild(divider);

        const balanceRow = document.createElement('div');
        balanceRow.className = 'spend-card-header spend-card-balance-row';

        const balanceLeft = document.createElement('div');
        balanceLeft.className = 'spend-card-balance-left';
        const balanceLabel = document.createElement('span');
        balanceLabel.className = 'spend-card-label';
        balanceLabel.textContent = 'Available balance';
        const balanceAmount = document.createElement('div');
        balanceAmount.className = 'spend-card-balance-amount';
        balanceAmount.textContent = formatCurrency(value.balance_cents, value.currency);
        balanceLeft.appendChild(balanceLabel);
        balanceLeft.appendChild(balanceAmount);
        balanceRow.appendChild(balanceLeft);

        if (isPaused) {
            const buyLink = document.createElement('span');
            buyLink.className = 'spend-card-buy-link';
            buyLink.textContent = 'Buy usage credits';
            buyLink.addEventListener('click', () => window.electronAPI.openExternal('https://claude.ai/settings/usage'));
            balanceRow.appendChild(buyLink);
        } else if (value.next_expires_at && typeof value.next_expiry_cents === 'number' && value.next_expiry_cents > 0) {
            const daysLeft = Math.ceil((new Date(value.next_expires_at).getTime() - Date.now()) / 86400000);
            if (daysLeft >= 0 && daysLeft <= CREDIT_EXPIRY_WARN_DAYS) {
                const chip = document.createElement('span');
                chip.className = 'credits-chip' + (daysLeft <= CREDIT_EXPIRY_DANGER_DAYS ? ' danger' : '');
                const when = daysLeft <= CREDIT_EXPIRY_DANGER_DAYS
                    ? `in ${daysLeft}d`
                    : new Date(value.next_expires_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
                chip.textContent = `${formatCurrency(value.next_expiry_cents, value.currency)} expires ${when}`;
                chip.title = `Expires ${new Date(value.next_expires_at).toLocaleDateString()}`;
                balanceRow.appendChild(chip);
            }
        }
        card.appendChild(balanceRow);

        if (typeof value.paid_cents === 'number' && value.paid_cents > 0) {
            const split = document.createElement('div');
            split.className = 'credits-split spend-card-split';
            split.textContent = `promo ${formatCurrency(value.promo_cents || 0, value.currency)} / paid ${formatCurrency(value.paid_cents, value.currency)}`;
            card.appendChild(split);
        }
    }

    return card;
}

function buildExtraRows(data) {

    // Don't clear existing rows if we don't have new data to replace them with
    // This preserves the last known state when expanding the panel
    const hasAnyExtendedData = Object.entries(EXTRA_ROW_CONFIG).some(([key, config]) => {
        const value = data[key];
        const hasUtilization = value && value.utilization !== undefined;
        const hasBalance = key === 'extra_usage' && value && value.balance_cents != null;
        return hasUtilization || hasBalance;
    });
    
    // Only rebuild if we have data, otherwise keep existing rows
    if (!hasAnyExtendedData && elements.extraRows.children.length > 0) {
        return; // Keep existing rows
    }
    
    elements.extraRows.innerHTML = '';
    let count = 0;

    for (const [key, config] of Object.entries(EXTRA_ROW_CONFIG)) {
        const value = data[key];
        // extra_usage is valid with utilization OR balance_cents (prepaid only)
        const hasUtilization = value && value.utilization !== undefined;
        const hasBalance = key === 'extra_usage' && value && value.balance_cents != null;
        if (!hasUtilization && !hasBalance) continue;

        // extra_usage renders as its own self-contained card (bar + balance),
        // not through the shared grid-based row markup below — the fixed-
        // column .usage-section grid fought every attempt to add a second
        // line. See chat discussion Sep 2026.
        if (key === 'extra_usage') {
            const isPaused = value.is_enabled === true
                && typeof value.balance_cents === 'number'
                && value.balance_cents <= 0;
            elements.extraRows.appendChild(buildSpendCard(value, isPaused));
            count++;
            continue;
        }

        const utilization = value.utilization || 0;
        const resetsAt = value.resets_at;
        const colorClass = config.color;

        const row = document.createElement('div');
        row.className = 'usage-section';

        const label = document.createElement('span');
        label.className = 'usage-label';
        label.textContent = config.label;
        row.appendChild(label);

        {
            const totalMinutes = key.includes('seven_day') ? 7 * 24 * 60 : 5 * 60;

            const barGroup = document.createElement('div');
            barGroup.className = 'usage-bar-group';
            const progressBar = document.createElement('div');
            progressBar.className = 'progress-bar';
            const progressFill = document.createElement('div');
            progressFill.className = `progress-fill ${colorClass}`;
            progressFill.style.width = `${Math.min(utilization, 100)}%`;
            // Apply warning/danger thresholds — same check the spend row and
            // compact mode already use, previously missing here so every
            // model row (Sonnet, Opus, Fable, etc.) rendered flat regardless
            // of usage level.
            if (utilization >= dangerThreshold) {
                progressFill.classList.add('danger');
            } else if (utilization >= warnThreshold) {
                progressFill.classList.add('warning');
            }
            progressBar.appendChild(progressFill);
            barGroup.appendChild(progressBar);

            const percentage = document.createElement('span');
            percentage.className = 'usage-percentage';
            percentage.textContent = `${Math.round(utilization)}%`;
            barGroup.appendChild(percentage);
            row.appendChild(barGroup);

            const elapsedGroup = document.createElement('div');
            elapsedGroup.className = 'usage-elapsed-group';
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.setAttribute('class', 'mini-timer');
            svg.setAttribute('width', '24');
            svg.setAttribute('height', '24');
            svg.setAttribute('viewBox', '0 0 24 24');
            const circleBg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            circleBg.setAttribute('class', 'timer-bg');
            circleBg.setAttribute('cx', '12');
            circleBg.setAttribute('cy', '12');
            circleBg.setAttribute('r', '10');
            svg.appendChild(circleBg);
            const circleProgress = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
            circleProgress.setAttribute('class', `timer-progress ${colorClass}`);
            circleProgress.setAttribute('cx', '12');
            circleProgress.setAttribute('cy', '12');
            circleProgress.setAttribute('r', '10');
            circleProgress.style.strokeDasharray = '63';
            circleProgress.style.strokeDashoffset = '63';
            svg.appendChild(circleProgress);
            elapsedGroup.appendChild(svg);
            row.appendChild(elapsedGroup);

            const timerText = document.createElement('div');
            timerText.className = 'timer-text';
            timerText.dataset.resets = resetsAt || '';
            timerText.dataset.total = totalMinutes;
            timerText.textContent = '--:--';
            row.appendChild(timerText);

            const resetsText = document.createElement('span');
            resetsText.className = 'resets-at-text';
            if (resetsAt) {
                const settings = window._cachedSettings || {};
                resetsText.textContent = formatResetsAt(resetsAt, true, settings.timeFormat || '12h', settings.weeklyDateFormat || 'date');
            }
            row.appendChild(resetsText);
        }

        elements.extraRows.appendChild(row);
        count++;
    }

    // Hide toggle if no extra rows
    elements.expandToggle.style.display = count > 0 ? 'flex' : 'none';
    if (count === 0 && isExpanded) {
        isExpanded = false;
        elements.expandArrow.classList.remove('expanded');
        elements.expandSection.style.display = 'none';
    }

    return count;
}

function refreshExtraTimers() {
    // Pair each row's timer text with its own circle. Pairing the two
    // querySelectorAll lists by index breaks as soon as a row has a text but
    // no circle (the extra_usage row), which shifts every later row's circle
    // and leaves those timers stuck at --:--.
    elements.extraRows.querySelectorAll('.usage-section').forEach((row) => {
        const textEl = row.querySelector('.timer-text');
        const circleEl = row.querySelector('.timer-progress');
        if (!textEl || !circleEl) return;
        const resetsAt = textEl.dataset.resets;
        const totalMinutes = parseInt(textEl.dataset.total);
        if (resetsAt) {
            updateTimer(circleEl, textEl, resetsAt, totalMinutes);
        }
    });
}

const BANNER_HEIGHT = 28;
const EXPAND_OVERHEAD = 28; // margin-top(12) + padding-top(6) + bottom buffer(10)

function resizeWidget(bannerVisible) {
    // A scheduled ping can refresh usage while Settings is open.
    if (elements.settingsOverlay.style.display !== 'none') {
        resizeSettingsPanel();
        return;
    }
    const hasBanner = bannerVisible !== undefined
        ? bannerVisible
        : elements.updateBanner.style.display !== 'none';
    const bannerOffset = hasBanner ? BANNER_HEIGHT : 0;
    // Measures actual rendered height per child instead of assuming a flat
    // WIDGET_ROW_HEIGHT for all of them. That assumption held while every
    // extra row was a uniform ~30px line, but the spend card is taller and
    // variable (paused state, expiry chip, promo/paid split all add lines).
    // See chat discussion Sep 2026.
    const extraCount = elements.extraRows.children.length;
    let expandedOffset = 0;
    if (isExpanded && extraCount > 0) {
        let childrenHeight = 0;
        for (const child of elements.extraRows.children) {
            childrenHeight += child.getBoundingClientRect().height || WIDGET_ROW_HEIGHT;
        }
        expandedOffset = EXPAND_OVERHEAD + childrenHeight;
    }
    const graphOffset = graphVisible ? GRAPH_HEIGHT : 0;
    const sessionOffset = isSessionLimitRemoved(latestUsageData) ? SESSION_ROW_HEIGHT : 0;
    const totalHeight = WIDGET_HEIGHT_COLLAPSED - sessionOffset + expandedOffset + graphOffset + bannerOffset;
    // setContentSize (behind resizeWindow, main.js) is a native Electron
    // binding requiring integer pixels. getBoundingClientRect().height above
    // returns sub-pixel floats, which setContentSize rejects outright with a
    // "conversion failure" crash — this broke the panel entirely on restart.
    // See chat discussion Sep 2026.
    window.electronAPI.resizeWindow(Math.round(totalHeight));
}

function normalizeUsageData(data) {
    // The synthetic seven_day_<name> fields for scoped weekly limits (e.g.
    // Fable) are produced centrally in main.js (normalize-usage-limits.js), so
    // `data` already carries them here. This renderer step only ensures every
    // scoped model has a matching EXTRA_ROW_CONFIG entry: statically known
    // models (Fable) already do; any unknown model is registered generically
    // (label "<DisplayName> (7d)", fallback color) while keeping extra_usage as
    // the last row so it stays grouped below the model rows.
    for (const limit of (data && data.limits) || []) {
        if (!limit || limit.kind !== 'weekly_scoped' || limit.percent == null) continue;
        const displayName = limit.scope && limit.scope.model && limit.scope.model.display_name;
        if (!displayName) continue;
        const key = 'seven_day_' + String(displayName).toLowerCase().replace(/[^a-z0-9]+/g, '_');
        if (EXTRA_ROW_CONFIG[key]) continue; // already known (e.g. seven_day_fable)
        const extraUsage = EXTRA_ROW_CONFIG.extra_usage;
        delete EXTRA_ROW_CONFIG.extra_usage;
        EXTRA_ROW_CONFIG[key] = { label: `${displayName} (7d)`, color: 'scoped' };
        EXTRA_ROW_CONFIG.extra_usage = extraUsage;
    }
    return data;
}

// Same rule as isSessionLimitRemoved() in src/normalize-usage-limits.js (the
// renderer can't require() it) — keep the two in sync. True only when the
// account has no 5-hour limit at all (Ultra): five_hour is null AND `limits`
// lists a weekly limit but no session entry. A missing `limits` array (legacy
// idle window) or an empty one (new or free account) keeps the Session row.
function isSessionLimitRemoved(data) {
    if (!data || data.five_hour != null || !Array.isArray(data.limits)) return false;
    const has = (group) => data.limits.some((limit) => limit && (limit.kind === group || limit.group === group));
    return has('weekly') && !has('session');
}

// Hide the Current Session row (normal + compact) for accounts without a
// 5-hour limit, instead of showing a permanent 0% with no reset time.
// Height adjustments live in resizeWidget() and main.js getCompactHeight().
function applySessionVisibility(data) {
    const removed = isSessionLimitRemoved(data);
    elements.sessionSection.style.display = removed ? 'none' : '';
    elements.compactSessionRow.style.display = removed ? 'none' : '';
    elements.usedColumnHeader.textContent = removed ? 'Used' : 'Session Used';
}

function updateUI(data) {
    latestUsageData = normalizeUsageData(data);
    applySessionVisibility(latestUsageData);

    showMainContent();
    buildExtraRows(data);
    refreshTimers();
    if (isExpanded) refreshExtraTimers();
    if (!isCompactMode) resizeWidget();
    startCountdown();
    if (graphVisible) {
        loadChart();
    }

    // Update compact bars in parallel if compact mode is active
    if (isCompactMode) updateCompactBars(data);

    // On first load, seed alert flags so we don't fire for thresholds
    // the user can already see when the app starts
    if (isFirstDataLoad) {
        isFirstDataLoad = false;
        seedAlertFlags(data);
    }

    checkUsageAlerts(data);
}

// Fire OS desktop notifications when usage crosses warn/danger thresholds.
// Only fires once per threshold crossing per session window — not on every refresh.
function checkUsageAlerts(data) {
    const settings = window._cachedSettings || {};
    if (!settings.usageAlerts) return;

    const sessionPct = data.five_hour?.utilization || 0;
    const weeklyPct = data.seven_day?.utilization || 0;

    // Reset alert flags when a session window resets (utilization drops back low)
    if (sessionPct < warnThreshold) {
        alertFired.session_warn = false;
        alertFired.session_danger = false;
    }
    if (weeklyPct < warnThreshold) {
        alertFired.weekly_warn = false;
        alertFired.weekly_danger = false;
    }

    // Current Session — danger threshold (check first, higher priority)
    // Capped below 100 so the dedicated "limit reached" notification owns that moment exclusively
    if (sessionPct >= dangerThreshold && sessionPct < 100 && !alertFired.session_danger) {
        alertFired.session_danger = true;
        alertFired.session_warn = true; // suppress warn if we jumped straight to danger
        window.electronAPI.showNotification(
            'Claude Usage Widget',
            `Current Session usage is at ${Math.round(sessionPct)}% — usage is extremely low`
        );
    // Current Session — warn threshold
    } else if (sessionPct >= warnThreshold && sessionPct < 100 && !alertFired.session_warn) {
        alertFired.session_warn = true;
        window.electronAPI.showNotification(
            'Claude Usage Widget',
            `Current Session usage is at ${Math.round(sessionPct)}% — usage is low`
        );
    }

    // Weekly Limit — danger threshold
    // Capped below 100 so the dedicated "limit reached" notification owns that moment exclusively
    if (weeklyPct >= dangerThreshold && weeklyPct < 100 && !alertFired.weekly_danger) {
        alertFired.weekly_danger = true;
        alertFired.weekly_warn = true;
        window.electronAPI.showNotification(
            'Claude Usage Widget',
            `Weekly Limit usage is at ${Math.round(weeklyPct)}% — usage is extremely low`
        );
    // Weekly Limit — warn threshold
    } else if (weeklyPct >= warnThreshold && weeklyPct < 100 && !alertFired.weekly_warn) {
        alertFired.weekly_warn = true;
        window.electronAPI.showNotification(
            'Claude Usage Widget',
            `Weekly Limit usage is at ${Math.round(weeklyPct)}% — usage is low`
        );
    }

    // Combined blocked/available — fires once when the user actually can't use
    // Claude anymore (either window at 100%), and once when it genuinely clears.
    // Single flag by design: if weekly is still at 100% when session resets, isBlocked
    // stays true, so a session-only reset never fires a false "available again".
    // Weekly checked first since it's the more restrictive limit when both are maxed.
    const isBlocked = weeklyPct >= 100 || sessionPct >= 100;
    if (isBlocked && !alertFired.blocked) {
        alertFired.blocked = true;
        if (weeklyPct >= 100) {
            window.electronAPI.showNotification(
                'Weekly limit reached.',
                // Build date and time as separate pieces and join with "at" — formatResetsAt's
                // combined date-day-time mode concatenates them with no connector, which read
                // run-on. Independent of dashboard's weeklyDateFormat setting on purpose.
                `Usage resets on ${formatResetsAt(data.seven_day?.resets_at, true, settings.timeFormat || '12h', 'date-day')} at ${formatResetsAt(data.seven_day?.resets_at, false, settings.timeFormat || '12h', 'date-day')}.`
            );
        } else {
            window.electronAPI.showNotification(
                'Session limit reached.',
                `Usage resets at ${formatResetsAt(data.five_hour?.resets_at, false, settings.timeFormat || '12h', settings.weeklyDateFormat || 'date')}.`
            );
        }
    } else if (!isBlocked && alertFired.blocked) {
        alertFired.blocked = false;
        window.electronAPI.showNotification(
            'Claude Usage Widget',
            'Usage is available again.'
        );
    }
}

// Apply or remove compact mode — switches view, resizes window, syncs all toggles
function applyCompactMode(compact) {
    isCompactMode = compact;

    // Add/remove compact-mode class from body for CSS styling
    if (compact) {
        document.body.classList.add('compact-mode');
    } else {
        document.body.classList.remove('compact-mode');
    }

    // Show/hide the correct content view
    elements.mainContent.style.display = compact ? 'none' : 'block';
    elements.compactContent.style.display = compact ? 'flex' : 'none';

    // Collapse extra rows when entering compact — prevents stale isExpanded state
    if (compact && isExpanded) {
        isExpanded = false;
        elements.expandArrow.classList.remove('expanded');
        elements.expandSection.style.display = 'none';
    }

    if (compact && graphVisible) {
        graphWasVisible = true;
        graphVisible = false;
        elements.graphBtn.classList.remove('active');
        elements.graphSection.style.display = 'none';
    } else if (!compact && graphWasVisible) {
        graphWasVisible = false;
        graphVisible = true;
        elements.graphBtn.classList.add('active');
        elements.graphSection.style.display = 'block';
        loadChart();
    }

    // Show/hide the collapse chevron (only visible in normal mode with data)
    if (elements.compactCollapseBtn) {
        elements.compactCollapseBtn.style.display = compact ? 'none' : 'flex';
    }

    // Hide graph button in compact mode (not applicable); settings and refresh are hidden by CSS
    if (elements.graphBtn) {
        elements.graphBtn.style.display = compact ? 'none' : '';
    }

    // Tell main process to resize the window width
    window.electronAPI.setCompactMode(compact);

    // Sync both settings toggles
    if (elements.compactModeToggle) elements.compactModeToggle.checked = compact;
    if (elements.compactModeToggleCompact) elements.compactModeToggleCompact.checked = compact;

    // Update compact bars if we have data
    if (compact && latestUsageData) updateCompactBars(latestUsageData);
    if (!compact) resizeWidget();

    // Persist graph/expanded state changes caused by compact mode toggle
    _saveViewState();
}

// Update the compact mode progress bars
function updateCompactBars(data) {
    const sessionPct = Math.min(Math.max(data.five_hour?.utilization || 0, 0), 100);
    const weeklyPct = Math.min(Math.max(data.seven_day?.utilization || 0, 0), 100);

    elements.compactSessionFill.style.width = `${sessionPct}%`;
    elements.compactSessionPct.textContent = `${Math.round(sessionPct)}%`;
    elements.compactWeeklyFill.style.width = `${weeklyPct}%`;
    elements.compactWeeklyPct.textContent = `${Math.round(weeklyPct)}%`;

    // Apply warning/danger classes to compact bars
    elements.compactSessionFill.className = 'compact-bar-fill';
    if (sessionPct >= dangerThreshold) elements.compactSessionFill.classList.add('danger');
    else if (sessionPct >= warnThreshold) elements.compactSessionFill.classList.add('warning');

    elements.compactWeeklyFill.className = 'compact-bar-fill weekly';
    if (weeklyPct >= dangerThreshold) elements.compactWeeklyFill.classList.add('danger');
    else if (weeklyPct >= warnThreshold) elements.compactWeeklyFill.classList.add('warning');

    // Fable — only shown when the account has a scoped Fable weekly limit
    // (data.seven_day_fable, normalized centrally by main.js before this ever
    // reaches the renderer — see src/normalize-usage-limits.js)
    if (data.seven_day_fable) {
        const fablePct = Math.min(Math.max(data.seven_day_fable.utilization || 0, 0), 100);
        elements.compactFableRow.style.display = '';
        elements.compactFableFill.style.width = `${fablePct}%`;
        elements.compactFablePct.textContent = `${Math.round(fablePct)}%`;
        elements.compactFableFill.className = 'compact-bar-fill fable';
        if (fablePct >= dangerThreshold) elements.compactFableFill.classList.add('danger');
        else if (fablePct >= warnThreshold) elements.compactFableFill.classList.add('warning');
    } else {
        elements.compactFableRow.style.display = 'none';
    }

    // Spend — only populated while the row is toggled open (collapsed compact
    // mode doesn't poll the spend endpoints, so data.extra_usage may be
    // stale or absent until the row is opened and a fetch completes)
    if (compactSpendOpen && data.extra_usage && data.extra_usage.utilization !== undefined) {
        const spendPct = Math.min(Math.max(data.extra_usage.utilization || 0, 0), 100);
        elements.compactSpendFill.style.width = `${spendPct}%`;
        elements.compactSpendPct.textContent = `${Math.round(spendPct)}%`;
        elements.compactSpendFill.className = 'compact-bar-fill spend';
        if (spendPct >= dangerThreshold) elements.compactSpendFill.classList.add('danger');
        else if (spendPct >= warnThreshold) elements.compactSpendFill.classList.add('warning');
    }
}

// Sync the compact spend chevron + row visibility from compactSpendOpen state
function applyCompactSpendRow() {
    if (!elements.compactSpendToggle) return;
    elements.compactSpendArrow.classList.toggle('expanded', compactSpendOpen);
    elements.compactSpendToggle.title = compactSpendOpen ? 'Hide spend' : 'Show spend';
    elements.compactSpendRow.style.display = compactSpendOpen ? '' : 'none';
}
// Persist compact mode setting without touching the rest of settings — debounced
let _saveCompactTimer = null;
async function _saveCompactSetting(compact) {
    if (_saveCompactTimer) clearTimeout(_saveCompactTimer);
    _saveCompactTimer = setTimeout(async () => {
        const settings = window._cachedSettings || await window.electronAPI.getSettings();
        settings.compactMode = compact;
        window._cachedSettings = settings;
        await window.electronAPI.saveSettings(settings);
    }, 300);
}

// Persist graph/expanded visibility state — debounced to avoid hammering disk on rapid toggles
let _saveViewStateTimer = null;
async function _saveViewState() {
    if (appInitializing) return;
    if (_saveViewStateTimer) clearTimeout(_saveViewStateTimer);
    _saveViewStateTimer = setTimeout(async () => {
        const settings = window._cachedSettings || await window.electronAPI.getSettings();
        settings.graphVisible = graphVisible;
        settings.expandedOpen = isExpanded;
        window._cachedSettings = settings;
        await window.electronAPI.saveSettings(settings);
    }, 300);
}

let sessionResetTriggered = false;
let weeklyResetTriggered = false;
let isFirstDataLoad = true; // used to seed alert flags on startup

// Track which usage alert thresholds have already fired this window
// Prevents repeat notifications on every refresh cycle
// Keys: 'session_warn', 'session_danger', 'weekly_warn', 'weekly_danger', 'blocked'
// Seeded on startup so thresholds already exceeded at launch don't fire immediately
// 'blocked' is a single combined flag (not per-window) — see checkUsageAlerts for why:
// it must stay true if EITHER session or weekly is at 100%, so a session-only reset
// while weekly is still maxed never fires a false "available again" notification.
const alertFired = {
    session_warn: false,
    session_danger: false,
    weekly_warn: false,
    weekly_danger: false,
    blocked: false
};

// Seed alertFired flags based on current utilization at startup.
// Any threshold already exceeded when the app launches is treated as already fired,
// so the user doesn't get a notification for something they can already see.
function seedAlertFlags(data) {
    const sessionPct = data.five_hour?.utilization || 0;
    const weeklyPct = data.seven_day?.utilization || 0;

    if (sessionPct >= dangerThreshold) {
        alertFired.session_danger = true;
        alertFired.session_warn = true;
    } else if (sessionPct >= warnThreshold) {
        alertFired.session_warn = true;
    }

    if (weeklyPct >= dangerThreshold) {
        alertFired.weekly_danger = true;
        alertFired.weekly_warn = true;
    } else if (weeklyPct >= warnThreshold) {
        alertFired.weekly_warn = true;
    }

    // Seed the combined blocked flag the same way — if either is already at 100%
    // when the app launches, don't fire "limit reached" immediately.
    if (sessionPct >= 100 || weeklyPct >= 100) {
        alertFired.blocked = true;
    }
}

function refreshTimers() {
    if (!latestUsageData) return;

    const settings = window._cachedSettings || {};
    const timeFormat = settings.timeFormat || '12h';
    const weeklyDateFormat = settings.weeklyDateFormat || 'date';

    // Session data
    const sessionUtilization = latestUsageData.five_hour?.utilization || 0;
    const sessionResetsAt = latestUsageData.five_hour?.resets_at;

    // Check if session timer has expired and we need to refresh
    if (sessionResetsAt) {
        const sessionDiff = new Date(sessionResetsAt) - new Date();
        if (sessionDiff <= 0 && !sessionResetTriggered) {
            sessionResetTriggered = true;
            debugLog('Session timer expired, triggering refresh...');
            // Wait a few seconds for the server to update, then refresh
            setTimeout(() => {
                fetchUsageData();
                checkForUpdate();
            }, 3000);
        } else if (sessionDiff > 0) {
            sessionResetTriggered = false; // Reset flag when timer is active again
        }
    }

    updateProgressBar(
        elements.sessionProgress,
        elements.sessionPercentage,
        sessionUtilization
    );

    updateTimer(
        elements.sessionTimer,
        elements.sessionTimeText,
        sessionResetsAt,
        5 * 60 // 5 hours in minutes
    );
    elements.sessionResetsAt.textContent = formatResetsAt(sessionResetsAt, false, timeFormat, weeklyDateFormat);
    elements.sessionResetsAt.style.opacity = sessionResetsAt ? '1' : '0.4';

    // Weekly data
    const weeklyUtilization = latestUsageData.seven_day?.utilization || 0;
    const weeklyResetsAt = latestUsageData.seven_day?.resets_at;

    // Check if weekly timer has expired and we need to refresh
    if (weeklyResetsAt) {
        const weeklyDiff = new Date(weeklyResetsAt) - new Date();
        if (weeklyDiff <= 0 && !weeklyResetTriggered) {
            weeklyResetTriggered = true;
            debugLog('Weekly timer expired, triggering refresh...');
            setTimeout(() => {
                fetchUsageData();
            }, 3000);
        } else if (weeklyDiff > 0) {
            weeklyResetTriggered = false;
        }
    }

    updateProgressBar(
        elements.weeklyProgress,
        elements.weeklyPercentage,
        weeklyUtilization,
        true
    );

    updateTimer(
        elements.weeklyTimer,
        elements.weeklyTimeText,
        weeklyResetsAt,
        7 * 24 * 60 // 7 days in minutes
    );
    elements.weeklyResetsAt.textContent = formatResetsAt(weeklyResetsAt, true, timeFormat, weeklyDateFormat);
    elements.weeklyResetsAt.style.opacity = weeklyResetsAt ? '1' : '0.4';
}

function startCountdown() {
    if (countdownInterval) clearInterval(countdownInterval);
    countdownInterval = setInterval(() => {
        refreshTimers();
        if (isExpanded) refreshExtraTimers();
    }, 30000);
}

// Update progress bar
function updateProgressBar(progressElement, percentageElement, value, isWeekly = false) {
    const percentage = Math.min(Math.max(value, 0), 100);

    progressElement.style.width = `${percentage}%`;
    percentageElement.textContent = `${Math.round(percentage)}%`;

    progressElement.classList.remove('warning', 'danger');
    if (percentage >= dangerThreshold) {
        progressElement.classList.add('danger');
    } else if (percentage >= warnThreshold) {
        progressElement.classList.add('warning');
    }
}

// Format reset date for the "Resets At" column
// Session: shows time like "3:59 PM" or "15:59"
// Weekly: shows date like "Mar 13", "Fri Mar 13", or "Fri Mar 13 3:59 PM"
// Computes the ISO timestamp for the prepaid/spend-cap monthly reset (1st of
// next calendar month, local midnight). Not returned by any API field — see
// chat discussion Sep 2026 confirming usage/spend endpoints have no resets_at
// for the cap cycle, unlike five_hour/seven_day/limits[].
function getSpendCapResetIso() {
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return next.toISOString();
}

function formatResetsAt(resetsAt, isWeekly, timeFormat, weeklyDateFormat) {
    if (!resetsAt) return '—';
    const date = new Date(resetsAt);
    const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

    const formatTime = (d) => {
        if (timeFormat === '24h') {
            return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
        } else {
            let hours = d.getHours();
            const minutes = d.getMinutes().toString().padStart(2, '0');
            const ampm = hours >= 12 ? 'PM' : 'AM';
            hours = hours % 12 || 12;
            return `${hours}:${minutes} ${ampm}`;
        }
    };

    if (isWeekly) {
        const dayStr = days[date.getDay()];
        const monthStr = months[date.getMonth()];
        const dayNum = date.getDate();
        const fmt = weeklyDateFormat || 'date';
        if (fmt === 'date-day') return `${dayStr} ${monthStr} ${dayNum}`;
        if (fmt === 'date-day-time') return `${dayStr} ${monthStr} ${dayNum} ${formatTime(date)}`;
        if (fmt === 'date-dmy') return `${dayNum} ${monthStr}`;
        if (fmt === 'date-day-dmy') return `${dayStr} ${dayNum} ${monthStr}`;
        if (fmt === 'date-day-time-dmy') return `${dayStr} ${dayNum} ${monthStr} ${formatTime(date)}`;
        return `${monthStr} ${dayNum}`; // default: 'date'
    } else {
        return formatTime(date);
    }
}

// Update circular timer
function updateTimer(timerElement, textElement, resetsAt, totalMinutes) {
    if (!resetsAt) {
        textElement.textContent = 'Not started';
        textElement.style.opacity = '0.4';
        textElement.style.fontSize = '10px';
        textElement.title = 'Starts when a message is sent';
        timerElement.style.strokeDashoffset = 63;
        return;
    }

    // Clear the greyed out styling when timer is active
    textElement.style.opacity = '1';
    textElement.style.fontSize = '';
    textElement.title = '';

    const resetDate = new Date(resetsAt);
    const now = new Date();
    const diff = resetDate - now;

    if (diff <= 0) {
        textElement.textContent = 'Resetting...';
        timerElement.style.strokeDashoffset = 0;
        return;
    }

    // Calculate remaining time
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));
    // const seconds = Math.floor((diff % (1000 * 60)) / 1000); // Optional seconds

    // Format time display
    if (hours >= 24) {
        const days = Math.floor(hours / 24);
        const remainingHours = hours % 24;
        textElement.textContent = `${days}d ${remainingHours}h`;
    } else if (hours > 0) {
        textElement.textContent = `${hours}h ${minutes}m`;
    } else {
        textElement.textContent = `${minutes}m`;
    }

    // Calculate progress (elapsed percentage)
    const totalMs = totalMinutes * 60 * 1000;
    const elapsedMs = totalMs - diff;
    const elapsedPercentage = (elapsedMs / totalMs) * 100;

    // Update circle (63 is ~2*pi*10)
    const circumference = 63;
    const offset = circumference - (elapsedPercentage / 100) * circumference;
    timerElement.style.strokeDashoffset = offset;

    // Update color based on time remaining until reset — hardcoded thresholds,
    // intentionally independent of the usage warnThreshold/dangerThreshold
    // settings (see ELAPSED_AMBER_THRESHOLD/ELAPSED_GREEN_THRESHOLD above).
    timerElement.classList.remove('elapsed-warn', 'elapsed-soon');
    if (elapsedPercentage >= ELAPSED_GREEN_THRESHOLD) {
        timerElement.classList.add('elapsed-soon');
    } else if (elapsedPercentage >= ELAPSED_AMBER_THRESHOLD) {
        timerElement.classList.add('elapsed-warn');
    }
}

// UI State Management
// Set while compact mode is temporarily widened for a login or account screen
let widenedForLogin = false;

function showLoginRequired() {
    // The login screen needs the full-width window
    if (isCompactMode) {
        widenedForLogin = true;
        window.electronAPI.setCompactMode(false);
        elements.compactContent.style.display = 'none';
    }
    elements.loadingContainer.style.display = 'none';
    elements.loginContainer.style.display = 'flex';
    elements.noUsageContainer.style.display = 'none';
    elements.mainContent.style.display = 'none';
    // Reset to step 1
    elements.loginStep1.style.display = 'flex';
    elements.loginStep2.style.display = 'none';
    elements.loginStep3.style.display = 'none';
    elements.sessionKeyError.textContent = '';
    elements.sessionKeyInput.value = '';
    // Deferred so callers that clear `credentials` afterwards are accounted for
    setTimeout(refreshAccountBar, 0);
    // Close any open overlays
    elements.settingsOverlay.style.display = 'none';
    elements.compactSettingsOverlay.style.display = 'none';
    // Hide header buttons during login
    elements.settingsBtn.style.display = 'none';
    elements.refreshBtn.style.display = 'none';
    elements.graphBtn.style.display = 'none';
    stopAutoUpdate();
    if (countdownInterval) {
        clearInterval(countdownInterval);
        countdownInterval = null;
    }
    // Reset fetch guard so it can't get permanently stuck across login/logout
    isFetching = false;
    // Reset alert state so a new session doesn't inherit suppressed alerts
    isFirstDataLoad = true;
    alertFired.session_warn = false;
    alertFired.session_danger = false;
    alertFired.weekly_warn = false;
    alertFired.weekly_danger = false;
    // Resize window to fit login content — without this the window stays at
    // the default 155px widget height and the "Log in"/"Manual" buttons are
    // clipped off-screen and unreachable on a frameless, non-resizable window.
    window.electronAPI.resizeWindow(360);
}

function showMainContent() {
    elements.loadingContainer.style.display = 'none';
    elements.loginContainer.style.display = 'none';
    elements.noUsageContainer.style.display = 'none';
    // Respect compact mode — don't force mainContent visible if we're in compact
    if (!isCompactMode) {
        elements.mainContent.style.display = 'block';
    }
    elements.compactContent.style.display = isCompactMode ? 'flex' : 'none';
    if (widenedForLogin) {
        widenedForLogin = false;
        if (isCompactMode) window.electronAPI.setCompactMode(true);
    }
    // Always show collapse chevron here — applyCompactMode hides it when needed
    if (elements.compactCollapseBtn) {
        elements.compactCollapseBtn.style.display = isCompactMode ? 'none' : 'flex';
    }
    // Restore header buttons after login - but respect compact mode for graph button
    elements.settingsBtn.style.display = 'flex';
    elements.refreshBtn.style.display = 'flex';
    elements.graphBtn.style.display = isCompactMode ? 'none' : 'flex';
    refreshAccountBar();
}

// Auto-update management
// Jitter cap: ±25% of the configured interval, so a herd of widget instances
// does not all hit Claude.ai at exactly the same tick. Applied to the delay
// before each fetch, not the timer period itself, so a slow fetch does not
// cause a missed tick. (credit: mtspl, PR #114, for the jitter design)
const JITTER_FRACTION = 0.25;
let _autoUpdateStopped = true;

function scheduleAutoUpdate() {
    // Clear any pending timer directly here — deliberately NOT calling
    // stopAutoUpdate() for this internal cleanup step, since that also sets
    // _autoUpdateStopped = true as a side effect. Reusing it here was the
    // actual bug in PR #114's original version as submitted: nothing ever
    // reset the flag back to false before the recursive
    // `if (!_autoUpdateStopped) scheduleAutoUpdate()` check at the end of
    // each tick ran, so auto-refresh fired once after startAutoUpdate() and
    // then silently died for the rest of the session — every time, not
    // under some rare timing condition. Found and fixed during review
    // before merging, confirmed via a live multi-cycle test.
    if (updateInterval) {
        clearTimeout(updateInterval);
        updateInterval = null;
    }
    const settings = window._cachedSettings || {};
    const intervalSecs = parseInt(settings.refreshInterval) || 300;
    const baseMs = intervalSecs * 1000;
    const jitter = baseMs * JITTER_FRACTION * (Math.random() * 2 - 1);
    const delay = Math.max(1000, Math.round(baseMs + jitter));
    updateInterval = setTimeout(async () => {
        if (elements.refreshBtn) elements.refreshBtn.classList.add('spinning');
        try {
            await fetchUsageData();
        } finally {
            if (elements.refreshBtn) elements.refreshBtn.classList.remove('spinning');
            // Schedule the next tick only after this fetch completes (success
            // or fail), so an in-flight 429 retry never overlaps with the
            // next auto-refresh.
            if (!_autoUpdateStopped) scheduleAutoUpdate();
        }
    }, delay);
}

function startAutoUpdate() {
    _autoUpdateStopped = false;
    scheduleAutoUpdate();
}

function stopAutoUpdate() {
    _autoUpdateStopped = true;
    if (updateInterval) {
        clearTimeout(updateInterval);
        updateInterval = null;
    }
}

async function loadChart() {
    const history = await window.electronAPI.getUsageHistory();
    const empty = !history.length;
    document.getElementById('graphEmpty').hidden = !empty;
    document.getElementById('usageChart').style.display = empty ? 'none' : '';
    if (empty) return;
    renderChart(history);
}

function renderChart(history) {
    if (usageChart) usageChart.destroy();

    const showSonnet = isExpanded && !!latestUsageData?.seven_day_sonnet;
    const showOpus = isExpanded && !!latestUsageData?.seven_day_opus;
    const showFable = isExpanded && !!latestUsageData?.seven_day_fable;
    const showCowork = isExpanded && !!latestUsageData?.seven_day_cowork;
    const showDesign = isExpanded && !!latestUsageData?.seven_day_omelette;
    const showOAuthApps = isExpanded && !!latestUsageData?.seven_day_oauth_apps;
    const showExtraUsage = isExpanded && !!latestUsageData?.extra_usage;
    // No 5-hour limit on this account: drop the Session line (it would be a
    // flat 0, or stale pre-removal history).
    const showSession = !isSessionLimitRemoved(latestUsageData);
    const allValues = history.flatMap((entry) => {
        const values = [entry.weekly];
        if (showSession) values.push(entry.session);
        if (showSonnet) values.push(entry.sonnet || 0);
        if (showOpus) values.push(entry.opus || 0);
        if (showFable) values.push(entry.fable || 0);
        if (showCowork) values.push(entry.cowork || 0);
        if (showDesign) values.push(entry.design || 0);
        if (showOAuthApps) values.push(entry.oauthApps || 0);
        if (showExtraUsage) values.push(entry.extraUsage || 0);
        return values;
    });
    const yMax = Math.max(10, Math.ceil(Math.max(...allValues) / 10) * 10);

    const datasets = [
        showSession && {
            label: 'Session',
            data: history.map((entry) => ({ x: entry.timestamp, y: entry.session })),
            borderColor: '#8b5cf6',
            backgroundColor: 'transparent',
            borderWidth: 2,
            stepped: true,
            pointRadius: 0,
            pointHoverRadius: 3,
            pointHitRadius: 10
        },
        {
            label: 'Weekly',
            data: history.map((entry) => ({ x: entry.timestamp, y: entry.weekly })),
            borderColor: '#3b82f6',
            backgroundColor: 'transparent',
            borderWidth: 2,
            stepped: true,
            pointRadius: 0,
            pointHoverRadius: 3,
            pointHitRadius: 10
        }
    ].filter(Boolean);

    if (showSonnet) {
        const sonnetData = history.map((entry) => entry.sonnet || 0);
        if (sonnetData.some((value) => value > 0)) {
            datasets.push({
                label: 'Sonnet',
                data: history.map((entry) => ({ x: entry.timestamp, y: entry.sonnet || 0 })),
                borderColor: '#f43f5e',
                backgroundColor: 'transparent',
                borderWidth: 2,
                stepped: true,
                pointRadius: 0,
                pointHoverRadius: 3,
                pointHitRadius: 10
            });
        }
    }

    if (showOpus) {
        const opusData = history.map((entry) => entry.opus || 0);
        if (opusData.some((value) => value > 0)) {
            datasets.push({
                label: 'Opus',
                data: history.map((entry) => ({ x: entry.timestamp, y: entry.opus || 0 })),
                borderColor: '#f59e0b',
                backgroundColor: 'transparent',
                borderWidth: 2,
                stepped: true,
                pointRadius: 0,
                pointHoverRadius: 3,
                pointHitRadius: 10
            });
        }
    }

    if (showFable) {
        const fableData = history.map((entry) => entry.fable || 0);
        if (fableData.some((value) => value > 0)) {
            datasets.push({
                label: 'Fable',
                data: history.map((entry) => ({ x: entry.timestamp, y: entry.fable || 0 })),
                borderColor: '#d946ef',
                backgroundColor: 'transparent',
                borderWidth: 2,
                stepped: true,
                pointRadius: 0,
                pointHoverRadius: 3,
                pointHitRadius: 10
            });
        }
    }

    if (showCowork) {
        const coworkData = history.map((entry) => entry.cowork || 0);
        if (coworkData.some((value) => value > 0)) {
            datasets.push({
                label: 'Cowork',
                data: history.map((entry) => ({ x: entry.timestamp, y: entry.cowork || 0 })),
                borderColor: '#06b6d4',
                backgroundColor: 'transparent',
                borderWidth: 2,
                stepped: true,
                pointRadius: 0,
                pointHoverRadius: 3,
                pointHitRadius: 10
            });
        }
    }

    if (showDesign) {
        const designData = history.map((entry) => entry.design || 0);
        if (designData.some((value) => value > 0)) {
            datasets.push({
                label: 'Design',
                data: history.map((entry) => ({ x: entry.timestamp, y: entry.design || 0 })),
                borderColor: '#92400e',
                backgroundColor: 'transparent',
                borderWidth: 2,
                stepped: true,
                pointRadius: 0,
                pointHoverRadius: 3,
                pointHitRadius: 10
            });
        }
    }

    if (showOAuthApps) {
        const oauthAppsData = history.map((entry) => entry.oauthApps || 0);
        if (oauthAppsData.some((value) => value > 0)) {
            datasets.push({
                label: 'OAuth Apps',
                data: history.map((entry) => ({ x: entry.timestamp, y: entry.oauthApps || 0 })),
                borderColor: '#f97316',
                backgroundColor: 'transparent',
                borderWidth: 2,
                stepped: true,
                pointRadius: 0,
                pointHoverRadius: 3,
                pointHitRadius: 10
            });
        }
    }

    if (showExtraUsage) {
        const extraUsageData = history.map((entry) => entry.extraUsage || 0);
        if (extraUsageData.some((value) => value > 0)) {
            datasets.push({
            label: 'Extra Usage',
            data: history.map((entry) => ({ x: entry.timestamp, y: entry.extraUsage || 0 })),
            borderColor: '#f59e0b',
            backgroundColor: 'transparent',
            borderWidth: 2,
            stepped: true,
            pointRadius: 0,
            pointHoverRadius: 3,
            pointHitRadius: 10
            });
        }
    }

    const firstDayMidnight = new Date(history[0].timestamp);
    firstDayMidnight.setHours(0, 0, 0, 0);

    usageChart = new Chart(elements.usageChart.getContext('2d'), {
        type: 'line',
        data: { datasets },
        options: {
            animation: false,
            responsive: true,
            maintainAspectRatio: false,
            interaction: {
                intersect: false,
                mode: 'nearest'
            },
            scales: {
                x: {
                    type: 'linear',
                    min: firstDayMidnight.getTime(),
                    max: history[history.length - 1].timestamp,
                    afterBuildTicks(axis) {
                        const end = history[history.length - 1].timestamp;
                        const d = new Date(firstDayMidnight.getTime());
                        const ticks = [];
                        while (d.getTime() <= end) {
                            ticks.push({ value: d.getTime() });
                            d.setDate(d.getDate() + 1);
                        }
                        axis.ticks = ticks;
                    },
                    ticks: {
                        maxRotation: 0,
                        minRotation: 0,
                        font: {
                            size: 10
                        },
                        callback(value) {
                            const tf = (window._cachedSettings || {}).timeFormat || '12h';
                            const spanMs = history.length > 1
                                ? history[history.length - 1].timestamp - history[0].timestamp
                                : 0;
                            return formatTimestampTick(value, spanMs, tf);
                        }
                    },
                    grid: {
                        display: false
                    }
                },
                y: {
                    min: 0,
                    max: yMax,
                    ticks: {
                        font: {
                            size: 10
                        },
                        callback: (value) => `${value}%`
                    },
                    grid: {
                        color: 'rgba(255, 255, 255, 0.05)'
                    }
                }
            },
            plugins: {
                legend: {
                    display: false
                },
                tooltip: {
                    callbacks: {
                        title(items) {
                            return new Date(items[0].parsed.x).toLocaleString([], {
                                month: 'short',
                                day: 'numeric',
                                hour: 'numeric',
                                minute: '2-digit'
                            });
                        },
                        label(item) {
                            return `${item.dataset.label}: ${Math.round(item.parsed.y)}%`;
                        }
                    }
                }
            }
        }
    });
}

function formatTimestampTick(timestamp, spanMs, timeFormat) {
    const date = new Date(timestamp);
    const hour12 = (timeFormat || '12h') !== '24h';

    if (spanMs < 12 * 60 * 60 * 1000) {
        return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', hour12 });
    }
    if (spanMs < 48 * 60 * 60 * 1000) {
        return date.toLocaleString([], { weekday: 'short', hour: 'numeric', hour12 });
    }
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

// Add spinning animation for refresh button
const style = document.createElement('style');
style.textContent = `
    @keyframes spin-refresh {
        from { transform: rotate(0deg); }
        to { transform: rotate(360deg); }
    }
    
    .refresh-btn.spinning svg {
        animation: spin-refresh 1s linear infinite;
    }
`;
document.head.appendChild(style);

// Settings management
const SETTINGS_MIN_HEIGHT = 318;
const SETTINGS_MAX_HEIGHT = 560;

/**
 * Measure the height the settings panel needs.
 *
 * The panel is absolutely positioned inside the widget, so it can never grow
 * the window on its own — the rows just get squeezed and the footer is
 * clipped. Measuring the natural height (rows temporarily un-flexed so they
 * report their real size) means adding or wrapping a row can't clip the
 * panel again. Ported from bastionecho's PR #115.
 */
function measureSettingsHeight() {
    const content = elements.settingsOverlay.querySelector('.settings-content');
    const rows = content && content.querySelector('.settings-rows');
    if (!content || !rows) return SETTINGS_MIN_HEIGHT;

    const previousContentHeight = content.style.height;
    const previousContentWidth = content.style.width;
    const previousRowsFlex = rows.style.flex;

    content.style.height = 'auto';
    // Pin the width to the normal (non-compact) widget width — WIDGET_WIDTH in
    // main.js — so opening settings from compact mode doesn't measure rows
    // that are still wrapped at the narrow width.
    content.style.width = '530px';
    rows.style.flex = 'none';
    const naturalHeight = content.scrollHeight;

    content.style.height = previousContentHeight;
    content.style.width = previousContentWidth;
    rows.style.flex = previousRowsFlex;

    return Math.min(SETTINGS_MAX_HEIGHT, Math.max(SETTINGS_MIN_HEIGHT, Math.ceil(naturalHeight) + 2));
}

let warnThreshold = 75;
let dangerThreshold = 90;
// Last taskbar-stats value the user chose themselves, restored when the toggle
// is re-enabled after "Hide from taskbar" is switched back off.
let taskbarStatsPreference = false;

/**
 * Single decision point for the three-way relationship between "Show tray
 * stats", "Show taskbar stats", and "Hide from taskbar". Every toggle's
 * change listener calls this with which one it is, and loadSettings() calls
 * it with 'init' after applying stored values. Nothing outside this function
 * reaches into another toggle's .checked directly - one area of code, one
 * outcome, instead of the old two-listener version where Hide-from-taskbar
 * and Show-tray-stats each carried their own copy of the same decision.
 *
 * Rules:
 *  - Show tray stats and Show taskbar stats are mutually exclusive - only
 *    one can be on at a time.
 *  - Hide from taskbar requires Show tray stats on (it's the only way back
 *    in once the window is hidden) and forces Show taskbar stats off and
 *    disabled (there's no taskbar button left to draw stats on).
 *
 * @param {'tray'|'taskbar'|'hide'|'init'} source - which toggle the user
 *   just changed, or 'init' to reconcile disabled/hint display on load
 *   without treating any toggle as a fresh user action.
 */
function applyTrayTaskbarRules(source) {
    const trayEl = elements.showTrayStatsToggle;
    const taskbarEl = elements.showTaskbarStatsToggle;
    const hideEl = elements.minimizeToTrayToggle;
    if (!trayEl || !taskbarEl || !hideEl) return;

    if (source === 'tray') {
        if (trayEl.checked && taskbarEl.checked) {
            taskbarEl.checked = false;
            taskbarStatsPreference = false;
        }
        if (!trayEl.checked && hideEl.checked) {
            // No tray icon left as a way back in - can't stay hidden.
            hideEl.checked = false;
        }
    } else if (source === 'taskbar') {
        taskbarStatsPreference = taskbarEl.checked;
        if (taskbarEl.checked) {
            trayEl.checked = false;
        }
    } else if (source === 'hide') {
        if (hideEl.checked) {
            trayEl.checked = true;
            if (taskbarEl.checked) taskbarStatsPreference = false;
            taskbarEl.checked = false;
        } else {
            // Restore the user's own taskbar-stats preference now that a
            // taskbar presence exists again, respecting the tray/taskbar
            // exclusivity above.
            taskbarEl.checked = taskbarStatsPreference && !trayEl.checked;
        }
    }

    taskbarEl.disabled = hideEl.checked;
    if (elements.taskbarStatsCol) {
        elements.taskbarStatsCol.classList.toggle('settings-col-disabled', hideEl.checked);
    }
    if (elements.taskbarStatsHint) {
        elements.taskbarStatsHint.style.display = hideEl.checked ? 'inline' : 'none';
    }

    // The "Hidden from Taskbar" hint wraps to two lines, which changes the
    // panel's natural content height - measureSettingsHeight() only runs
    // once when Settings is first opened, so re-run it here whenever the
    // hint's visibility (and therefore layout height) could have just
    // changed while the panel is already open. No-op while Settings is
    // closed, so 'init' (called during loadSettings on app start, before
    // the overlay has ever been shown) doesn't resize the main window.
    if (elements.settingsOverlay && elements.settingsOverlay.style.display === 'flex') {
        window.electronAPI.resizeWindow(measureSettingsHeight());
    }
}

let starterSnapshot = null;
// --- starter time control ---
// The native <input type="time"> always follows the OS locale, so it cannot honor
// the app's own Time format setting. These selects edit the same 24h "HH:MM" value
// (starterTime24) and display it in whichever format the user chose.
let starterTime24 = '06:00';
const STARTER_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const starterPad = n => String(n).padStart(2, '0');
const starterUses24h = () => (elements.timeFormat.value || '12h') === '24h';
function renderStarterTime() {
    const use24 = starterUses24h();
    const hourSel = document.getElementById('sessionStartHour');
    const minuteSel = document.getElementById('sessionStartMinute');
    const periodSel = document.getElementById('sessionStartPeriod');
    const fill = (select, items) => select.replaceChildren(...items.map(([value, label]) => new Option(label, value)));
    const [h, m] = starterTime24.split(':').map(Number);
    fill(hourSel, use24
        ? Array.from({ length: 24 }, (_, i) => [String(i), starterPad(i)])
        : Array.from({ length: 12 }, (_, i) => [String(i + 1), String(i + 1)]));
    if (!minuteSel.options.length) fill(minuteSel, Array.from({ length: 60 }, (_, i) => [String(i), starterPad(i)]));
    if (!periodSel.options.length) fill(periodSel, [['AM', 'AM'], ['PM', 'PM']]);
    hourSel.value = String(use24 ? h : (h % 12 || 12));
    minuteSel.value = String(m);
    periodSel.value = h >= 12 ? 'PM' : 'AM';
    periodSel.hidden = use24;
}
function readStarterTime() {
    let h = Number(document.getElementById('sessionStartHour').value);
    const m = Number(document.getElementById('sessionStartMinute').value);
    if (!starterUses24h()) h = (h % 12) + (document.getElementById('sessionStartPeriod').value === 'PM' ? 12 : 0);
    starterTime24 = `${starterPad(h)}:${starterPad(m)}`;
}
// --- end starter time control ---
let starterListenersReady = false;
function starterConfigFromUI() {
    return {
        enabled: document.getElementById('sessionStartEnabled').checked,
        time: starterTime24,
        mode: document.querySelector('input[name="sessionStartMode"]:checked').value,
        model: 'claude-haiku-4-5-20251001'
    };
}
function resizeSettingsPanel() {
    if (elements.settingsOverlay.style.display === 'none') return;
    window.electronAPI.resizeWindow(measureSettingsHeight());
}
const STARTER_HELP = {
    local: [
        'Sends a tiny Haiku prompt daily to start your 5-hour session.',
        'Needs this PC awake, online, and the widget running.',
        'Skipped if a session is already active or the start time was missed.',
        'Uses a small amount of your allowance.'
    ],
    cloud: [
        'Runs a tiny daily Haiku prompt on Anthropic\u2019s servers, even with this PC off.',
        'Can\u2019t check for an active session first. Time is saved in UTC: re-Save after DST changes.',
        'Uninstalling the widget won\u2019t stop it: turn it off here or manage it in Claude.',
        'Uses a small amount of your allowance.'
    ]
};
const STARTER_CAPTION = {
    local: 'Runs on this PC while the widget is open.',
    cloud: 'Runs on Anthropic\u2019s servers, even when this PC is off.'
};
// Shown instead of STARTER_CAPTION when the account has no 5-hour limit
// (Ultra). Local runs skip themselves (src/session-starter.js); a cloud
// routine runs on Anthropic's servers and can't check, so it just spends
// allowance until the user turns it off.
const STARTER_NO_LIMIT_CAPTION = {
    local: 'This account has no 5-hour session limit, so scheduled starts are skipped.',
    cloud: 'This account has no 5-hour session limit. A cloud routine only uses allowance here, so turn it off.'
};
function updateStarterDetails() {
    const { mode } = starterConfigFromUI();
    document.getElementById('sessionStartInfo').title = STARTER_HELP[mode].join('\n');
    document.getElementById('sessionStartCaption').textContent = isSessionLimitRemoved(latestUsageData)
        ? STARTER_NO_LIMIT_CAPTION[mode]
        : STARTER_CAPTION[mode];
    resizeSettingsPanel();
}
function renderStarterStatus(snapshot) {
    starterSnapshot = snapshot;
    const status = document.getElementById('sessionStartStatus');
    const failed = /could not|stopped:|blocked/i.test(snapshot.status);
    status.textContent = failed ? snapshot.status : '';
    status.hidden = !failed;
    document.getElementById('sessionStartManage').hidden = !snapshot.routineId;
    resizeSettingsPanel();
}
async function loadSessionStarterSettings() {
    const snapshot = await window.electronAPI.getSessionStarter();
    document.getElementById('sessionStartEnabled').checked = snapshot.config.enabled;
    starterTime24 = STARTER_TIME_RE.test(snapshot.config.time) ? snapshot.config.time : '06:00';
    renderStarterTime();
    document.querySelector(`input[name="sessionStartMode"][value="${snapshot.config.mode}"]`).checked = true;
    if (!starterListenersReady) {
        starterListenersReady = true;
        // Registered before the generic listener below so starterTime24 is current when it runs.
        for (const id of ['sessionStartHour', 'sessionStartMinute', 'sessionStartPeriod']) {
            document.getElementById(id).addEventListener('change', readStarterTime);
        }
        elements.timeFormat.addEventListener('change', () => { renderStarterTime(); resizeSettingsPanel(); });
        for (const input of document.querySelectorAll('.session-starter input, .session-starter select')) {
            input.addEventListener('change', updateStarterDetails);
        }
        document.getElementById('sessionStartManage').addEventListener('click', () => {
            if (starterSnapshot?.routineId) window.electronAPI.openExternal(`https://claude.ai/code/routines/${encodeURIComponent(starterSnapshot.routineId)}`);
        });
        window.electronAPI.onSessionStarterStatus(renderStarterStatus);
    }
    renderStarterStatus(snapshot);
    updateStarterDetails();
}
async function saveSessionStarterSettings() {
    if (!STARTER_TIME_RE.test(starterTime24)) throw new Error('Choose a valid session start time.');
    const result = await window.electronAPI.saveSessionStarter(starterConfigFromUI());
    if (result.snapshot) renderStarterStatus(result.snapshot);
    if (!result.success) throw new Error(result.error);
}

async function loadSettings() {
    const settings = await window.electronAPI.getSettings();
    await loadSessionStarterSettings();
    const isLinux = window.electronAPI.platform === 'linux';
    const isPortable = window.electronAPI.isPortable;
    const autoStartUnsupported = isLinux || isPortable;

    elements.autoStartToggle.checked = autoStartUnsupported ? false : settings.autoStart;
    elements.autoStartToggle.disabled = autoStartUnsupported;
    if (elements.autoStartCol) {
        elements.autoStartCol.classList.toggle('settings-col-disabled', autoStartUnsupported);
    }
    if (elements.autoStartHint) {
        elements.autoStartHint.style.display = autoStartUnsupported ? 'inline' : 'none';
        elements.autoStartHint.textContent = isPortable
            ? 'Not supported in portable mode!'
            : 'Not supported on Linux';
    }
    elements.minimizeToTrayToggle.checked = settings.minimizeToTray;
    elements.alwaysOnTopToggle.checked = settings.alwaysOnTop;
    elements.showTrayStatsToggle.checked = settings.showTrayStats || false;

    // Taskbar stats are Windows-only: setIcon() does nothing on macOS, and Linux
    // desktops take the taskbar icon from the .desktop entry.
    const isWindows = window.electronAPI.platform === 'win32';
    if (elements.taskbarStatsCol) {
        elements.taskbarStatsCol.style.display = isWindows ? '' : 'none';
    }
    if (elements.showTaskbarStatsToggle) {
        taskbarStatsPreference = settings.showTaskbarStats === true;
        elements.showTaskbarStatsToggle.checked = taskbarStatsPreference && !elements.minimizeToTrayToggle.checked;
        applyTrayTaskbarRules('init');
    }
    elements.warnThreshold.value = settings.warnThreshold;
    elements.dangerThreshold.value = settings.dangerThreshold;
    elements.timeFormat.value = settings.timeFormat || '12h';
    renderStarterTime();
    elements.weeklyDateFormat.value = settings.weeklyDateFormat || 'date';
    if (elements.refreshInterval) elements.refreshInterval.value = settings.refreshInterval || '300';
    elements.usageAlertsToggle.checked = settings.usageAlerts !== false;
    if (elements.compactModeToggle) elements.compactModeToggle.checked = !!settings.compactMode;

    // Populate org selector if user has organizations
    if (credentials.organizations && credentials.organizations.length > 0) {
        populateOrgSelector(credentials.organizations, credentials.organizationId);
    }

    warnThreshold = settings.warnThreshold;
    dangerThreshold = settings.dangerThreshold;

    elements.themeBtns.forEach(btn => {
        btn.classList.toggle('active', btn.dataset.theme === settings.theme);
    });

    applyTheme(settings.theme);
    if (window.electronAPI.platform === 'darwin') {
        document.getElementById('trayLabel').textContent = 'Hide from Dock';
    }
    await refreshCloseButton();
}

// Match the × button's icon and tooltip to what clicking it will do. The rule
// itself lives in main.js (getCloseButtonAction).
const CLOSE_BUTTON_TITLES = { hide: 'Hide to Tray', minimize: 'Minimize', quit: 'Exit Application' };
async function refreshCloseButton() {
    const action = await window.electronAPI.getCloseAction();
    elements.closeBtn.classList.toggle('keeps-running', action !== 'quit');
    elements.closeBtn.title = CLOSE_BUTTON_TITLES[action];
}

async function saveSettings() {
    const activeThemeBtn = document.querySelector('.theme-btn.active');
    const warn = parseInt(elements.warnThreshold.value) || 75;
    const danger = parseInt(elements.dangerThreshold.value) || 90;

    warnThreshold = warn;
    dangerThreshold = danger;

    // Apply compact mode change first, then include in saved settings
    const compactToggleValue = elements.compactModeToggle.checked;
    if (compactToggleValue !== isCompactMode) {
        applyCompactMode(compactToggleValue);
    }

    const settings = {
        autoStart: (window.electronAPI.platform === 'linux' || window.electronAPI.isPortable) ? false : elements.autoStartToggle.checked,
        minimizeToTray: elements.minimizeToTrayToggle.checked,
        alwaysOnTop: elements.alwaysOnTopToggle.checked,
        showTrayStats: elements.showTrayStatsToggle.checked,
        // Store the user's own choice, not the forced-off value used while
        // "Hide from taskbar" is on — so it comes back when they unhide.
        showTaskbarStats: taskbarStatsPreference,
        theme: activeThemeBtn ? activeThemeBtn.dataset.theme : 'dark',
        warnThreshold: warn,
        dangerThreshold: danger,
        timeFormat: elements.timeFormat.value || '12h',
        weeklyDateFormat: elements.weeklyDateFormat.value || 'date',
        refreshInterval: elements.refreshInterval ? (elements.refreshInterval.value || '300') : '300',
        usageAlerts: elements.usageAlertsToggle.checked,
        compactMode: isCompactMode,
        graphVisible: graphVisible,
        expandedOpen: isExpanded
    };
    await window.electronAPI.saveSettings(settings);
    window._cachedSettings = settings;
    await refreshCloseButton();
    applyTheme(settings.theme);
    if (window.electronAPI.platform === 'darwin') {
        document.getElementById('trayLabel').textContent = 'Hide from Dock';
    }

    // Re-render resets-at values immediately with new format
    if (latestUsageData) {
        refreshTimers();
        // Rebuild extra rows to apply new threshold colors
        if (isExpanded) {
            buildExtraRows(latestUsageData);
            refreshExtraTimers();
        }
    }
    // Restart auto-update with new interval if it changed
    startAutoUpdate();
}

function applyTheme(theme) {
    const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const useDark = theme === 'dark' || (theme === 'system' && prefersDark);
    document.body.classList.toggle('theme-light', !useDark);
}

// Update check
async function checkForUpdate() {
    try {
        const result = await window.electronAPI.checkForUpdate();
        if (!result.hasUpdate) return;

        const version = result.version;

        // Show banner and resize to compensate. resizeWidget() is normal-mode
        // only (it hardcodes WIDGET_WIDTH via the resize-window IPC channel),
        // so in compact mode re-assert compact bounds instead — main.js's
        // getCompactHeight() already accounts for the banner via
        // updateBannerVisible, set in the same check-for-update call above.
        elements.updateBannerText.textContent = `▲  Version ${version} available — click to download`;
        elements.updateBanner.style.display = 'flex';
        if (isCompactMode) {
            window.electronAPI.setCompactMode(true);
        } else {
            resizeWidget(true);
        }

        // Populate settings panel link if already visible
        if (elements.settingsUpdateLink) {
            elements.settingsUpdateLink.textContent = `→ v${version} available`;
            elements.settingsUpdateLink.style.display = 'inline';
        }

        debugLog(`Update available: v${version}`);
    } catch (e) {
        debugLog('Update check failed silently', e);
    }
}

// Start the application
init();
window.addEventListener('beforeunload', () => {
    stopAutoUpdate();
    if (countdownInterval) clearInterval(countdownInterval);
});
