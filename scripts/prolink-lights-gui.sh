#!/bin/sh
# Open the already-running local dashboard as a standalone Chromium app window.
set -eu

PORT="${PROLINK_LIGHTS_PORT:-4780}"
URL="http://127.0.0.1:${PORT}/"
CHROME="${PROLINK_LIGHTS_CHROME:-/usr/lib/chromium/chromium}"
PROFILE="/tmp/prolink-lights-gui-${PORT}"

# One window per session: a second click on the launcher should not create a
# second dashboard.
if pgrep -u "$(id -u)" -f "^${CHROME} --app=${URL}" >/dev/null 2>&1; then
  exit 0
fi

# Wait briefly for the systemd service (the first boot can race the desktop).
i=0
while [ "$i" -lt 40 ]; do
  if curl -fsS --max-time 1 "${URL}api/bootstrap" >/dev/null 2>&1; then
    break
  fi
  i=$((i + 1))
  sleep 0.5
done

# A fresh profile avoids Chromium's GPU/Xwayland startup cache wedging after
# a crashed session.  The dashboard has no local state to preserve.
rm -rf "$PROFILE"

OZONE=""
if [ -n "${WAYLAND_DISPLAY:-}" ]; then
  OZONE="--ozone-platform=wayland"
fi

exec "$CHROME" \
  --app="$URL" \
  --class=prolink-lights \
  --window-size=1500,980 \
  --user-data-dir="$PROFILE" \
  --no-first-run \
  --disable-gpu \
  --disable-extensions \
  --disable-features=Translate \
  $OZONE
