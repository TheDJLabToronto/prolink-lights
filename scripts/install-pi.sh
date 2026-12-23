#!/bin/bash
# Install/update Prolink Lights on a Raspberry Pi (or other Debian/Linux box)
# from this checkout.  Run from the Mac (or any machine that can SSH to the Pi):
#
#   bash scripts/install-pi.sh
#   PI_START=1 bash scripts/install-pi.sh   # start/restart the service afterwards
#
# This installs a bundled Node 24 runtime under /opt/prolink-lights/runtime,
# installs the app under ~/prolink-lights, creates a systemd service bound to
# 0.0.0.0:4780, and adds a Chromium "Prolink Lights" launcher on the Pi desktop.
# It never overwrites the Pi's config unless you do so explicitly.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

PI_HOST="${PI_HOST:-pi}"
PI_USER="${PI_USER:-steve}"
PI_APP_DIR="${PI_APP_DIR:-/home/$PI_USER/prolink-lights}"
PI_DATA_DIR="${PI_DATA_DIR:-/home/$PI_USER/.config/prolink-lights}"
PI_PORT="${PI_PORT:-4780}"
NODE_VERSION="${NODE_VERSION:-v24.24.0}"
PI_START="${PI_START:-0}"
SERVICE_NAME=prolink-lights

echo "-> Checking SSH access to $PI_HOST..."
ssh -o BatchMode=yes -o ConnectTimeout=8 "$PI_HOST" 'true'

echo "-> Copying app source to $PI_APP_DIR..."
ssh -o BatchMode=yes "$PI_HOST" "mkdir -p '$PI_APP_DIR' '$PI_DATA_DIR'"
rsync -az --delete --exclude node_modules --exclude data \
  "$ROOT/server.js" "$ROOT/package.json" "$ROOT/package-lock.json" \
  "$ROOT/src" "$ROOT/public" "$ROOT/tests" "$ROOT/README.md" \
  "$PI_HOST:$PI_APP_DIR/"

ssh -o BatchMode=yes "$PI_HOST" 'mkdir -p "$HOME/.local/bin"'
rsync -az "$ROOT/scripts/prolink-lights-gui.sh" "$PI_HOST:.local/bin/prolink-lights-gui"

ICON_LOCAL=""
if [ -f "$ROOT/build/AppIcon.iconset/icon_256x256.png" ]; then
  ICON_LOCAL="$ROOT/build/AppIcon.iconset/icon_256x256.png"
  ssh -o BatchMode=yes "$PI_HOST" 'mkdir -p "$HOME/.local/share/icons/hicolor/256x256/apps"'
  scp -q "$ICON_LOCAL" "$PI_HOST:.local/share/icons/hicolor/256x256/apps/prolink-lights.png"
fi

echo "-> Installing Node $NODE_VERSION and dependencies, service, launcher..."
ssh -o BatchMode=yes "$PI_HOST" \
  "PI_USER='$PI_USER' PI_APP_DIR='$PI_APP_DIR' PI_DATA_DIR='$PI_DATA_DIR' PI_PORT='$PI_PORT' PI_START='$PI_START' NODE_VERSION='$NODE_VERSION' SERVICE_NAME='$SERVICE_NAME' bash -s" <<'REMOTE'
set -euo pipefail

sudo -n true
arch="$(uname -m)"
case "$arch" in
  aarch64|arm64) node_arch=arm64 ;;
  x86_64|amd64)  node_arch=x64 ;;
  *) echo "Unsupported architecture: $arch" >&2; exit 1 ;;
esac

