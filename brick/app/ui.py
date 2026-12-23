"""Prolink Lights — Brick Pro controller-first UI (1024x768)."""
import base64
import math
import os
import time
import pygame

W, H = 1024, 768
MARGIN = 14
TOP = 76
BOTTOM = 734

BG0 = (7, 8, 16)
BG1 = (6, 7, 13)
PANEL = (15, 19, 33)
PANEL2 = (21, 26, 43)
PANEL3 = (26, 32, 51)
CARD = (19, 24, 39)
BORDER = (43, 51, 70)
BORDER_SOFT = (32, 39, 55)
TEXT = (237, 241, 255)
MUTED = (143, 152, 178)
DIM = (93, 102, 128)
CYAN = (53, 245, 208)
VIOLET = (155, 93, 229)
PINK = (255, 77, 141)
AMBER = (255, 183, 3)
GREEN = (55, 245, 140)
DANGER = (255, 92, 122)
WHITE = (255, 255, 255)

THEMES = [
    ('auto', 'Auto', ['#35f5d0', '#9b5de5', '#ff4d8d', '#ffb703']),
    ('aurora', 'Aurora', ['#00f5d4', '#00bbf9', '#9b5de5', '#f15bb5']),
    ('solar', 'Solar', ['#ffb703', '#fb8500', '#ff4d6d', '#8338ec']),
    ('glacier', 'Glacier', ['#e0fbfc', '#98c1d9', '#3d5a80', '#00b4d8']),
    ('ultraviolet', 'Ultra', ['#7b2cbf', '#c77dff', '#ff4d6d', '#3a0ca3']),
    ('ember', 'Ember', ['#ff6d00', '#ff9500', '#ff3d00', '#6a040f']),
    ('prism', 'Prism', ['#00f5d4', '#fee440', '#ff006e', '#8338ec', '#3a86ff']),
    ('acid', 'Acid', ['#adff00', '#00ffc8', '#00e5ff', '#ff00e5']),
    ('noir', 'Noir', ['#f8f9fa', '#adb5bd', '#495057', '#dee2e6']),
]
THEME_KEYS = [t[0] for t in THEMES]

PHRASE_COLORS = {
    'Intro': (53, 245, 208, 32),
    'Up': (155, 93, 229, 40),
    'Chorus': (255, 77, 141, 38),
    'Down': (90, 120, 255, 30),
    'Bridge': (120, 130, 220, 34),
    'Outro': (255, 183, 3, 32),
    'Verse': (110, 170, 255, 24),
    'Unknown': (255, 255, 255, 12),
    'Track': (255, 255, 255, 8),
}

GOVEE_FX_LABELS = {
    'pulse': 'PULSE', 'chase': 'CHASE', 'double-run': 'DBL RUN', 'flag-run': 'FLAG',
    'chaser': 'CHASER', 'moving-chaser': 'M-CHASE', 'strobe-chaser': 'STROBE',
    'spiral': 'SPIRAL', 'wipe': 'WIPE', 'fire': 'FIRE', 'rainbow': 'RAINBOW',
    'lightning': 'LIGHTNG', 'police': 'POLICE', 'paparazzi': 'PAPARAZ',
    'firework': 'FIREWRK', 'explosion': 'BOOM', 'welding': 'WELD', 'tv': 'TV',
    'bad-bulb': 'BADBULB', 'disco': 'DISCO', 'candle': 'CANDLE', 'marching': 'MARCH',
    'driving': 'DRIVE', 'rain': 'RAIN', 'multi-color': 'MULTI', 'static': 'STATIC',
    'gradient': 'GRAD', 'manual': 'MANUAL',
}

PLAY_STATE_LABEL = {
    0: 'EMPTY', 2: 'LOADING', 3: 'PLAYING', 4: 'LOOPING', 5: 'PAUSED', 6: 'CUED',
    7: 'CUE PLAY', 8: 'PLATTER HELD', 9: 'SEARCH', 14: 'SPUN DOWN', 17: 'ENDED',
}

DEFAULT_CONTROLS = {
    'a': 1, 'b': 0, 'x': 2, 'y': 3, 'l1': 4, 'r1': 5,
    'select': 6, 'start': 7, 'l2': 8, 'r2': 9, 'function': 10,
}

# CDJ-style detail waveform.  The engine exposes 3-band detail at ~50 Hz;
# 16 seconds across the wide now-playing panel gives roughly one sample per
# pixel and enough context to read incoming hot cues.
WAVE_WINDOW_MS = 16000.0
WAVE_SPLIT_GAP = 6
WAVE_OVERVIEW_H = 26
WAVE_LOW = (28, 88, 255)
WAVE_MID = (255, 170, 48)
WAVE_HIGH = (247, 248, 255)


def clamp(v, lo, hi):
    return lo if v < lo else hi if v > hi else v


