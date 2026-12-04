#!/usr/bin/env bash
# Adds MyTeam to the app launcher / dock.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
ELECTRON="$DIR/node_modules/electron/dist/electron"
DEST="$HOME/.local/share/applications/myteam.desktop"
cat > "$DEST" <<DESK
[Desktop Entry]
Type=Application
Name=MyTeam
Comment=MyTeam desktop app
Exec="$ELECTRON" "$DIR" %U
Icon=$DIR/assets/icon.png
Terminal=false
Categories=Network;Chat;InstantMessaging;
StartupWMClass=myteam
X-GNOME-UsesNotifications=true
DESK
chmod +x "$DEST"
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
echo "Installed launcher: $DEST"
