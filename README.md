# MyTeam Desktop

A desktop app for https://myteam.mytaxprepoffice.com, so it doesn't run in a Chrome tab or Chrome app.

## Features

- **Stays signed in.** The app keeps its own saved storage. Login cookies that would normally expire when the window closes are kept for 30 days.
- **Saved password.** After you sign in, the app offers to save your password. It is stored encrypted in the system keyring (GNOME Keyring) and filled in on the login page next time. You still type the verification code if the site asks for one.
- **Native notifications.** Each notification plays the Teams sound by default. Clicking a notification opens the chat.
- **Unread indicator.** The tray icon shows a red dot and the dock icon shows the unread count. Both clear when you focus the window.
- **Runs from the tray.** Closing the window, or pressing Ctrl+W, hides it to the tray instead of quitting. The page keeps running, so notifications still arrive.
- **Calls.** Mic and camera are allowed. Screen sharing shows a menu to pick a screen or window.
- **Recovers by itself.** The page reloads after a crash, a network failure or waking from sleep.
- **Links.** Links to other sites open in your default browser.

## Install (for users)

Download the files from the [latest release](https://github.com/NIRAV-PATEL-15/myteam-desktop/releases/latest).

**Ubuntu / Debian (recommended):**

```bash
sudo apt install ./MyTeam-1.0.2-amd64.deb
```

Then open **MyTeam** from the app launcher and sign in once.

**Any Linux (AppImage):**

```bash
chmod +x MyTeam-1.0.2-x86_64.AppImage
./MyTeam-1.0.2-x86_64.AppImage
```

Ubuntu 22.04 and newer need `sudo apt install libfuse2` before an AppImage will run.

## Run from source (for development)

```bash
npm install
./install-desktop.sh            # adds "MyTeam" to the app launcher
```

Run `./install-desktop.sh` again if you move this folder.

## Build packages

```bash
npm run dist     # creates dist/MyTeam-<version>-amd64.deb and dist/MyTeam-<version>-x86_64.AppImage
```

## Tray menu

- **Open MyTeam**
- **Reload**
- **Notification sound:** System default, Chime, Teams, Teams alert (louder), Window attention, Bell, Phone ring or None. Picking a sound plays a test.
- **Forget saved password:** deletes the saved login. It also turns "Save password?" back on if you had picked **Never**.
- **Start at login:** starts the app hidden in the tray when you log in.
- **Quit** (also Ctrl+Q)

## Testing from the terminal

Each command talks to the copy of the app that is already running.

```bash
E=node_modules/electron/dist/electron
$E . --test-notification          # send a test notification with the current sound
$E . --test-notification=chime    # send a test notification with a specific sound
$E . --test-unread=3              # pretend there are 3 unread messages (0 clears)
```

## Files

| File | Purpose |
|---|---|
| `main.js` | Window, session, cookies, permissions, tray, notifications, sounds |
| `preload.js` | Sends the page's notifications to the system notifier |
| `badge.py` | Sends the unread count to the Ubuntu Dock |
| `install-desktop.sh` | Adds the app to the launcher |
| `assets/` | Icons and sounds. The Teams sounds were copied from the `teams-for-linux` app. |

## Settings and data

`~/.config/MyTeam/` holds `settings.json`, the saved window position, and the login session.

## Credits

The Teams notification sounds (`assets/teams-*.wav`) come from [teams-for-linux](https://github.com/IsmaelMartinez/teams-for-linux). This project is not affiliated with Microsoft or with MyTeam.