def fmt_time(ms):
    try:
        total = max(0, int(float(ms) / 1000.0))
    except Exception:
        return '0:00'
    return '%d:%02d' % (total // 60, total % 60)


def hex_rgb(s):
    try:
        return (int(s[1:3], 16), int(s[3:5], 16), int(s[5:7], 16))
    except Exception:
        return (160, 170, 190)


def palette_rgb(palette, fallback=None):
    if not palette:
        return fallback or [hex_rgb(c) for c in ['#35f5d0', '#9b5de5', '#ff4d8d', '#ffb703']]
    out = []
    for c in palette:
        if isinstance(c, str):
            out.append(hex_rgb(c))
        elif isinstance(c, (list, tuple)) and len(c) >= 3:
            out.append((int(c[0]), int(c[1]), int(c[2])))
    return out or (fallback or [(53, 245, 208)])


def theme_palette(theme):
    key = str(theme or 'auto').lower()
    for tkey, _label, swatch in THEMES:
        if tkey == key:
            return [hex_rgb(c) for c in swatch]
    return [hex_rgb(c) for c in THEMES[0][2]]


def lerp_color(a, b, t):
    t = clamp(t, 0.0, 1.0)
    return (int(a[0] + (b[0] - a[0]) * t), int(a[1] + (b[1] - a[1]) * t), int(a[2] + (b[2] - a[2]) * t))


def gradient_at(colors, t):
    if not colors:
        return (255, 255, 255)
    if len(colors) == 1:
        return colors[0]
    p = clamp(t, 0.0, 1.0) * (len(colors) - 1)
    i = min(len(colors) - 2, int(p))
    return lerp_color(colors[i], colors[i + 1], p - i)


class UI:
    def __init__(self, screen, backend, base_dir):
        self.screen = screen
        self.backend = backend
        self.base_dir = base_dir
        self.font_dir = os.path.join(base_dir, 'assets', 'fonts')
        self.font_paths = {
            'regular': os.path.join(self.font_dir, 'NotoSansJP-Regular.ttf'),
            'medium': os.path.join(self.font_dir, 'NotoSansJP-Medium.ttf'),
            'bold': os.path.join(self.font_dir, 'NotoSansJP-Bold.ttf'),
            'cond': os.path.join(self.font_dir, 'BarlowCondensed-Light.ttf'),
        }
        self.fonts = {}
        self.text_cache = {}
        self.fit_cache = {}
        self.bg = self._make_background()
        self.page = int(os.environ.get('PROLINK_LIGHTS_PAGE', '0')) % 2
        self.help = bool(os.environ.get('PROLINK_LIGHTS_HELP'))
        self.quit_requested = False
        self.toast = ''
        self.toast_until = 0.0
        self.settings = {}
        self.local_change_at = 0.0
        self.pending_show = {}
        self.last_show_sent = 0.0
        self.snapshot = None
        self.received_at = 0.0
        self.online = False
        self.engine_error = None
        self.wave_cache = {}
        self.waveform_details = {}
        self.waveform_error = None
        self.wave_detail_cache = {}
        self.wave_overview_cache = {}
        self.preview_cache = None
        self.started = time.monotonic()
        self.start_down_at = None
        self.start_fired = False
        self.y_down_at = None
        self.y_fired = False
        self.whiteout = False
        self.whiteout_change_at = 0.0
        self.r2_down = False
        self.l2_down = False
        self.hat = (0, 0)
        self.hat_y_repeat = 0.0
        self.hat_y_started = 0.0
        self.hat_x_last = 0
        self.axis_last_send = 0.0
        self.axis_values = [0.0] * 8
        self.manual_engaged = False
        self.manual_last_sent = 0.0
        self.buttons_prev = {}
        self.key_actions = {
            pygame.K_UP: 'up', pygame.K_DOWN: 'down', pygame.K_LEFT: 'left', pygame.K_RIGHT: 'right',
            pygame.K_a: 'a', pygame.K_b: 'b', pygame.K_x: 'x', pygame.K_y: 'y',
            pygame.K_q: 'l1', pygame.K_e: 'r1', pygame.K_RETURN: 'select',
            pygame.K_LSHIFT: 'start',
        }
        self.controls = dict(DEFAULT_CONTROLS)
        self._load_controls()
        self.button_actions = {v: k for k, v in self.controls.items()}
        self.joy = None
        self.joy_axes = 0
        self.analog_triggers = False
        self._init_joystick()
        self.shot_path = os.environ.get('PROLINK_LIGHTS_SHOT', '')
        self.shot_after = float(os.environ.get('PROLINK_LIGHTS_SHOT_AFTER', '5'))
        self.shot_saved = False

    # ---------------------------------------------------------------- setup
    def _load_controls(self):
        path = os.path.join(self.base_dir, 'controls.json')
        try:
            import json
            with open(path, 'r', encoding='utf-8') as f:
                data = json.load(f)
            if isinstance(data, dict):
                for key in list(self.controls):
                    if isinstance(data.get(key), int):
                        self.controls[key] = data[key]
        except Exception:
            pass

    def _init_joystick(self):
        try:
            pygame.joystick.init()
            if pygame.joystick.get_count() > 0:
                self.joy = pygame.joystick.Joystick(0)
                self.joy.init()
                self.joy_axes = self.joy.get_numaxes()
                self.analog_triggers = self.joy_axes >= 6
        except Exception:
            self.joy = None
            self.joy_axes = 0
            self.analog_triggers = False

    def _make_background(self):
        surf = pygame.Surface((W, H)).convert()
        for y in range(H):
            t = y / max(1, H - 1)
            surf.fill(lerp_color((8, 11, 20), (5, 6, 12), t), (0, y, W, 1))
        # Soft colour pools like the dashboard background.
        for cx, cy, radius, colour, alpha in (
            (150, -70, 470, (53, 245, 208), 22),
            (900, 40, 530, (155, 93, 229), 32),
        ):
            glow = pygame.Surface((radius * 2, radius * 2), pygame.SRCALPHA)
            for r in range(radius, 0, -16):
                a = int(alpha * (1 - r / radius) ** 2)
                if a <= 0:
                    continue
                pygame.draw.circle(glow, colour + (a,), (radius, radius), r)
            surf.blit(glow, (cx - radius, cy - radius))
        return surf

    # ---------------------------------------------------------------- text
    def _font(self, weight, size):
        key = (weight, size)
        font = self.fonts.get(key)
        if font is None:
            path = self.font_paths.get(weight, self.font_paths['regular'])
            try:
                font = pygame.font.Font(path, size)
            except Exception:
                font = pygame.font.Font(None, size)
            self.fonts[key] = font
        return font

    def _text_surface(self, text, weight, size, colour, tracking=0):
        text = '' if text is None else str(text)
        key = (text, weight, size, colour, tracking)
        surf = self.text_cache.get(key)
        if surf is not None:
            return surf
        font = self._font(weight, size)
        if tracking:
            glyphs = [font.render(ch, True, colour) for ch in text]
            width = sum(font.size(ch)[0] for ch in text) + max(0, len(text) - 1) * tracking
            height = font.get_height()
            surf = pygame.Surface((max(1, width), max(1, height)), pygame.SRCALPHA)
            x = 0
            for ch, glyph in zip(text, glyphs):
                surf.blit(glyph, (x, 0))
                x += font.size(ch)[0] + tracking
        else:
            surf = font.render(text, True, colour)
        if len(self.text_cache) > 3500:
            self.text_cache.clear()
        self.text_cache[key] = surf
        return surf

    def _text_width(self, text, weight, size, tracking=0):
        font = self._font(weight, size)
        if tracking:
            return sum(font.size(ch)[0] for ch in str(text)) + max(0, len(str(text)) - 1) * tracking
        return font.size(str(text))[0]

    def _fit(self, text, weight, size, max_width):
        text = '' if text is None else str(text)
        font = self._font(weight, size)
        key = (text, weight, size, max_width)
        cached = self.fit_cache.get(key)
        if cached is not None:
            return cached
        if font.size(text)[0] <= max_width:
            result = text
        else:
            ell = '...'
            lo, hi = 0, len(text)
            while lo < hi:
                mid = (lo + hi + 1) // 2
                if font.size(text[:mid] + ell)[0] <= max_width:
                    lo = mid
                else:
                    hi = mid - 1
            result = text[:lo].rstrip() + ell
        self.fit_cache[key] = result
        return result

    def _text(self, text, x, y, weight='regular', size=15, colour=TEXT, align='left', maxw=None, tracking=0):
        if maxw is not None:
            text = self._fit(text, weight, size, maxw)
        surf = self._text_surface(text, weight, size, colour, tracking)
        if align == 'right':
            x -= surf.get_width()
        elif align == 'center':
            x -= surf.get_width() // 2
        self.screen.blit(surf, (int(x), int(y)))
        return surf.get_width()

    # ---------------------------------------------------------------- primitives
    def _panel(self, rect, fill=PANEL, border=BORDER, radius=16):
        x, y, w, h = [int(v) for v in rect]
        pygame.draw.rect(self.screen, fill, (x, y, w, h), border_radius=radius)
        pygame.draw.rect(self.screen, border, (x, y, w, h), width=1, border_radius=radius)

    def _pill(self, text, x, y, colour, fill=None, border=None, size=11, weight='medium', tracking=0.8, pad=8, height=24):
        width = self._text_width(text, weight, size, tracking) + pad * 2
        rect = pygame.Rect(int(x), int(y), int(width), height)
        pygame.draw.rect(self.screen, fill or (14, 19, 34), rect, border_radius=height // 2)
        if border:
            pygame.draw.rect(self.screen, border, rect, width=1, border_radius=height // 2)
        self._text(text, rect.x + pad, rect.y + (height - self._font(weight, size).get_height()) // 2 - 1,
                   weight, size, colour, tracking=tracking)
        return width

    def _dot(self, x, y, colour, r=5):
        pygame.draw.circle(self.screen, colour, (int(x), int(y)), r)

    def _header(self):
        snap = self.snapshot or {}
        now = time.localtime()
        # logo mark: the seven tilted tiles from the dashboard
        pts = [(22, 9), (13, 16), (31, 16), (8, 28), (22, 28), (36, 28), (22, 39)]
        cols = [CYAN, (89, 167, 255), VIOLET, CYAN, WHITE, CYAN, VIOLET]
        for i, ((cx, cy), col) in enumerate(zip(pts, cols)):
            cx += MARGIN
            cy += 12
            a = 5.5
            poly = [(cx, cy - a), (cx + a, cy), (cx, cy + a), (cx - a, cy)]
            pygame.draw.polygon(self.screen, col, poly)
        wx = MARGIN + 50
        self._text('PROLINK ', wx, 13, 'bold', 20, TEXT, tracking=2)
        pw = self._text_width('PROLINK ', 'bold', 20, 2)
        self._text('LIGHTS', wx + pw, 13, 'bold', 20, CYAN, tracking=2)
        self._text('REKORDBOX ANALYSIS  >  NANOLEAF', wx + 1, 40, 'medium', 10, DIM, tracking=1)

        mode = str(snap.get('mode') or 'live').upper()
        self._pill(mode, 276, 22, WHITE if mode == 'LIVE' else AMBER,
                   fill=(16, 23, 35), border=(53, 245, 208) if mode == 'LIVE' else (255, 183, 3),
                   size=12, weight='bold', tracking=1.4, pad=12, height=30)
        frame = snap.get('frame') or {}
        if frame.get('strobe'):
            col = (255, 0, 0) if int(frame.get('strobePhase') or 0) else (0, 0, 255)
            self._pill('L2 STROBE', 348, 22, WHITE, fill=col, border=WHITE,
                       size=12, weight='bold', tracking=1.2, pad=12, height=30)

        # right-side status chips, drawn right-to-left
        x = W - MARGIN
        clock = time.strftime('%H:%M:%S', now)
        cw = self._text_width(clock, 'medium', 15, 0.6)
        self._text(clock, x, 16, 'medium', 15, MUTED, align='right', tracking=0.6)
        x -= cw + 14
        prolink = snap.get('prolink') or {}
        if prolink.get('connected'):
            p_state, p_col = 'ONLINE', GREEN
        elif prolink.get('connecting'):
            p_state, p_col = 'LINKING', AMBER
        else:
            p_state, p_col = 'OFFLINE', DANGER
        nl = snap.get('nanoleaf') or {}
        controllers = nl.get('controllers') or []
        if nl.get('connected') and nl.get('streaming'):
            n_state, n_col = 'STREAMING', GREEN
        elif nl.get('connected'):
            n_state, n_col = 'READY', AMBER
        elif controllers:
            n_state, n_col = 'OFFLINE', DANGER
        else:
            n_state, n_col = 'NONE', DIM
        gv = snap.get('govee') or {}
        g_devices = gv.get('devices') or []
        if gv.get('enabled', True) and any(d.get('on') for d in g_devices):
            g_state, g_col = 'ON', GREEN
        elif g_devices:
            g_state, g_col = 'IDLE', AMBER
        else:
            g_state, g_col = 'OFF', DIM
        chips = [
            ('PRO DJ LINK', p_state, p_col),
            ('NANOLEAF', n_state, n_col),
            ('GOVEE', g_state, g_col),
        ]
        for label, value, col in reversed(chips):
            label_w = self._text_width(label, 'medium', 11, 0.7)
            value_w = self._text_width(value, 'bold', 12, 0.5)
            chip_w = int(label_w + value_w + 28)
            x -= chip_w
            rect = pygame.Rect(x, 18, chip_w, 28)
            pygame.draw.rect(self.screen, (13, 18, 32), rect, border_radius=14)
            pygame.draw.rect(self.screen, BORDER_SOFT, rect, width=1, border_radius=14)
            self._text(label, x + 9, 23, 'medium', 11, MUTED, tracking=0.7)
            self._text(value, x + 9 + label_w + 7, 22, 'bold', 12, col, tracking=0.5)
            x -= 7

    def _footer(self):
        self._text('L1 / R1  PAGE', MARGIN, 743, 'medium', 12, MUTED, tracking=0.8)
        tab_x = MARGIN + 92
        for idx, label in enumerate(('DASH', 'SYSTEM')):
            active = (self.page == idx)
            colour = WHITE if active else DIM
            w = self._text_width(label, 'bold', 13, 1)
            if active:
                pygame.draw.rect(self.screen, CYAN, (tab_x, 758, w, 2))
            self._text(label, tab_x, 743, 'bold', 13, colour, tracking=1)
            tab_x += w + 18

        if self.page == 0:
            hint = 'D-PAD THEME/BRIGHT   R STICK ENERGY/MOTION   L2 STROBE   L STICK MANUAL   A PUNCH   B BLACKOUT   R2 WHITE'
        else:
            hint = 'A PUNCH   B BLACKOUT   L2 STROBE   R2 WHITE   X RESTREAM   HOLD Y RECONNECT   HOLD START EXIT'
        self._text(hint, W - MARGIN, 743, 'medium', 12, MUTED, align='right', tracking=0.5)

    # ---------------------------------------------------------------- data helpers
    def _sync_state(self, snap, received_at):
        self.snapshot = snap
        self.received_at = received_at
        if not snap:
            return
        server = snap.get('settings') or {}
        now = time.monotonic()
        if not self.settings:
            self.settings = dict(server)
        elif now - self.local_change_at > 0.75:
            self.settings = dict(server)
        if now - self.whiteout_change_at > 0.45:
            self.whiteout = bool(snap.get('whiteout'))

    def _active(self, snap):
        frame = (snap or {}).get('frame') or {}
        active = frame.get('active') or {}
        track = (snap or {}).get('track') or {}
        return active, track

    def _manual_state(self):
        frame = (self.snapshot or {}).get('frame') or {}
        manual = frame.get('manual') or {}
        return manual if manual.get('active') else {}

    @staticmethod
    def _settings_get(settings, key, default):
        value = settings.get(key, default)
        if isinstance(default, (int, float)) and value is not None:
            try:
                return float(value)
            except Exception:
                return default
        return value

    # ---------------------------------------------------------------- input
    def _button_action(self, number):
        # On the Brick Pro the triggers are analog axes, so ignore their
        # button-side aliases and leave L3/R3/Menu to the system.  Pads with
        # digital L2/R2 still reach the strobe/white actions through the
        # mapping from controls.json.
        if self.analog_triggers and number in (self.controls.get('l2'), self.controls.get('r2')):
            return None
        return self.button_actions.get(number)

    def handle_event(self, ev):
        if ev.type == pygame.QUIT:
            self.quit_requested = True
            return
        if ev.type == pygame.KEYDOWN:
            if ev.key == pygame.K_ESCAPE:
                self.quit_requested = True
                return
            action = self.key_actions.get(ev.key)
            if action:
                if action in ('left', 'right', 'up', 'down'):
                    self._dpad(action)
                else:
                    self._press(action)
            return
        if ev.type == pygame.JOYBUTTONDOWN:
            action = self._button_action(ev.button)
            if action:
                self._press(action)
            return
        if ev.type == pygame.JOYBUTTONUP:
            action = self._button_action(ev.button)
            if action:
                self._release(action)
            return
        if ev.type == pygame.JOYHATMOTION:
            dx, dy = ev.value
            old = self.hat
            self.hat = (dx, dy)
            if self.help:
                return
            if dx and dx != old[0]:
                self._cycle_theme(1 if dx > 0 else -1)
            if dy and dy != old[1]:
                self._dpad('up' if dy > 0 else 'down')
                self.hat_y_started = time.monotonic()
                self.hat_y_repeat = self.hat_y_started
            return

    def _press(self, action):
        now = time.monotonic()
        if action == 'select':
            if not self.help:
                self._send_manual(False)
                self._set_strobe(False)
            self.help = not self.help
            return
        if self.help:
            if action == 'b':
                self.help = False
            return
        if action == 'start':
            self.start_down_at = now
            self.start_fired = False
            return
        if action == 'y':
            self.y_down_at = now
            self.y_fired = False
            return
        if action in ('l1', 'r1'):
            self.page = (self.page + (1 if action == 'r1' else -1)) % 2
            return
        if action == 'a':
            self._apply_show({'punch': not bool(self.settings.get('punch', True))})
            return
        if action == 'b':
            self._apply_show({'blackout': not bool(self.settings.get('blackout', False))})
            return
        if action == 'x':
            self.backend.post('/api/nanoleaf/refresh', {})
            self._toast('RESTREAMING NANOLEAF CONTROLLERS')
            return
        if action == 'l2':
            self._set_strobe(True)
            return
        if action == 'r2':
            self._toggle_whiteout()
            return
        if action == 'l3':
            self.page = (self.page + 1) % 2
            return
        if action == 'r3':
            return
        if action == 'menu':
            return

    def _release(self, action):
        now = time.monotonic()
        if action == 'start' and self.start_down_at is not None:
            if not self.start_fired and now - self.start_down_at < 1.0:
                self._toast('HOLD START TO EXIT')
            self.start_down_at = None
        elif action == 'y' and self.y_down_at is not None:
            if not self.y_fired and now - self.y_down_at < 0.75:
                self._toast('HOLD Y TO RECONNECT PRO DJ LINK')
            self.y_down_at = None
        elif action == 'l2':
            self._set_strobe(False)

    def _dpad(self, direction):
        if direction in ('left', 'right'):
            self._cycle_theme(1 if direction == 'right' else -1)
        elif direction in ('up', 'down'):
            self._brightness_step(1 if direction == 'up' else -1)

    def _cycle_theme(self, direction):
        cur = str(self.settings.get('theme', 'auto'))
        try:
            idx = THEME_KEYS.index(cur)
        except ValueError:
            idx = 0
        new = THEME_KEYS[(idx + direction) % len(THEME_KEYS)]
        self._apply_show({'theme': new})
        self._toast('THEME  ' + new.upper())

    def _brightness_step(self, direction):
        cur = self._settings_get(self.settings, 'brightness', 0.82)
        self._apply_show({'brightness': clamp(cur + direction * 0.05, 0.0, 1.0)})

    def _manual_allowed(self):
        if not self.online:
            return False
        snap = self.snapshot or {}
        prolink = snap.get('prolink') or {}
        decks = snap.get('decks') or []
        playing = any(isinstance(d, dict) and bool(d.get('isPlaying')) for d in decks)
        if not playing:
            active = (snap.get('frame') or {}).get('active') or {}
            playing = bool(active.get('isPlaying'))
        # The left stick is a manual VJ control only while there is no live
        # deck, or while there is no Pro DJ Link connection to follow.
        return (not bool(prolink.get('connected'))) or (not playing)

    def _send_manual(self, engaged, x=0.0, y=0.0, now=None):
        if engaged:
            now = time.monotonic() if now is None else now
            if now - self.manual_last_sent >= 0.08:
                self.manual_last_sent = now
                self.manual_engaged = True
                self.backend.post('/api/manual', {'x': float(x), 'y': float(y), 'engaged': True})
            return
        if self.manual_engaged:
            self.manual_engaged = False
            self.manual_last_sent = 0.0
            self.backend.post('/api/manual', {'x': 0.0, 'y': 0.0, 'engaged': False})

    def _apply_show(self, patch):
        for key, value in patch.items():
            self.settings[key] = value
        self.pending_show.update(patch)
        self.local_change_at = time.monotonic()

    def _flush_show(self, now):
        if self.pending_show and now - self.last_show_sent >= 0.09:
            body = self.pending_show
            self.pending_show = {}
            self.last_show_sent = now
            self.backend.post('/api/show', body)

    def _toast(self, text):
        self.toast = text
        self.toast_until = time.monotonic() + 2.0

    def _toggle_whiteout(self):
        self.whiteout = not self.whiteout
        self.whiteout_change_at = time.monotonic()
        self.backend.post('/api/white', {'enabled': self.whiteout})
        self._toast('ALL WHITE' if self.whiteout else 'VISUALS RESTORED')

    def _set_strobe(self, down):
        down = bool(down)
        if down == self.l2_down:
            return
        self.l2_down = down
        self.backend.post('/api/strobe', {'enabled': down})

    # ---------------------------------------------------------------- update
    def update(self, dt):
        snap, received_at, online, error = self.backend.get()
        detail_getter = getattr(self.backend, 'get_waveform_details', None)
        if detail_getter:
            self.waveform_details, self.waveform_error = detail_getter()
        elif getattr(self.backend, 'get_waveform', None):
            # Backward compatibility for a standalone fake/older backend.
            old_detail, self.waveform_error = self.backend.get_waveform()
            self.waveform_details = {}
            if old_detail:
                self.waveform_details['%s:%s' % (
                    old_detail.get('deckId'), old_detail.get('trackId'),
                )] = old_detail
        else:
            self.waveform_details, self.waveform_error = {}, None
        self.online = online
        self.engine_error = error
        self._sync_state(snap, received_at)
        now = time.monotonic()

        if self.snapshot is not None and now - self.local_change_at > 0.75:
            server = self.snapshot.get('settings') or {}
            if server:
                self.settings = dict(server)
        self._flush_show(now)

        if self.backend.command_error and now - self.backend.command_error_at < 4.0:
            self._toast('ENGINE: ' + self.backend.command_error[:60])

        # held D-pad vertical repeats
        if not self.help and self.hat[1] and now - self.hat_y_repeat > 0.12:
            self._brightness_step(1 if self.hat[1] > 0 else -1)
            self.hat_y_repeat = now

        # long presses
        if self.start_down_at is not None and not self.start_fired and now - self.start_down_at >= 1.0:
            self.start_fired = True
            self.quit_requested = True
        if self.y_down_at is not None and not self.y_fired and now - self.y_down_at >= 0.75:
            self.y_fired = True
            self.backend.post('/api/prolink/reconnect', {})
            self._toast('RECONNECTING PRO DJ LINK')

        self._analog(now)

        if self.shot_path and not self.shot_saved and time.monotonic() - self.started >= self.shot_after:
            try:
                pygame.image.save(self.screen, self.shot_path)
                print('screenshot saved', self.shot_path, flush=True)
            except Exception as exc:
                print('screenshot failed:', exc, flush=True)
            self.shot_saved = True
            self.quit_requested = True

    def _analog(self, now):
        if not self.joy:
            return
        if self.help:
            self._send_manual(False)
            self._set_strobe(False)
            return
        try:
            # R2 toggles the white wash. L2 is a momentary performance trigger
            # for the fastest red/blue strobe; it no longer changes brightness.
            if self.joy_axes >= 6:
                r2 = (self.joy.get_axis(5) + 1.0) / 2.0
                if r2 > 0.55 and not self.r2_down:
                    self.r2_down = True
                    self._toggle_whiteout()
                elif r2 < 0.25:
                    self.r2_down = False
                l2 = (self.joy.get_axis(2) + 1.0) / 2.0
                if l2 > 0.55:
                    self._set_strobe(True)
                elif l2 < 0.32:
                    self._set_strobe(False)
        except Exception:
            pass
        if now - self.axis_last_send < 0.09:
            return
        self.axis_last_send = now
        changed = {}
        manual_engaged = False
        manual_x = 0.0
        manual_y = 0.0
        try:
            # Right stick X = motion speed.
            rx = self.joy.get_axis(3) if self.joy_axes > 3 else 0.0
            if abs(rx) > 0.22:
                cur = self._settings_get(self.settings, 'motion', 1.0)
                changed['motion'] = clamp(cur + rx * 0.10, 0.2, 2.0)
            # Right stick Y = energy / contrast (up increases).
            ry = self.joy.get_axis(4) if self.joy_axes > 4 else 0.0
            if abs(ry) > 0.22:
                cur = self._settings_get(self.settings, 'intensity', 0.69)
                changed['intensity'] = clamp(cur - ry * 0.06, 0.0, 1.0)
            # The left stick no longer changes settings: when the rig is idle
            # (or Pro DJ Link is down) it becomes a manual VJ controller.
            lx = self.joy.get_axis(0) if self.joy_axes > 0 else 0.0
            ly = self.joy.get_axis(1) if self.joy_axes > 1 else 0.0
            if self._manual_allowed() and math.hypot(lx, ly) > 0.18:
                manual_engaged = True
                manual_x = lx
                manual_y = ly
        except Exception:
            pass
        self._send_manual(manual_engaged, manual_x, manual_y, now)
        if changed:
            self._apply_show(changed)

    # ---------------------------------------------------------------- draw
    def draw(self):
        self.screen.blit(self.bg, (0, 0))
        if self.snapshot is None:
            self._draw_loading()
            return
        self._header()
        if self.page == 0:
            self._draw_dashboard()
        else:
            self._draw_system()
        self._footer()
        if self.help:
            self._draw_help()
        if self.toast and time.monotonic() < self.toast_until:
            tw = self._text_width(self.toast, 'bold', 14, 0.6)
            x = (W - tw) // 2 - 18
            y = BOTTOM - 38
            rect = pygame.Rect(x, y, tw + 36, 30)
            pygame.draw.rect(self.screen, (13, 18, 32), rect, border_radius=15)
            pygame.draw.rect(self.screen, (53, 245, 208), rect, width=1, border_radius=15)
            self._text(self.toast, W // 2, y + 5, 'bold', 14, TEXT, align='center', tracking=0.6)

    def _draw_loading(self):
        self._header()
        cy = H // 2 - 70
        self._text('PROLINK LIGHTS', W // 2, cy, 'bold', 34, TEXT, align='center', tracking=3)
        self._text('STARTING LIGHTING ENGINE', W // 2, cy + 54, 'medium', 15, MUTED, align='center', tracking=2)
        dots = '.' * (1 + int((time.monotonic() - self.started) * 2) % 3)
        self._text('LOCAL ENGINE' + dots, W // 2, cy + 80, 'medium', 13, DIM, align='center', tracking=1.4)
        if self.engine_error and time.monotonic() - self.started > 6:
            self._text('WAITING FOR LOCAL ENGINE', W // 2, cy + 120, 'medium', 12, AMBER, align='center', tracking=1)
            self._text(self.engine_error[:80], W // 2, cy + 142, 'regular', 11, DIM, align='center')
        self._footer()

    def _lane_slots(self):
        """Up to two stable deck lanes, with placeholders for empty slots."""
        snap = self.snapshot or {}
        decks = [d for d in (snap.get('decks') or []) if isinstance(d, dict)]
        deck_by_id = {d.get('id'): d for d in decks}
        rows = []
        for lane in (snap.get('lanes') or []):
            if not isinstance(lane, dict):
                continue
            track = lane.get('track')
            if not isinstance(track, dict):
                continue
            deck_id = lane.get('deckId')
            rows.append({'deck_id': deck_id, 'deck': deck_by_id.get(deck_id) or {}, 'track': track})
        if not rows:
            active, track = self._active(snap)
            if active and track:
                deck_id = active.get('deckId')
                rows.append({'deck_id': deck_id, 'deck': deck_by_id.get(deck_id) or active, 'track': track})
        rows = rows[:2]
        used = {row['deck_id'] for row in rows}
        remaining = [d for d in decks if d.get('id') not in used]
        slots = []
        for i in range(2):
            if i < len(rows):
                slots.append(rows[i])
            else:
                deck = remaining.pop(0) if remaining else {}
                slots.append({'deck_id': deck.get('id'), 'deck': deck, 'track': None})
        return slots

    def _draw_lanes(self):
        rail_x = W - MARGIN - 304
        x = MARGIN
        y = TOP
        w = rail_x - 12 - x
        h = BOTTOM - TOP
        lane_gap = 12
        lane_h = (h - lane_gap) // 2
        slots = self._lane_slots()
        for index, slot in enumerate(slots):
            ly = y + index * (lane_h + lane_gap)
            self._draw_lane_slot(slot, index, x, ly, w, lane_h)

    def _draw_lane_slot(self, slot, index, x, y, w, h):
        deck = slot.get('deck') or {}
        track = slot.get('track')
        playing = bool(deck.get('isPlaying'))
        self._panel((x, y, w, h), border=(48, 94, 106) if playing else BORDER)
        ix = x + 14
        iw = w - 28
        name = str(deck.get('name') or 'DECK %d' % (index + 1)).upper()
        self._text(name, ix, y + 11, 'medium', 13, MUTED, tracking=1.1)

        if not track:
            self._pill('NO TRACK', x + w - 14 - 88, y + 8, DIM, border=BORDER_SOFT,
                       size=11, weight='bold', tracking=0.8, pad=9, height=22)
            self._text('Waiting for a track on this deck...', ix, y + 132, 'regular', 18, DIM)
            self._text('Load a CDJ and it appears here as a live scrolling waveform.', ix, y + 164, 'regular', 12, DIM)
            return

        title = track.get('title') or deck.get('title') or 'Untitled'
        artist = track.get('artist') or deck.get('artist') or ''
        state = PLAY_STATE_LABEL.get(deck.get('playState'), '')
        chip_specs = []
        if state:
            chip_specs.append((state, CYAN if playing else MUTED, BORDER_SOFT))
        if deck.get('isOnAir'):
            chip_specs.append(('ON AIR', GREEN, GREEN))
        phrase = deck.get('phrase') or track.get('phrase')
        if phrase:
            chip_specs.append((str(phrase).upper(), PINK, (120, 45, 76)))
        chip_widths = [self._text_width(label, 'bold', 12, 0.8) + 18 for label, _, _ in chip_specs]
        chips_total = sum(chip_widths) + 6 * max(0, len(chip_widths) - 1)
        px = ix + iw - chips_total
        for (label, fg, border), cw in zip(chip_specs, chip_widths):
            self._pill(label, px, y + 8, fg, border=border, size=12, weight='bold',
                       tracking=0.8, pad=9, height=24)
            px += cw + 6

        self._text(title, ix, y + 31, 'bold', 26, TEXT, maxw=iw, tracking=0.2)
        pos, duration = self._wave_time(track, deck, self.received_at)
        bpm = deck.get('bpm') or track.get('bpm')
        meta = '%s / %s' % (fmt_time(pos), fmt_time(duration))
        if bpm:
            meta += '  ·  %d BPM' % int(round(float(bpm)))
        meta_w = self._text_width(meta, 'medium', 13, 0.4)
        self._text(meta, ix + iw, y + 75, 'medium', 13, MUTED, align='right', tracking=0.4)
        self._text(artist, ix, y + 73, 'regular', 15, MUTED, maxw=max(80, iw - meta_w - 14))

        self._draw_waveform(track, deck, ix, y + 99, iw, h - 99 - 14,
                            deck_id=slot.get('deck_id'))

    def _draw_last_activity(self, x, y, w, h):
        self._panel((x, y, w, h))
        self._text('LAST ACTIVITY', x + 12, y + 11, 'medium', 11, DIM, tracking=1.0)
        logs = (self.snapshot or {}).get('logs') or []
        if not logs:
            self._text('No events yet.', x + 12, y + 36, 'regular', 13, DIM)
            return
        latest = logs[-1] if isinstance(logs[-1], dict) else {}
        level = latest.get('level')
        color = AMBER if level == 'warn' else DANGER if level == 'error' else TEXT
        at = latest.get('at')
        if at:
            try:
                stamp = time.strftime('%H:%M', time.localtime(float(at) / 1000.0))
                self._text(stamp, x + w - 12, y + 12, 'medium', 10, DIM, align='right')
            except Exception:
                pass
        text = str(latest.get('text') or '')
        self._text(text, x + 12, y + 37, 'medium', 13, color, maxw=w - 24, tracking=0.2)

    def _draw_show_status_card(self, x, y, w, h):
        snap = self.snapshot or {}
        frame = snap.get('frame') or {}
        active = frame.get('active') or {}
        manual = self._manual_state()
        strobe = bool(frame.get('strobe'))
        rect = pygame.Rect(x, y, w, h)
        pygame.draw.rect(self.screen, (12, 16, 28), rect, border_radius=12)
        pygame.draw.rect(self.screen, BORDER_SOFT, rect, width=1, border_radius=12)

        if strobe:
            heading = 'L2 PERFORMANCE'
            look = 'RED / BLUE'
            base = 'FAST STROBE'
            palette = [(255, 0, 0), (0, 0, 255), (255, 0, 0), (0, 0, 255)]
            energy = 1.0
            follow = 'L2 HELD'
        elif manual:
            heading = 'MANUAL SHOW'
            look = str(manual.get('look') or '—').upper()
            base = 'LEFT STICK'
            palette = palette_rgb(manual.get('palette'))
            energy = clamp(float(manual.get('energy') or 0.0), 0.0, 1.0)
            follow = 'LEFT STICK'
        elif active:
            heading = 'CURRENT LOOK'
            look = str(active.get('look') or '—').upper()
            base = str(active.get('baseLook') or '').upper()
            palette = palette_rgb(active.get('palette'))
            energy = clamp(float(active.get('energy') or 0.0), 0.0, 1.0)
            if active.get('blended') or active.get('deckCount') == 2:
                names = []
                by_id = {d.get('id'): d for d in (snap.get('decks') or []) if isinstance(d, dict)}
                for did in active.get('deckIds') or []:
                    names.append(str(by_id.get(did, {}).get('name') or ('DECK %s' % did)))
                label = ' + '.join(names[:2]) or '2 DECKS'
                follow = 'MIXING  ' + label
            else:
                by_id = {d.get('id'): d for d in (snap.get('decks') or []) if isinstance(d, dict)}
                follow = 'FOLLOWING  ' + str(by_id.get(active.get('deckId'), {}).get('name') or 'DECK %s' % active.get('deckId'))
        else:
            heading = 'CURRENT SHOW'
            look = 'STANDBY'
            base = ''
            palette = theme_palette(self.settings.get('theme'))
            energy = 0.0
            follow = 'WAITING FOR A TRACK'

        if base == look:
            base = ''
        sw_x = x + w - 12 - len(palette) * 24 - (len(palette) - 1) * 3
        self._text(heading, x + 12, y + 12, 'medium', 11, DIM, tracking=1.0)
        if strobe:
            self._pill('STROBE', x + w - 12 - 68, y + 7, WHITE, fill=(0, 0, 255),
                       border=WHITE, size=10, weight='bold', pad=8, height=22)
        self._text(look, x + 12, y + 27, 'bold', 26, TEXT,
                   maxw=max(80, sw_x - (x + 12) - 8), tracking=0.8)
        if base:
            self._text(base, x + 12, y + 65, 'medium', 12, MUTED, tracking=0.7)
        sw_y = y + 28
        for i, col in enumerate(palette):
            pygame.draw.rect(self.screen, col, (sw_x + i * 27, sw_y, 24, 24), border_radius=5)
        self._text('ENERGY %d%%' % int(round(energy * 100)), x + w - 12, y + 64,
                   'medium', 11, DIM, align='right', tracking=0.6)
        self._text(follow, x + 12, y + h - 34, 'medium', 11, CYAN, maxw=w - 24, tracking=0.5)

    def _draw_dashboard(self):
        self._draw_lanes()
        self._draw_show_panel()
        rail_x = W - MARGIN - 304
        last_y = TOP + 376 + 12
        last_h = 80
        self._draw_last_activity(rail_x, last_y, 304, last_h)
        look_y = last_y + last_h + 12
        self._draw_show_status_card(rail_x, look_y, 304, BOTTOM - look_y)

    def _draw_decks(self):
        snap = self.snapshot or {}
        self._panel((MARGIN, TOP, 222, 238))
        self._text('DECKS', MARGIN + 14, TOP + 13, 'medium', 14, MUTED, tracking=1.4)
        self._pill('AUTO', MARGIN + 222 - 60, TOP + 10, CYAN, border=(53, 245, 208), size=11, weight='bold', tracking=0.8, pad=8, height=22)
        decks = snap.get('decks') or []
        focused = snap.get('activeDeckId')
        if not decks:
            self._text('Waiting for CDJs on the link...', MARGIN + 14, TOP + 88, 'regular', 14, DIM)
            return
        # Up to four decks; keep cards readable by shrinking the card height.
        n = min(len(decks), 4)
        top = TOP + 40
        available = 238 - 52
        gap = 8
        ch = min(88, (available - gap * (n - 1)) // max(1, n))
        for i, d in enumerate(decks[:4]):
            y = top + i * (ch + gap)
            x = MARGIN + 10
            w = 202
            is_focus = d.get('id') == focused
            card_col = (22, 29, 47) if is_focus else CARD
            border = (53, 245, 208) if is_focus else BORDER_SOFT
            pygame.draw.rect(self.screen, card_col, (x, y, w, ch), border_radius=11)
            pygame.draw.rect(self.screen, border, (x, y, w, ch), width=1, border_radius=11)
            if is_focus:
                pygame.draw.rect(self.screen, CYAN, (x, y + 12, 3, ch - 24), border_radius=2)
            name = d.get('name') or str(d.get('id'))
            if d.get('isOnAir'):
                name += '  ON AIR'
            self._text(name, x + 12, y + 8, 'bold', 15, TEXT, tracking=0.4, maxw=130)
            st = PLAY_STATE_LABEL.get(d.get('playState'), '')
            self._text(st, x + w - 10, y + 10, 'medium', 11, MUTED, align='right', tracking=0.6)
            track = d.get('track') or {}
            title = track.get('title') or 'no track'
            self._text(title, x + 12, y + 28, 'bold', 17, TEXT, maxw=w - 24)
            artist = track.get('artist') or ''
            if artist:
                self._text(artist, x + 12, y + 49, 'regular', 13, MUTED, maxw=w - 24)
            meta = []
            if d.get('isMaster'):
                meta.append('MASTER')
            if d.get('bpm'):
                meta.append('%s BPM' % (int(round(float(d['bpm'])))))
            if d.get('spin'):
                meta.append('SPIN')
            if d.get('loop'):
                meta.append('LOOP %s' % (d.get('loopValue') or ''))
            self._text('  ·  '.join(meta), x + 12, y + ch - 21, 'medium', 11, DIM, tracking=0.3, maxw=w - 24)

    def _draw_activity(self):
        snap = self.snapshot or {}
        y = TOP + 252
        h = BOTTOM - y
        self._panel((MARGIN, y, 222, h))
        logs = snap.get('logs') or []
        self._text('ACTIVITY', MARGIN + 14, y + 13, 'medium', 14, MUTED, tracking=1.4)
        self._text(str(len(logs)), MARGIN + 222 - 14, y + 15, 'medium', 12, DIM, align='right')
        if not logs:
            self._text('No events yet.', MARGIN + 14, y + 70, 'regular', 13, DIM)
            return
        rows = logs[-12:]
        row_h = 34
        start_y = y + 40
        for i, item in enumerate(rows):
            ry = start_y + i * row_h
            if ry + row_h > y + h - 8:
                break
            text = str(item.get('text') or '')
            level = item.get('level')
            col = AMBER if level == 'warn' else DANGER if level == 'error' else TEXT
            self._dot(MARGIN + 18, ry + 13, col if level in ('warn', 'error') else DIM, 3)
            self._text(text, MARGIN + 28, ry + 2, 'medium', 14, col, maxw=174)

    def _draw_now(self):
        snap = self.snapshot or {}
        active, track = self._active(snap)
        # The light preview is gone; the waveform now spans the whole upper
        # area (centre + former preview column), like a CDJ detail strip.
        x, y, w, h = 248, TOP, W - MARGIN - 248, 270
        self._panel((x, y, w, h))
        ix = x + 16
        iw = w - 32
        self._text('NOW PLAYING  ·  PRO DJ LINK', ix, y + 12, 'medium', 13, MUTED, tracking=1.2)
        look = str(active.get('look') or '—').upper()
        look_label = 'LOOK · ' + look
        look_w = self._text_width(look_label, 'medium', 10, 0.8) + 16
        self._pill(look_label, x + w - 16 - look_w, y + 7, MUTED, size=10, pad=8, height=22)
        if not active or not track:
            self._text('Waiting for a track...', ix, y + 120, 'regular', 18, DIM)
            self._text('Load a track on a CDJ to start the show.', ix, y + 152, 'regular', 13, DIM)
            return
        title = active.get('title') or track.get('title') or 'Untitled'
        artist = active.get('artist') or track.get('artist') or ''
        self._text(title, ix, y + 30, 'bold', 30, TEXT, maxw=iw, tracking=0.2)

        # State pills sit on the artist line, right-aligned, so the waveform
        # can use the full height beneath them.
        state = PLAY_STATE_LABEL.get(active.get('playState'), '')
        chip_specs = []
        if state:
            chip_specs.append((state, CYAN if active.get('isPlaying') else MUTED, BORDER_SOFT))
        if active.get('isOnAir'):
            chip_specs.append(('ON AIR', GREEN, GREEN))
        phrase = active.get('phrase')
        if phrase:
            chip_specs.append((str(phrase).upper(), PINK, (120, 45, 76)))
        chip_widths = [self._text_width(label, 'bold', 12, 0.8) + 18 for label, _, _ in chip_specs]
        chips_total = sum(chip_widths) + 6 * max(0, len(chip_widths) - 1)
        artist_max = max(80, iw - chips_total - (14 if chip_specs else 0))
        self._text(artist, ix, y + 76, 'regular', 16, MUTED, maxw=artist_max)
        px = ix + iw - chips_total
        for (label, fg, border), cw in zip(chip_specs, chip_widths):
            self._pill(label, px, y + 73, fg, border=border, size=12, weight='bold', tracking=0.8, pad=9, height=24)
            px += cw + 6

        self._draw_waveform(track, active, ix, y + 104, iw, 152)

    def _draw_track_panel(self):
        snap = self.snapshot or {}
        active, track = self._active(snap)
        x, y, w, h = 248, 358, 446, 376
        self._panel((x, y, w, h))
        if not active or not track:
            return
        ix = x + 16
        iw = w - 32
        self._draw_stats(active, ix, y + 12, iw)
        self._draw_cues(track, ix, y + 80, iw, cell_h=48)
        self._draw_look_strip(active, ix, y + 228, iw, 134)

    def _draw_stats(self, active, x, y, w):
        cols = [
            ('BPM', ('%d' % int(round(float(active.get('bpm') or 0)))) if active.get('bpm') else '—', TEXT),
            ('TIME', '%s / %s' % (fmt_time(active.get('positionMs') or 0), fmt_time(active.get('durationMs') or 0)), TEXT),
            ('BEAT / BAR', '%s/%s  ·  %s' % (active.get('beatInBar') or '—', 4, active.get('beat') or '—'), TEXT),
            ('PHRASE', active.get('phrase') or '—', TEXT),
        ]
        widths = [62, 132, 124, 96]
        cx = x
        for (label, value, col), width in zip(cols, widths):
            self._text(label, cx, y, 'medium', 12, DIM, tracking=0.9)
            self._text(str(value), cx, y + 18, 'bold', 22 if label != 'TIME' else 19, col, maxw=width - 4, tracking=0.3)
            cx += width

    def _draw_cues(self, track, x, y, w, cell_h=42):
        self._text('HOT CUES', x, y, 'medium', 12, MUTED, tracking=1.0)
        self._text('Pads light when your CDJ jumps the playhead', x + w, y, 'regular', 10, DIM, align='right')
        cues = {}
        for c in (track.get('cues') or []):
            if isinstance(c, dict) and c.get('pad') is not None:
                cues[int(c['pad'])] = c
        cell_w = int((w - 3 * 7) / 4)
        for i in range(8):
            row, col = divmod(i, 4)
            px = x + col * (cell_w + 7)
            py = y + 20 + row * (cell_h + 7)
            cue = cues.get(i)
            pygame.draw.rect(self.screen, (13, 18, 31), (px, py, cell_w, cell_h), border_radius=9)
            border = BORDER_SOFT
            colour = DIM
            if cue:
                colour = hex_rgb(cue.get('color') or '#888888')
                border = (66, 76, 98)
            pygame.draw.rect(self.screen, border, (px, py, cell_w, cell_h), width=1, border_radius=9)
            letter = chr(65 + i)
            self._text(letter, px + 10, py + 6, 'bold', 18, colour)
            if cue:
                label = cue.get('name') or ''
                self._text(fmt_time(cue.get('time') or 0), px + cell_w - 8, py + 9, 'medium', 11, MUTED, align='right')
                if label:
                    self._text(label, px + 10, py + 25, 'regular', 10, DIM, maxw=cell_w - 20)
            else:
                self._text('no cue', px + 32, py + 13, 'regular', 11, DIM)

    def _draw_look_strip(self, active, x, y, w, h):
        rect = pygame.Rect(x, y, w, h)
        pygame.draw.rect(self.screen, (12, 16, 28), rect, border_radius=12)
        pygame.draw.rect(self.screen, BORDER_SOFT, rect, width=1, border_radius=12)
        manual = self._manual_state()
        self._text('MANUAL SHOW' if manual else 'CURRENT LOOK', x + 12, y + 10, 'medium', 11, DIM, tracking=1)
        if manual:
            look = str(manual.get('look') or '—').upper()
            base = 'LEFT STICK'
            palette = palette_rgb(manual.get('palette'))
            energy = clamp(float(manual.get('energy') or 0.0), 0.0, 1.0)
        else:
            look = str(active.get('look') or '—').upper()
            base = str(active.get('baseLook') or '').upper()
            palette = palette_rgb(active.get('palette'))
            energy = clamp(float(active.get('energy') or 0.0), 0.0, 1.0)
        self._text(look, x + 12, y + 25, 'bold', 28, TEXT, tracking=1)
        if base:
            self._text(base, x + 12, y + 61, 'medium', 12, MUTED, tracking=0.7)
        sw_x = x + w - 12 - len(palette) * 24 - (len(palette) - 1) * 3
        sw_y = y + 24
        for i, col in enumerate(palette):
            pygame.draw.rect(self.screen, col, (sw_x + i * 27, sw_y, 24, 24), border_radius=5)
        self._text('ENERGY %d%%' % int(round(energy * 100)), x + w - 12, y + 55, 'medium', 11, DIM, align='right', tracking=0.6)
        latest = ''
        logs = (self.snapshot or {}).get('logs') or []
        if logs:
            latest = logs[-1].get('text') or ''
        if latest:
            self._text('EVENT  ' + latest, x + 12, y + max(80, h - 32), 'medium', 11, CYAN, maxw=w - 24, tracking=0.5)

    def _current_wave_detail(self, track, deck_id):
        if deck_id is None or track.get('id') is None:
            return None
        key = '%s:%s' % (deck_id, track.get('id'))
        details = self.waveform_details if isinstance(self.waveform_details, dict) else {}
        detail = details.get(key)
        if not isinstance(detail, dict) or not detail.get('available'):
            return None
        if detail.get('trackId') is None:
            return None
        if str(detail.get('trackId')) != str(track.get('id')):
            return None
        data = detail.get('data')
        try:
            count = int(detail.get('count') or 0)
        except Exception:
            return None
        # The 900-point spectrum fallback is not enough for a zoomed view.
        if count < 2400 or not isinstance(data, str) or not data:
            return None
        return detail

    @staticmethod
    def _wave_time(track, active, received_at):
        duration = float(active.get('durationMs') or track.get('durationMs') or 0)
        pos = float(active.get('positionMs') or 0)
        if active.get('isPlaying'):
            pos += max(0.0, time.monotonic() - received_at) * 1000.0
        if duration <= 0:
            return 0.0, 0.0
        return clamp(pos, 0.0, duration), duration

    @staticmethod
    def _wave_cues(track):
        cues = []
        for cue in (track.get('cues') or []):
            if not isinstance(cue, dict):
                continue
            try:
                tm = max(0.0, float(cue.get('time') or 0))
            except Exception:
                continue
            pad = cue.get('pad')
            letter = cue.get('letter')
            if not letter and pad is not None:
                try:
                    letter = chr(65 + int(pad))
                except Exception:
                    letter = None
            cues.append((tm, hex_rgb(cue.get('color') or '#ffffff'), letter))
        cues.sort(key=lambda item: item[0])
        return cues

    def _wave_band_strip(self, track, detail, height):
        height = max(20, int(height) - (int(height) % 2))
        half = height // 2
        data = str(detail.get('data') or '')
        key = (
            str(track.get('id')), int(detail.get('count') or 0), detail.get('source'),
            data[:24], data[-24:], height, len(track.get('beatGrid') or []),
        )
        cached = self.wave_detail_cache.get(key)
        if cached is not None:
            return cached
        try:
            raw = base64.b64decode(data)
        except Exception:
            return None
        count = min(int(detail.get('count') or 0), len(raw) // 3)
        if count < 1:
            return None
        low = raw[0:count * 3:3]
        mid = raw[1:count * 3:3]
        high = raw[2:count * 3:3]
        totals = [low[i] + mid[i] + high[i] for i in range(count)]
        ordered = sorted(totals)
        ref = ordered[max(0, min(count - 1, int(count * 0.99)))] or 1
        scale = (half * 0.94) / max(1, ref)
        half_surf = pygame.Surface((count, half), pygame.SRCALPHA)
        draw_rect = pygame.draw.rect
        # Draw one half, then mirror it about the centre so the detail reads
        # like the symmetrical CDJ waveform instead of a bottom-aligned bar
        # chart.
        for i in range(count):
            remaining = half
            lh = min(remaining, int(low[i] * scale))
            remaining -= lh
            mh = min(remaining, int(mid[i] * scale))
            remaining -= mh
            hh = min(remaining, int(high[i] * scale))
            y = half
            if lh:
                y -= lh
                draw_rect(half_surf, WAVE_LOW, (i, y, 1, lh))
            if mh:
                y -= mh
                draw_rect(half_surf, WAVE_MID, (i, y, 1, mh))
            if hh:
                y -= hh
                draw_rect(half_surf, WAVE_HIGH, (i, y, 1, hh))
        strip = pygame.Surface((count, height), pygame.SRCALPHA)
        strip.blit(half_surf, (0, 0))
        strip.blit(pygame.transform.flip(half_surf, False, True), (0, half))

        # Beat grid lines are baked into the strip so they scroll with the
        # waveform at no per-frame cost.
        grid = track.get('beatGrid') or []
        duration = float(track.get('durationMs') or 0)
        if grid and duration > 0:
            overlay = pygame.Surface((count, height), pygame.SRCALPHA)
            for beat in grid:
                try:
                    offset = float(beat.get('offset') or 0)
                    is_bar = int(beat.get('count') or 0) == 1
                except Exception:
                    continue
                bx = int(offset / duration * count)
                if bx < 0 or bx >= count:
                    continue
                color = (247, 248, 255, 62) if is_bar else (180, 198, 230, 24)
                pygame.draw.line(overlay, color, (bx, 0), (bx, height - 1), 1)
            strip.blit(overlay, (0, 0))
        self.wave_detail_cache[key] = strip
        if len(self.wave_detail_cache) > 2:
            self.wave_detail_cache = dict(list(self.wave_detail_cache.items())[-2:])
        return strip

    def _wave_phrase_segments(self, track):
        duration = float(track.get('durationMs') or 0)
        if duration <= 0:
            return []
        phrases = (track.get('structure') or {}).get('phrases') or []
        if not phrases:
            return []
        grid = track.get('beatGrid') or []
        bpm = float(track.get('bpm') or 120)
        beat_ms = 60000.0 / max(1.0, bpm)

        def beat_to_ms(beat):
            try:
                beat = float(beat)
            except Exception:
                return 0.0
            if grid and 1 <= int(beat) <= len(grid):
                return float(grid[int(beat) - 1].get('offset') or 0.0)
            return max(0.0, (beat - 1.0) * beat_ms)

        out = []
        for idx, phrase in enumerate(phrases):
            start = beat_to_ms(phrase.get('beat') or 1)
            if idx + 1 < len(phrases):
                end = beat_to_ms(phrases[idx + 1].get('beat') or 1)
            else:
                end = duration
            end = min(max(end, start), duration)
            if end <= start:
                continue
            ptype = str(phrase.get('type') or 'Unknown')
            col = PHRASE_COLORS.get(ptype.split()[0], PHRASE_COLORS['Unknown'])
            out.append((start, end, col))
        return out

    def _wave_overview_surface(self, track, detail, strip, width, height):
        data = str(detail.get('data') or '')
        key = (
            str(track.get('id')), int(detail.get('count') or 0), detail.get('source'),
            data[:24], data[-24:], width, height, len(track.get('beatGrid') or []),
        )
        cached = self.wave_overview_cache.get(key)
        if cached is not None:
            return cached
        duration = float(track.get('durationMs') or 0)
        surf = pygame.Surface((width, height), pygame.SRCALPHA)
        if duration > 0:
            for start, end, col in self._wave_phrase_segments(track):
                x0 = int(start / duration * width)
                x1 = max(x0 + 1, int(end / duration * width))
                pygame.draw.rect(surf, col, (x0, 0, max(1, x1 - x0), height))
        if strip is not None and strip.get_width() > 0:
            scaled = pygame.transform.smoothscale(strip, (width, height))
            surf.blit(scaled, (0, 0))
        self.wave_overview_cache[key] = surf
        if len(self.wave_overview_cache) > 4:
            self.wave_overview_cache = dict(list(self.wave_overview_cache.items())[-4:])
        return surf

    def _draw_wave_cues(self, track, x, y, w, h, start_ms, window_ms, label_height=17):
        cues = self._wave_cues(track)
        collision = []
        labels = []
        # Draw the vertical markers first so cue flags can sit on top.
        for tm, color, letter in cues:
            cx = x + (tm - start_ms) / max(1.0, window_ms) * w
            if cx < x or cx > x + w:
                continue
            pygame.draw.line(self.screen, color, (int(cx), y + 1), (int(cx), y + h - 2), 1)
            if letter:
                box_lx = int(clamp(cx - 7, x + 2, x + w - 17))
                overlap = False
                for left, right in collision:
                    if box_lx <= right and box_lx + 15 >= left:
                        overlap = True
                        break
                if not overlap:
                    collision.append((box_lx, box_lx + 15))
                    labels.append((box_lx, y + 2, color, letter))
        for box_lx, box_y, color, letter in labels:
            rect = pygame.Rect(box_lx, box_y, 15, label_height)
            pygame.draw.rect(self.screen, (8, 11, 20), rect, border_radius=4)
            pygame.draw.rect(self.screen, color, rect, width=1, border_radius=4)
            self._text(letter, box_lx + 7, box_y - 1, 'bold', 10, color, align='center')

    def _draw_waveform(self, track, active, x, y, w, h, deck_id=None):
        detail = self._current_wave_detail(track, deck_id)
        pos, duration = self._wave_time(track, active, self.received_at)
        if detail:
            detail_h = h - WAVE_OVERVIEW_H - WAVE_SPLIT_GAP
            detail_h -= detail_h % 2
            detail_h = max(20, detail_h)
            strip = self._wave_band_strip(track, detail, detail_h)
            if strip is not None:
                count = strip.get_width()
                pygame.draw.rect(self.screen, (8, 11, 20), (x, y, w, detail_h), border_radius=10)
                window_ms = min(WAVE_WINDOW_MS, duration) if duration > 0 else WAVE_WINDOW_MS
                if duration > window_ms:
                    start_ms = clamp(pos - window_ms / 2, 0.0, duration - window_ms)
                else:
                    start_ms = 0.0
                if duration > 0:
                    sx0 = int(start_ms / duration * count)
                    sx1 = int((start_ms + window_ms) / duration * count)
                    sx0 = max(0, min(count - 1, sx0))
                    sx1 = max(sx0 + 1, min(count, sx1))
                    crop = strip.subsurface(pygame.Rect(sx0, 0, sx1 - sx0, detail_h))
                    self.screen.blit(pygame.transform.scale(crop, (w, detail_h)), (x, y))
                # Cue pins scroll with the detail window.
                self._draw_wave_cues(track, x, y, w, detail_h, start_ms, window_ms)
                if duration > 0:
                    px = x + clamp((pos - start_ms) / max(1.0, window_ms), 0.0, 1.0) * w
                    px = int(px)
                    pygame.draw.line(self.screen, (7, 10, 18), (px, y + 1), (px, y + detail_h - 2), 4)
                    pygame.draw.line(self.screen, (255, 255, 255), (px, y + 1), (px, y + detail_h - 2), 2)
                    pygame.draw.polygon(self.screen, WHITE, [(px - 4, y), (px + 4, y), (px, y + 6)])
                pygame.draw.rect(self.screen, BORDER_SOFT, (x, y, w, detail_h), width=1, border_radius=10)

                oy = y + detail_h + WAVE_SPLIT_GAP
                pygame.draw.rect(self.screen, (8, 11, 20), (x, oy, w, WAVE_OVERVIEW_H), border_radius=8)
                overview = self._wave_overview_surface(track, detail, strip, w, WAVE_OVERVIEW_H)
                self.screen.blit(overview, (x, oy))
                if duration > 0:
                    self._draw_wave_cues(track, x, oy, w, WAVE_OVERVIEW_H, 0.0, duration, label_height=13)
                    px = int(x + clamp(pos / duration, 0.0, 1.0) * w)
                    pygame.draw.line(self.screen, (7, 10, 18), (px, oy + 1), (px, oy + WAVE_OVERVIEW_H - 2), 3)
                    pygame.draw.line(self.screen, CYAN, (px, oy + 1), (px, oy + WAVE_OVERVIEW_H - 2), 1)
                pygame.draw.rect(self.screen, BORDER_SOFT, (x, oy, w, WAVE_OVERVIEW_H), width=1, border_radius=8)
                return
        # Fallback: old full-track cached waveform while the detail fetch is
        # still in flight or for tracks without 3-band analysis.
        surf = self._wave_surface(track, active, w, h)
        self.screen.blit(surf, (x, y))
        if duration > 0:
            px = int(x + clamp(pos / duration, 0.0, 1.0) * (w - 1))
            pygame.draw.line(self.screen, (255, 255, 255), (px, y + 2), (px, y + h - 2), 2)
            pygame.draw.circle(self.screen, WHITE, (px, y + 2), 3)

    def _wave_surface(self, track, active, w, h):
        theme = str(self.settings.get('theme', 'auto'))
        if theme == 'auto':
            palette = active.get('palette') or [c for _, c in [(0, '#35f5d0'), (0, '#9b5de5'), (0, '#ff4d8d'), (0, '#ffb703')]]
            colours = palette_rgb(palette)
        else:
            colours = [hex_rgb(c) for _, _, cs in [t for t in THEMES if t[0] == theme] for c in cs]
            if not colours:
                colours = [CYAN, VIOLET, PINK, AMBER]
        key = (track.get('id'), w, h, tuple(colours), len(track.get('waveform') or []), str(track.get('cues') or '')[:80])
        cached = self.wave_cache.get(key)
        if cached is not None:
            return cached
        surf = pygame.Surface((w, h), pygame.SRCALPHA)
        pygame.draw.rect(surf, (10, 14, 25, 255), (0, 0, w, h), border_radius=11)
        phrases = (track.get('structure') or {}).get('phrases') or []
        grid = track.get('beatGrid') or []
        bpm = float(active.get('bpm') or track.get('bpm') or 120)
        beat_ms = 60000.0 / max(1.0, bpm)
        duration = float(track.get('durationMs') or active.get('durationMs') or 1)

        def beat_to_ms(beat):
            try:
                beat = float(beat)
            except Exception:
                return 0.0
            if grid and 1 <= int(beat) <= len(grid):
                return float(grid[int(beat) - 1].get('offset') or 0.0)
            return max(0.0, (beat - 1.0) * beat_ms)

        overlay = pygame.Surface((w, h), pygame.SRCALPHA)
        for idx, p in enumerate(phrases):
            start = beat_to_ms(p.get('beat') or 1)
            if idx + 1 < len(phrases):
                end = beat_to_ms(phrases[idx + 1].get('beat') or 1)
            else:
                end = duration
            end = min(max(end, start), duration)
            x0 = int(start / duration * w)
            x1 = max(x0 + 1, int(end / duration * w))
            ptype = str(p.get('type') or 'Unknown')
            col = PHRASE_COLORS.get(ptype.split()[0], PHRASE_COLORS['Unknown'])
            pygame.draw.rect(overlay, col, (x0, 0, max(1, x1 - x0), h))
            if x1 - x0 > 42:
                self._draw_small_text(overlay, ptype.upper(), (x0 + 6, 4), 10, (185, 194, 222))
        surf.blit(overlay, (0, 0))

        wave = track.get('waveform') or []
        if wave:
            # resample to the available width
            for px in range(w):
                a = int(px * len(wave) / w)
                b = max(a + 1, int((px + 1) * len(wave) / w))
                val = max(float(v) for v in wave[a:b]) if b > a else 0.0
                val = clamp(val, 0.0, 1.0)
                bar_h = max(2, int(val * (h - 24)))
                col = gradient_at(colours, px / max(1, w - 1))
                pygame.draw.line(surf, col, (px, h - 4), (px, h - 4 - bar_h))
        else:
            self._draw_small_text(surf, 'ANALYSIS LOADING', (12, h // 2 - 8), 11, DIM)

        for cue in (track.get('cues') or []):
            try:
                tm = float(cue.get('time') or 0)
            except Exception:
                continue
            cx = int(tm / duration * w)
            if 0 <= cx < w:
                col = hex_rgb(cue.get('color') or '#ffffff')
                pygame.draw.line(surf, col, (cx, 0), (cx, h), 1)
                letter = cue.get('letter') or chr(65 + int(cue.get('pad') or 0))
                self._draw_small_text(surf, letter, (min(cx + 3, w - 12), 5), 10, WHITE)
        self.wave_cache[key] = surf
        if len(self.wave_cache) > 8:
            # Keep only the latest few tracks.
            self.wave_cache = {k: v for k, v in list(self.wave_cache.items())[-8:]}
        return surf

    def _draw_small_text(self, surf, text, pos, size, colour):
        font = self._font('medium', size)
        img = font.render(str(text), True, colour)
        surf.blit(img, (int(pos[0]), int(pos[1])))

    # ---------------------------------------------------------------- preview
    def _preview_panel(self):
        pass

    def _draw_preview_panel(self):
        snap = self.snapshot or {}
        x, y, w, h = W - MARGIN - 304, TOP, 304, 270
        self._panel((x, y, w, h))
        self._text('LIGHT PREVIEW', x + 14, y + 13, 'medium', 14, MUTED, tracking=1.4)
        self._pill('ACTUAL LAYOUT', x + w - 14 - 116, y + 10, DIM, size=11, weight='medium', tracking=0.4, pad=8, height=22)
        self._draw_preview_geometry((x + 14, y + 40, w - 28, h - 74))
        nl = snap.get('nanoleaf') or {}
        controllers = nl.get('controllers') or []
        streaming = sum(1 for c in controllers if c.get('streaming'))
        dot = GREEN if nl.get('streaming') else AMBER if nl.get('connected') else DANGER if controllers else DIM
        self._dot(x + 20, y + h - 21, dot, 4)
        self._text('%d controllers  ·  %d light panels  ·  %d streaming' % (
            len(controllers), int(nl.get('panelCount') or 0), streaming),
            x + 31, y + h - 30, 'medium', 12, MUTED, tracking=0.2)

    def _draw_preview_geometry(self, rect):
        snap = self.snapshot or {}
        layout = snap.get('layout') or {}
        panels = layout.get('panels') or []
        rx, ry, rw, rh = rect
        frame = snap.get('frame') or {}
        frame_panels = frame.get('panels') or []
        colours = [None] * len(panels)
        if len(frame_panels) == len(panels):
            for i, fp in enumerate(frame_panels):
                colours[i] = fp.get('color')
        else:
            by_id = {str(fp.get('id')): fp.get('color') for fp in frame_panels}
            for i, p in enumerate(panels):
                colours[i] = by_id.get(str(p.get('id')))
        if not panels:
            self._text('No Nanoleaf layout', rx + rw // 2, ry + rh // 2, 'regular', 12, DIM, align='center')
            return
        # Cache geometry transform for this layout rectangle.
        key = (layout.get('name'), layout.get('source'), len(panels), str(panels[0].get('id')) if panels else '', rw, rh)
        if not self.preview_cache or self.preview_cache.get('key') != key:
            xs = [float(p.get('x') or 0.0) for p in panels]
            ys = [float(p.get('y') or 0.0) for p in panels]
            minx, maxx, miny, maxy = min(xs), max(xs), min(ys), max(ys)
            spanx = max(0.6, maxx - minx + 0.55)
            spany = max(0.6, maxy - miny + 0.55)
            scale = min((rw - 12) / spanx, (rh - 14) / spany)
            cx = (minx + maxx) / 2.0
            cy = (miny + maxy) / 2.0
            geo = []
            for p in panels:
                px = rx + rw / 2.0 + (float(p.get('x') or 0.0) - cx) * scale
                py = ry + rh / 2.0 - (float(p.get('y') or 0.0) - cy) * scale
                radius = max(2.2, min(6.5, float(p.get('radius') or 0.7) * scale * 0.46))
                geo.append((px, py, radius, str(p.get('shapeType')), float(p.get('orientation') or 0)))
            self.preview_cache = {'key': key, 'geo': geo}
        geo = self.preview_cache['geo']
        for (px, py, radius, shape, orientation), col in zip(geo, colours):
            if not col:
                col = (20, 25, 38)
            col = (int(col[0]), int(col[1]), int(col[2]))
            if shape in ('0', '7'):
                # triangle panels (NL22 and Shapes triangles)
                pts = []
                for k in range(3):
                    a = math.radians(orientation + 90 + k * 120)
                    pts.append((int(px + math.cos(a) * radius), int(py + math.sin(a) * radius)))
                pygame.draw.polygon(self.screen, col, pts)
            elif shape == '8':
                pts = []
                for k in range(4):
                    a = math.radians(orientation + 45 + k * 90)
                    pts.append((int(px + math.cos(a) * radius), int(py + math.sin(a) * radius)))
                pygame.draw.polygon(self.screen, col, pts)
            else:
                pts = []
                for k in range(6):
                    a = math.radians(orientation + k * 60)
                    pts.append((int(px + math.cos(a) * radius), int(py + math.sin(a) * radius)))
                pygame.draw.polygon(self.screen, col, pts)

    # ---------------------------------------------------------------- show panel
    def _draw_show_panel(self):
        x, y, w, h = W - MARGIN - 304, TOP, 304, 376
        self._panel((x, y, w, h))
        self._text('SHOW', x + 14, y + 13, 'medium', 14, MUTED, tracking=1.4)
        frame = (self.snapshot or {}).get('frame') or {}
        if self.settings.get('blackout'):
            self._pill('BLACKOUT', x + w - 14 - 96, y + 9, DANGER, border=DANGER, size=11, pad=8, height=22)
        elif frame.get('strobe'):
            self._pill('STROBE', x + w - 14 - 78, y + 9, WHITE, fill=(0, 0, 255),
                       border=WHITE, size=11, weight='bold', pad=8, height=22)
        elif self.whiteout:
            self._pill('WHITE', x + w - 14 - 76, y + 9, (20, 20, 24), fill=(255, 255, 255),
                       border=(255, 255, 255), size=11, weight='bold', pad=8, height=22)
        theme = str(self.settings.get('theme', 'auto'))
        cell_w = (w - 28 - 12) // 3
        cell_h = 40
        grid_y = y + 38
        for idx, (key, label, swatch) in enumerate(THEMES):
            row, col = divmod(idx, 3)
            tx = x + 14 + col * (cell_w + 6)
            ty = grid_y + row * (cell_h + 5)
            active = (theme == key)
            pygame.draw.rect(self.screen, (18, 23, 38) if not active else (24, 37, 49),
                             (tx, ty, cell_w, cell_h), border_radius=8)
            pygame.draw.rect(self.screen, CYAN if active else BORDER_SOFT,
                             (tx, ty, cell_w, cell_h), width=1, border_radius=8)
            # swatch strip
            n = len(swatch)
            for si, cs in enumerate(swatch):
                bar = (cell_w - 14) / n
                pygame.draw.rect(self.screen, hex_rgb(cs),
                                 (tx + 7 + int(si * bar), ty + 6, max(2, int(bar) - 1), 10))
            self._text(label.upper(), tx + cell_w // 2, ty + 21, 'medium', 11,
                       WHITE if active else MUTED, align='center', tracking=0.3)

        slider_y = grid_y + 3 * cell_h + 2 * 5 + 12
        self._slider(slider_y, 'BRIGHTNESS', self._settings_get(self.settings, 'brightness', 0.82),
                     '%d%%' % int(round(self._settings_get(self.settings, 'brightness', 0.82) * 100)), x + 14, w - 28, 0.0, 1.0)
        self._slider(slider_y + 39, 'ENERGY / CONTRAST', self._settings_get(self.settings, 'intensity', 0.69),
                     '%d%%' % int(round(self._settings_get(self.settings, 'intensity', 0.69) * 100)), x + 14, w - 28, 0.0, 1.0)
        motion = self._settings_get(self.settings, 'motion', 1.0)
        self._slider(slider_y + 78, 'MOTION SPEED', motion, '%.2fx' % motion, x + 14, w - 28, 0.2, 2.0)
        button_y = slider_y + 119
        bw = (w - 28 - 8) // 2
        self._toggle(x + 14, button_y, bw, 'PUNCH', bool(self.settings.get('punch', True)), CYAN)
        self._toggle(x + 14 + bw + 8, button_y, bw, 'BLACKOUT', bool(self.settings.get('blackout', False)), DANGER)

    def _slider(self, y, label, value, value_text, x, w, lo, hi):
        self._text(label, x, y, 'medium', 12, MUTED, tracking=0.9)
        self._text(value_text, x + w, y, 'medium', 12, TEXT, align='right')
        ratio = clamp((float(value) - lo) / (hi - lo), 0.0, 1.0)
        by = y + 22
        pygame.draw.rect(self.screen, (36, 44, 62), (x, by, w, 6), border_radius=3)
        if ratio > 0:
            for px in range(x, x + int(w * ratio)):
                t = (px - x) / max(1, w)
                pygame.draw.line(self.screen, lerp_color(CYAN, VIOLET, t), (px, by), (px, by + 5))
        kx = x + int(w * ratio)
        pygame.draw.circle(self.screen, (10, 14, 24), (kx, by + 3), 8)
        pygame.draw.circle(self.screen, CYAN, (kx, by + 3), 6)
        pygame.draw.circle(self.screen, (10, 14, 24), (kx, by + 3), 2)

    def _toggle(self, x, y, w, label, on, accent):
        fill = (20, 39, 44) if on else (18, 23, 36)
        border = accent if on else BORDER_SOFT
        pygame.draw.rect(self.screen, fill, (x, y, w, 32), border_radius=8)
        pygame.draw.rect(self.screen, border, (x, y, w, 32), width=1, border_radius=8)
        self._text(label, x + w // 2, y + 8, 'bold', 12, accent if on else MUTED, align='center', tracking=0.8)

    # ---------------------------------------------------------------- system page
    def _draw_system(self):
        snap = self.snapshot or {}
        y = TOP
        h = 300
        # prolink
        x = MARGIN
        w = 300
        self._panel((x, y, w, h))
        self._text('PRO DJ LINK', x + 14, y + 13, 'medium', 14, MUTED, tracking=1.4)
        p = snap.get('prolink') or {}
        status = 'ONLINE' if p.get('connected') else 'OFFLINE'
        col = GREEN if p.get('connected') else DANGER
        self._pill(status, x + w - 14 - 78, y + 10, col, border=col, size=10, weight='bold', height=22, pad=8)
        rows = [
            ('INTERFACE', str(p.get('interface') or '—')),
            ('ADDRESS', str(p.get('address') or '—')),
            ('VIRTUAL CDJ', str(p.get('vcdjId') or '—')),
        ]
        ry = y + 46
        for label, value in rows:
            self._text(label, x + 14, ry, 'medium', 10, DIM, tracking=0.8)
            self._text(value, x + w - 14, ry, 'medium', 12, TEXT, align='right')
            ry += 26
        self._text('DEVICES', x + 14, ry + 4, 'medium', 10, DIM, tracking=0.8)
        ry += 26
        devices = p.get('devices') or []
        if not devices:
            self._text('none', x + 14, ry, 'regular', 12, DIM)
        for dev in devices[:5]:
            self._dot(x + 18, ry + 10, CYAN, 3)
            self._text(str(dev.get('name') or dev.get('id') or ''), x + 28, ry, 'medium', 13, TEXT, maxw=160)
            self._text(str(dev.get('ip') or ''), x + w - 14, ry, 'regular', 11, MUTED, align='right')
            ry += 25
        if p.get('error'):
            self._text(str(p['error'])[:44], x + 14, y + h - 24, 'regular', 10, DANGER, maxw=w - 28)

        # nanoleaf
        x = MARGIN + 300 + 12
        w = 382
        self._panel((x, y, w, h))
        self._text('NANOLEAF', x + 14, y + 13, 'medium', 14, MUTED, tracking=1.4)
        nl = snap.get('nanoleaf') or {}
        controllers = nl.get('controllers') or []
        streaming = sum(1 for c in controllers if c.get('streaming'))
        self._text('%d/%d controllers  ·  %d light panels  ·  %d streaming' % (
            sum(1 for c in controllers if c.get('connected')), len(controllers),
            int(nl.get('panelCount') or 0), streaming), x + 14, y + 40, 'medium', 12, MUTED)
        ry = y + 78
        for c in controllers[:5]:
            self._dot(x + 18, ry + 10, GREEN if c.get('streaming') else AMBER if c.get('connected') else DANGER, 4)
            self._text(str(c.get('name') or c.get('ip') or ''), x + 30, ry, 'medium', 13, TEXT, maxw=200)
            self._text(str(c.get('ip') or ''), x + w - 14, ry, 'regular', 11, MUTED, align='right')
            self._text('%s  ·  %s panels  ·  %s' % (
                c.get('model') or '?', c.get('panelCount') or 0,
                'STREAMING' if c.get('streaming') else 'READY' if c.get('connected') else (c.get('error') or 'OFFLINE')[:24]),
                x + 30, ry + 20, 'regular', 10, DIM, maxw=w - 44)
            ry += 51
        if nl.get('error'):
            self._text(str(nl['error'])[:60], x + 14, y + h - 24, 'regular', 10, DANGER, maxw=w - 28)

        # govee
        x = MARGIN + 300 + 12 + 382 + 12
        w = 290
        self._panel((x, y, w, h))
        self._text('GOVEE', x + 14, y + 13, 'medium', 14, MUTED, tracking=1.4)
        gv = snap.get('govee') or {}
        devices = gv.get('devices') or []
        self._text('%d device%s  ·  %s' % (len(devices), '' if len(devices) == 1 else 's',
                                             'LAN OUTPUT ON' if gv.get('enabled', True) else 'OUTPUT OFF'),
                   x + 14, y + 42, 'medium', 12, MUTED)
        ry = y + 78
        for d in devices[:5]:
            zones = int(d.get('segments') or 0)
            zone_mode = str(d.get('zoneMode') or 'off')
            fx = str(d.get('zonePattern') or '')
            label = str(d.get('effect') or '').upper()
            if zones and zone_mode != 'off':
                label = GOVEE_FX_LABELS.get(fx, fx.replace('-', ' ').upper()[:10] if fx else 'AUTO')
            self._dot(x + 18, ry + 10, GREEN if d.get('on') else AMBER, 4)
            self._text(str(d.get('name') or d.get('ip') or ''), x + 30, ry, 'medium', 13, TEXT, maxw=160)
            self._text(label, x + w - 14, ry, 'medium', 10, CYAN, align='right')
            meta = str(d.get('ip') or '')
            if zones:
                meta += '  ·  %d zones' % zones
                if zone_mode != 'off':
                    meta += '  ·  ' + ('AUTO' if zone_mode == 'auto' else 'FIXED')
            self._text(meta, x + 30, ry + 20, 'regular', 11, DIM, maxw=w - 44)
            if d.get('lastError'):
                self._text(str(d['lastError'])[:36], x + 30, ry + 36, 'regular', 10, DANGER, maxw=w - 44)
            ry += 51
        if not devices:
            self._text('No Govee lights configured', x + 14, ry, 'regular', 12, DIM)
        self._text('API KEY', x + 14, y + h - 48, 'medium', 10, DIM, tracking=0.8)
        self._text('CONFIGURED' if (gv.get('cloud') or {}).get('configured') else 'NOT SET', x + 14, y + h - 32, 'medium', 11, MUTED)

        # controls reference
        cy = y + h + 12
        ch = BOTTOM - cy
        self._panel((MARGIN, cy, W - MARGIN * 2, ch))
        self._text('CONTROLS', MARGIN + 16, cy + 13, 'medium', 14, MUTED, tracking=1.4)
        self._text('THE LIGHTS FOLLOW BOTH PLAYING DECKS AUTOMATICALLY', MARGIN + 16, cy + 38,
                   'medium', 11, DIM, tracking=0.5)
        rows = [
            ('D-PAD  L/R', 'THEME'),
            ('D-PAD  U/D', 'BRIGHTNESS'),
            ('L STICK', 'MANUAL SHOW (IDLE / NO LINK)'),
            ('R STICK  X', 'MOTION SPEED'),
            ('R STICK  Y', 'ENERGY / CONTRAST'),
            ('L2', 'RED / BLUE STROBE (HOLD)'),
            ('R2', 'WHITE ON / OFF'),
            ('A', 'PUNCH ON / OFF'),
            ('B', 'BLACKOUT ON / OFF'),
            ('X', 'RESTREAM NANOLEAF'),
            ('HOLD Y', 'RECONNECT PRO DJ LINK'),
            ('L1 / R1', 'SWITCH PAGE'),
            ('SELECT', 'HELP / CLOSE HELP'),
            ('HOLD START', 'EXIT TO SPRUCE'),
        ]
        col_w = (W - MARGIN * 2 - 32) // 2
        for i, (key, label) in enumerate(rows):
            col = i % 2
            row = i // 2
            rx = MARGIN + 16 + col * col_w
            ry = cy + 66 + row * 40
            self._pill(key, rx, ry, CYAN, border=(36, 74, 79), size=11, weight='bold', tracking=0.5, pad=9, height=24)
            self._text(label, rx + 120, ry + 3, 'regular', 13, TEXT, tracking=0.3)
            if col == 0:
                pygame.draw.line(self.screen, BORDER_SOFT, (rx, ry + 30), (rx + col_w - 32, ry + 30), 1)

    # ---------------------------------------------------------------- help overlay
    def _draw_help(self):
        overlay = pygame.Surface((W, H), pygame.SRCALPHA)
        overlay.fill((3, 5, 10, 205))
        self.screen.blit(overlay, (0, 0))
        x, y, w, h = 136, 106, W - 272, 536
        self._panel((x, y, w, h), fill=(11, 15, 26), border=(53, 245, 208), radius=18)
        self._text('CONTROLS', x + 28, y + 24, 'bold', 25, TEXT, tracking=1.5)
        self._text('SELECT OR B TO CLOSE', x + w - 28, y + 32, 'medium', 11, MUTED, align='right', tracking=0.8)
        rows = [
            ('D-PAD  L / R', 'THEME'),
            ('D-PAD  U / D', 'BRIGHTNESS'),
            ('LEFT STICK', 'MANUAL SHOW (IDLE)'),
            ('RIGHT STICK X', 'MOTION SPEED'),
            ('RIGHT STICK Y', 'ENERGY / CONTRAST'),
            ('L2', 'RED / BLUE STROBE (HOLD)'),
            ('R2', 'WHITE ON / OFF'),
            ('A', 'PUNCH'),
            ('B', 'BLACKOUT'),
            ('X', 'RESTREAM NANOLEAF'),
            ('HOLD Y', 'RECONNECT PRO DJ LINK'),
            ('L1 / R1', 'SWITCH PAGE'),
            ('SELECT', 'HELP'),
            ('HOLD START', 'EXIT'),
        ]
        for i, (key, label) in enumerate(rows):
            col = i % 2
            row = i // 2
            rx = x + 28 + col * 390
            ry = y + 84 + row * 56
            self._pill(key, rx, ry, CYAN, border=(36, 74, 79), size=13, weight='bold', tracking=0.5, pad=12, height=30)
            self._text(label, rx + 156, ry + 5, 'regular', 16, TEXT)
        self._text('LEFT STICK MANUAL SHOW WORKS WHEN NO DECK IS PLAYING OR PRO DJ LINK IS DISCONNECTED',
                   x + w // 2, y + h - 40, 'medium', 11, DIM, align='center', tracking=0.7)
