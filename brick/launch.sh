#!/bin/sh
# Prolink Lights standalone launcher for a TrimUI Brick Pro (spruceOS).
APP="$(cd "$(dirname "$0")" && pwd)"
export HOME="/mnt/SDCARD/Saves/flip/home"
export XDG_CACHE_HOME="$APP/.cache"
export PYTHONPATH="$APP/app:$APP/lib/py312"
export PYTHONDONTWRITEBYTECODE=1
export SDL_NOMOUSE=1
export PROLINK_LIGHTS_DATA="$APP/data"
export PROLINK_LIGHTS_HOST=127.0.0.1
export PROLINK_LIGHTS_PORT=4780
mkdir -p "$APP/.cache" "$APP/logs"

# Stop an engine or LED companion left over from an interrupted run.
if [ -f "$APP/logs/engine.pid" ]; then
    oldpid="$(cat "$APP/logs/engine.pid" 2>/dev/null)"
    if [ -n "$oldpid" ] && [ -d "/proc/$oldpid" ]; then
        kill "$oldpid" 2>/dev/null || true
    fi
fi
if [ -f "$APP/logs/leds.pid" ]; then
    oldpid="$(cat "$APP/logs/leds.pid" 2>/dev/null)"
    if [ -n "$oldpid" ] && [ -d "/proc/$oldpid" ]; then
        kill "$oldpid" 2>/dev/null || true
    fi
fi

truncate_log() {
    f="$1"
    if [ -f "$f" ] && [ "$(wc -c < "$f" 2>/dev/null || echo 0)" -gt 1048576 ]; then
        tail -c 262144 "$f" > "$f.tmp" 2>/dev/null && mv "$f.tmp" "$f" 2>/dev/null
    fi
}
truncate_log "$APP/logs/engine.log"
truncate_log "$APP/logs/leds.log"

# The Brick Pro has 1 GB RAM and no external server: the engine must run here.
HOST=127.0.0.1 PORT=4780 "$APP/node/node" "$APP/server.js" >> "$APP/logs/engine.log" 2>&1 < /dev/null &
ENGINE_PID=$!
echo "$ENGINE_PID" > "$APP/logs/engine.pid"
LED_PID=""
cleanup() {
    if [ -n "$LED_PID" ] && [ -d "/proc/$LED_PID" ]; then
        kill "$LED_PID" 2>/dev/null || true
    fi
    if [ -n "$ENGINE_PID" ] && [ -d "/proc/$ENGINE_PID" ]; then
        kill "$ENGINE_PID" 2>/dev/null || true
    fi
}
trap cleanup EXIT INT TERM HUP

# Wait for the local engine before showing the control surface.  Kept short:
# if it fails the UI itself reports that it is waiting, with the engine log.
i=0
while [ "$i" -lt 100 ]; do
    if curl -fsS --max-time 1 http://127.0.0.1:4780/api/bootstrap >/dev/null 2>&1; then
        break
    fi
    i=$((i + 1))
    sleep 0.1
done

# Mirror the live show palette onto the Brick Pro's own RGB zones and pulse
# them on the CDJ beat.  The companion is independent of the display loop and
# restores Spruce's menu colours when this launcher exits.
if [ -f "$APP/leds.js" ]; then
    "$APP/node/node" "$APP/leds.js" >> "$APP/logs/leds.log" 2>&1 < /dev/null &
    LED_PID=$!
    echo "$LED_PID" > "$APP/logs/leds.pid"
fi

LD_PRELOAD=/usr/lib/libSDL2-2.0.so.0 "$APP/py/bin/python3.12" "$APP/app/main.py" >> "$APP/logs/app.log" 2>&1
