# Quick Start Guide

Get up and running with Claude Usage Widget in under 2 minutes.

## Step 1: Download

Go to [Releases](https://github.com/SlavomirDurej/claude-usage-widget/releases) and download the latest version for your platform:

- **Windows:** `Claude-Usage-Widget-{version}-win-Setup.exe`
- **macOS:** `Claude-Usage-Widget-{version}-macOS-arm64.dmg` (Apple Silicon) or `-x64.dmg` (Intel)
- **Linux:** `Claude-Usage-Widget-{version}-linux-x86_64.AppImage`

## Step 2: Install

### Windows
1. Run the downloaded `.exe` installer
2. Follow the installation wizard
3. Launch from Start Menu

**Or use the portable version** (no installation):
Download `Claude-Usage-Widget-{version}-win-portable.exe` and run it directly.

### macOS
1. Open the `.dmg` file
2. Drag the app to your Applications folder
3. Launch from Applications

**Note:** The app is signed and notarized. If you see a warning, run:
```bash
xattr -cr /Applications/Claude\ Usage\ Widget.app
```

### Linux
1. Make the AppImage executable:
   ```bash
   chmod +x Claude-Usage-Widget-*.AppImage
   ```
2. Run it:
   ```bash
   ./Claude-Usage-Widget-*.AppImage
   ```

**Ubuntu 22.04+:** If it doesn't run, install libfuse2 first:
```bash
sudo apt install libfuse2
```

## Step 3: Login

1. **Launch the widget** - A small window appears
2. **Click "Login to Claude"** - Your browser opens
3. **Sign in** - Use your normal Claude.ai credentials
4. **Done!** - The widget automatically captures your session and displays usage

## What You'll See

After logging in, the widget shows:

- **Session Usage** - Your current 5-hour window progress (resets when you reach the limit or after 5 hours)
- **Weekly Usage** - Your 7-day rolling limit
- **Countdown Timers** - When each limit resets
- **System Tray Icons** (Windows) - Two small icons showing real-time usage percentages
- **Taskbar Icon** (Windows, opt-in) - Session and weekly usage split across the taskbar icon itself

## Daily Use

**Opening the widget:**
- Click the tray icon (Windows/Linux)
- Click the Dock icon (macOS)

**Refreshing data:**
- Auto-refreshes every 5 minutes
- Click the refresh button (🔄) for manual update

**Minimizing:**
- Click the minimize button (−)
- Tucks the widget away — by default the tray/taskbar icon stays visible as your way back in; enable "Hide from taskbar" in Settings to hide fully to the system tray instead

**Closing:**
- Click the X to quit the app. With tray or taskbar stats on, the button shows a circle and hides or minimizes instead; Alt+F4 always quits

**Settings:**
- Click the gear icon (⚙️) to customize:
  - Warning thresholds (when bars turn orange/red)
  - Time/date format (12h vs 24h)
  - Theme (light/dark)
  - Auto-refresh interval
  - Organization (if you have Teams + Personal accounts)

## System Tray Icons (Windows/Linux)

On Windows, two small icons in your system tray show usage at a glance:

- **Left (purple):** Session usage percentage
- **Right (blue):** Weekly usage percentage
- **Red X:** Appears when usage reaches 99-100%

Hover over icons to see exact percentages.

On Linux with GNOME, a single wider icon shows both values instead, in the same order: session (purple) on the left, weekly (blue) on the right, with the same colors and X. Its tooltip lists both percentages and reset times. Accounts without a 5-hour limit see only the weekly value. Other Linux desktops (such as KDE) show the two separate icons, but the desktop decides their order.

## Taskbar Icon (Windows, opt-in)

Off by default — turn on "Show taskbar stats" in Settings to see session and weekly usage right on the taskbar icon itself:

- **Left panel:** Session usage
- **Right panel:** Weekly usage
- Same color thresholds and 99–100% white X as the tray icons and progress bars
- Click the icon to bring the main window forward or tuck it away again
- Requires "Hide from taskbar" to be off

## Logging Out

Right-click the tray icon → "Log Out" to clear your session.

## Need Help?

- **Installation issues:** See [INSTALL.md](INSTALL.md) for detailed platform-specific guides
- **Feature questions:** Check the [README](README.md)
- **Problems:** Open a [Support Discussion](https://github.com/SlavomirDurej/claude-usage-widget/discussions/categories/support)

---

**That's it!** You're now tracking your Claude usage. 🎉
