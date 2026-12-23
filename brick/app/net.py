"""Small local HTTP client for the Prolink Lights engine."""
import json
import queue
import threading
import time
import urllib.parse
import urllib.request


class Backend:
    """Poll the local Node engine and send it show commands.

    The Brick app is standalone: the engine runs on the same device at
    127.0.0.1:4780.  PROLINK_LIGHTS_HOST can point a desktop preview at a
    different engine without changing the UI.
    """

    def __init__(self, host, port, poll_interval=0.20):
        self.base = "http://%s:%s" % (host, port)
        self.poll_interval = poll_interval
        self.stop_evt = threading.Event()
        self.outq = queue.Queue()
        self.lock = threading.Lock()
        self.snapshot = None
        self.received_at = 0.0
        self.online = False
        self.error = None
        self.command_error = None
        self.command_error_at = 0.0
        self.writer_busy = False
        self.threads = []
        # The scrolling waveform lanes need the engine's high-resolution 3-band
        # detail, fetched separately once per deck/track so it does not bloat
        # every 5 Hz bootstrap snapshot.
        self.waveform_details = {}
        self.waveform_error = None
        self._waveform_request_keys = set()
        self._waveform_retry_at = {}

    def start(self):
        for target, name in ((self._poll_loop, "pl-engine-poll"), (self._writer_loop, "pl-engine-cmd")):
            t = threading.Thread(target=target, name=name, daemon=True)
            t.start()
            self.threads.append(t)

    def stop(self):
        self.stop_evt.set()

    def get(self):
        with self.lock:
            return self.snapshot, self.received_at, self.online, self.error

    def get_waveform_details(self):
        with self.lock:
            return self.waveform_details, self.waveform_error

    @staticmethod
    def _lane_key(deck_id, track_id):
        return "%s:%s" % (deck_id, track_id)

    def _maybe_request_waveforms(self, snap):
        lanes = snap.get("lanes") or []
        if not lanes:
            # Backwards-compatible fallback for an older engine snapshot.
            deck_id = snap.get("activeDeckId")
            track = snap.get("track") or {}
            if deck_id is not None and track.get("id") is not None:
                lanes = [{"deckId": deck_id, "track": track}]
        now = time.monotonic()
        requests = []
        with self.lock:
            for lane in lanes:
                if not isinstance(lane, dict):
                    continue
                deck_id = lane.get("deckId")
                track = lane.get("track") or {}
                track_id = track.get("id")
                if deck_id is None or track_id is None:
                    continue
                key = self._lane_key(deck_id, track_id)
                if key in self.waveform_details or key in self._waveform_request_keys:
                    continue
                if now < self._waveform_retry_at.get(key, 0.0):
                    continue
                self._waveform_request_keys.add(key)
                requests.append((key, deck_id))
        for key, deck_id in requests:
            threading.Thread(
                target=self._fetch_waveform, args=(key, deck_id), name="pl-waveform", daemon=True,
            ).start()

    def _fetch_waveform(self, key, deck_id):
        try:
            url = "%s/api/waveform?deck=%s" % (self.base, urllib.parse.quote(str(deck_id)))
            req = urllib.request.Request(url, headers={"Accept": "application/json"})
            with urllib.request.urlopen(req, timeout=8.0) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            with self.lock:
                self.waveform_details[key] = data
                self.waveform_error = None
                self._waveform_retry_at.pop(key, None)
                # Keep the map bounded if the user cycles through many tracks.
                if len(self.waveform_details) > 6:
                    for old in list(self.waveform_details)[:-6]:
                        self.waveform_details.pop(old, None)
        except Exception as err:
            with self.lock:
                self.waveform_error = "%s: %s" % (type(err).__name__, err)
                self._waveform_retry_at[key] = time.monotonic() + 2.0
        finally:
            with self.lock:
                self._waveform_request_keys.discard(key)

    def post(self, route, body=None):
        self.outq.put((route, body if body is not None else {}))

    def _poll_loop(self):
        while not self.stop_evt.is_set():
            started = time.monotonic()
            try:
                req = urllib.request.Request(self.base + "/api/bootstrap", headers={"Accept": "application/json"})
                with urllib.request.urlopen(req, timeout=2.0) as resp:
                    raw = resp.read()
                snap = json.loads(raw.decode("utf-8"))
                with self.lock:
                    self.snapshot = snap
                    self.received_at = time.monotonic()
                    self.online = True
                    self.error = None
                self._maybe_request_waveforms(snap)
            except Exception as err:  # engine may still be starting
                with self.lock:
                    self.online = False
                    self.error = "%s: %s" % (type(err).__name__, err)
            elapsed = time.monotonic() - started
            wait = self.poll_interval - elapsed
            if not self.online:
                wait = min(0.5, max(wait, 0.15))
            if wait > 0:
                self.stop_evt.wait(wait)

    def _writer_loop(self):
        while not self.stop_evt.is_set():
            try:
                route, body = self.outq.get(timeout=0.5)
            except queue.Empty:
                continue
            self.writer_busy = True
            try:
                data = json.dumps(body, separators=(",", ":")).encode("utf-8")
                req = urllib.request.Request(
                    self.base + route,
                    data=data,
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=3.0) as resp:
                    resp.read()
            except Exception as err:
                with self.lock:
                    self.command_error = "%s: %s" % (type(err).__name__, err)
                    self.command_error_at = time.monotonic()
            finally:
                self.writer_busy = False