NODE_DIR=/opt/prolink-lights/runtime
if [ "$("$NODE_DIR/bin/node" -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  echo "  downloading Node $NODE_VERSION ($node_arch)..."
  if ! command -v xz >/dev/null 2>&1; then
    sudo apt-get update -qq
    sudo apt-get install -y -qq xz-utils
  fi
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  cd "$tmp"
  file="node-${NODE_VERSION}-linux-${node_arch}.tar.xz"
  curl -fsSL "https://nodejs.org/dist/${NODE_VERSION}/${file}" -o "$file"
  curl -fsSL "https://nodejs.org/dist/${NODE_VERSION}/SHASUMS256.txt" -o SHASUMS256.txt
  expected="$(awk -v f="$file" '$2==f {print $1}' SHASUMS256.txt)"
  actual="$(sha256sum "$file" | awk '{print $1}')"
  if [ -z "$expected" ] || [ "$expected" != "$actual" ]; then
    echo "Node checksum mismatch" >&2; exit 1
  fi
  sudo rm -rf /opt/prolink-lights/runtime
  sudo mkdir -p /opt/prolink-lights/runtime
  sudo tar -xJf "$file" -C /opt/prolink-lights/runtime --strip-components=1
  sudo chown -R root:root /opt/prolink-lights/runtime
  cd "$HOME"
fi

export PATH="/opt/prolink-lights/runtime/bin:$PATH"
echo "  node $(node -v), npm $(npm -v)"

cd "$PI_APP_DIR"
if [ ! -d node_modules ] || [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  npm ci --omit=dev --no-audit --no-fund
else
  echo "  dependencies already up to date; skipping npm ci"
fi
mkdir -p "$PI_DATA_DIR"
chmod 700 "$PI_DATA_DIR"

sudo tee "/etc/systemd/system/${SERVICE_NAME}.service" >/dev/null <<UNIT
[Unit]
Description=Prolink Lights — rekordbox analysis lighting over PRO DJ LINK
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=${PI_USER}
Group=${PI_USER}
WorkingDirectory=${PI_APP_DIR}
Environment=HOST=0.0.0.0
Environment=PORT=${PI_PORT}
Environment=PROLINK_LIGHTS_DATA=${PI_DATA_DIR}
Environment=NODE_ENV=production
ExecStart=/opt/prolink-lights/runtime/bin/node ${PI_APP_DIR}/server.js
Restart=always
RestartSec=3
TimeoutStopSec=12
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable "${SERVICE_NAME}.service"

chmod +x "$HOME/.local/bin/prolink-lights-gui"

if command -v chromium >/dev/null 2>&1; then
  mkdir -p "$HOME/.local/share/applications" "$HOME/Desktop"
  cat > "$HOME/.local/share/applications/prolink-lights.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Prolink Lights
Comment=Rekordbox analysis-driven lighting over PRO DJ LINK
Exec=/usr/bin/env PROLINK_LIGHTS_PORT=${PI_PORT} ${HOME}/.local/bin/prolink-lights-gui
Icon=prolink-lights
Terminal=false
Categories=AudioVideo;Audio;Mixer;
StartupNotify=true
StartupWMClass=prolink-lights
DESKTOP
  chmod +x "$HOME/.local/share/applications/prolink-lights.desktop"
  cp "$HOME/.local/share/applications/prolink-lights.desktop" "$HOME/Desktop/Prolink Lights.desktop"
  chmod +x "$HOME/Desktop/Prolink Lights.desktop"
  mkdir -p "$HOME/.config/autostart"
  cp "$HOME/.local/share/applications/prolink-lights.desktop" "$HOME/.config/autostart/prolink-lights.desktop"
  if command -v gio >/dev/null 2>&1; then
    gio set "$HOME/Desktop/Prolink Lights.desktop" metadata::trusted true 2>/dev/null || true
  fi
  echo "  desktop launcher installed"
else
  echo "  chromium not installed; skipping desktop launcher"
fi

if [ "$PI_START" = "1" ]; then
  sudo systemctl restart "${SERVICE_NAME}.service"
  echo "  service started"
else
  echo "  service installed (not started; use: sudo systemctl start ${SERVICE_NAME})"
fi
REMOTE

cat <<INFO

Installed on $PI_HOST at $PI_APP_DIR.
Dashboard: http://thedjlab.local:${PI_PORT}/ (or http://${PI_HOST}:${PI_PORT}/ when resolved).
Service:   sudo systemctl start ${SERVICE_NAME}  (also enabled at boot)
Logs:      journalctl -u ${SERVICE_NAME} -f
The Pi config lives at ${PI_DATA_DIR}/config.json and is never overwritten by this script.
INFO
