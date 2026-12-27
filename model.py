"""Deadline-based timer and transactional local storage."""

import json
import sqlite3
import time
import uuid


def uid():
    return uuid.uuid4().hex


PRESETS = {
    "Quick start": (600, 180, 600),
    "Homework": (1200, 300, 900),
    "Exam prep": (1500, 300, 900),
    "Deep work": (3000, 600, 1200),
    "Studying": (1500, 300, 900),
    "Administration": (1200, 240, 720),
    "Reading": (1800, 300, 900),
}
COLORS = ("#d5a187", "#a9bc98", "#92b5c8", "#c5a6c8", "#d4b674")
ALERT_TONES = ("Chime", "Tap", "Pop", "Knock", "Bell")
BEEP_SPEEDS = ("Quick", "Normal", "Slow")
DEFAULTS = dict(focus=1200, short=300, long=900, cycle=3, countdown=0, warning=30,
                auto_focus=False, auto_break=False, mandatory=False, skip=True, shorten=True,
                extend=True, extend_focus=True, start_sound="Tap", end_sound="Chime", volume=50, silent=False,
                beeps=3, beep_speed="Quick",
                notifications=True, theme="Midnight", daily=30, weekly=120, reminder=0,
                mission="Show up 3 days", earned_breaks=True,
                short_work=25, short_earn=5, long_work=30, long_earn=10)
CATEGORIES = ("Homework", "Exam prep", "Reading", "Creative projects", "Life admin")
MISSIONS = {"Show up 3 days": ("days", 3), "Finish 5 sprints": ("sessions", 5),
            "Reach my weekly focus goal": ("minutes", None)}


def alert_preferences(settings):
    legacy = settings.get("sound", "Chime")
    if isinstance(legacy, list):
        legacy = legacy[0] if legacy else "Chime"
    return {"start_sound": settings.get("start_sound", "Tap"),
            "end_sound": settings.get("end_sound", legacy)}


def break_preferences(settings):
    """Minutes of focus and earned break. Older profiles stored one work-to-break ratio."""
    result = {}
    for kind, earn in (("short", 5), ("long", 10)):
        if f"{kind}_work" not in settings and f"{kind}_ratio" in settings:
            result[f"{kind}_work"] = max(1, round(settings[f"{kind}_ratio"] * earn))
            result[f"{kind}_earn"] = earn
    return result


def break_ratio(settings, kind):
    return settings[f"{kind}_work"] / settings[f"{kind}_earn"]


class Store:
    def __init__(self, path):
        # A separate connection owns an exclusive process lock for this profile.
        self.lock = sqlite3.connect(str(path) + ".lock", timeout=0)
        try:
            self.lock.execute("BEGIN EXCLUSIVE")
        except sqlite3.Error:
            self.lock.close()
            raise
        try:
            self.db = sqlite3.connect(path)
            self.db.execute("PRAGMA busy_timeout=1000")
            self.db.execute("CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)")
        except sqlite3.Error:
            if hasattr(self, "db"):
                self.db.close()
            self.lock.close()
            raise

    def load(self):
        row = self.db.execute("SELECT payload FROM state WHERE id=1").fetchone()
        return json.loads(row[0]) if row else {}

    def save(self, data):
        with self.db:
            self.db.execute("INSERT OR REPLACE INTO state VALUES (1, ?)", (json.dumps(data),))

    def close(self):
        self.db.close()
        self.lock.close()


class Timer:
    def __init__(self, store, notify=lambda *_: None, clock=time.time, sound=lambda *_: None):
        self.store, self.notify, self.clock = store, notify, clock
        self.sound = sound
        self.data = self.store.load()
        self.data.setdefault("version", 1)
        if self.data["version"] != 1:
            raise ValueError("This database requires a newer app version.")
        previous = self.data.get("settings", {})
        self.data["settings"] = DEFAULTS | previous | alert_preferences(previous) | break_preferences(previous)
        for key in ("sound", "short_ratio", "long_ratio"):
            self.settings.pop(key, None)
        self.data.setdefault("categories", [
            {"id": str(i), "name": name, "color": COLORS[i]}
            for i, name in enumerate(CATEGORIES)
        ])
        for field in ("sessions", "plans", "rests"):
            self.data.setdefault(field, [])
        self.data.setdefault("count", 0)
        self.data.setdefault("credit", 0.0)
        self.data.setdefault("presets", {})
        self.data.setdefault("reminder_day", "")
        self.data.setdefault("timer", {"phase": "idle"})

    @property
    def state(self):
        return self.data["timer"]

    @property
    def settings(self):
        return self.data["settings"]

    def save(self):
        self.store.save(self.data)

    def remaining(self):
        state = self.state
        if state["phase"] == "paused":
            return state["left"]
        if "deadline" in state:
            return max(0, state["deadline"] - self.clock())
        if state["phase"] == "ready":
            return self.settings[state["kind"]]
        return self.settings["focus"]

    def elapsed(self, now=None):
        state = self.state
        if state.get("kind") != "focus" or state["phase"] not in ("running", "paused"):
            return 0
        now = self.clock() if now is None else now
        extra = max(0, now - state["resumed"]) if state["phase"] == "running" else 0
        return state["accrued"] + extra

    def earned_seconds(self, kind, now=None):
        active = self.elapsed(now) if self.state.get("config", {}).get("earned_breaks") else 0
        return int((self.data["credit"] + active) / break_ratio(self.settings, kind))

    def queue(self, kind, now, details=None, parent=None, automatic=False):
        config = self.settings.copy()
        details = dict(details or {})
        planned = details.pop("duration", config[kind])
        if config["earned_breaks"] and kind != "focus":
            planned = self.earned_seconds(kind, now)
        state = dict(phase="ready", kind=kind, planned=planned, config=config,
                     details=details, parent=parent)
        if config["earned_breaks"] and kind != "focus":
            state["ratio"] = break_ratio(config, kind)
        self.data["timer"] = state
        if automatic:
            self.begin(now)

    def begin(self, now):
        state = self.state
        delay = state["config"]["countdown"]
        if delay:
            state.update(phase="countdown", deadline=now + delay)
        else:
            self.activate(now)

    def activate(self, now):
        state = self.state
        state.update(phase="running", id=uid(), start=now, deadline=now + state["planned"],
                     accrued=0, resumed=now, pauses=[], warned=False)

    def sound_start(self, previous_id):
        if self.state["phase"] == "running" and self.state["id"] != previous_id:
            self.sound("start", self.state["config"])

    def finish(self, now, status, auto=True, earned_break=None):
        state = self.state
        kind = state["kind"]
        if kind == "focus":
            actual = state["accrued"]
            if state["phase"] == "running":
                actual += max(0, now - state["resumed"])
            elif state["pauses"] and state["pauses"][-1][1] is None:
                state["pauses"][-1][1] = now
            row = dict(id=state["id"], start=state["start"], end=now, actual=actual,
                       planned=state["planned"], break_seconds=0, break_status="pending",
                       pauses=state["pauses"], status=status, task="", category="", notes="",
                       quality=None, plan="", extensions=state.get("extensions", 0))
            row.update(state["details"])
            self.data["sessions"].append(row)
            if state["config"].get("earned_breaks"):
                self.data["credit"] += actual
                self.data["timer"] = {"phase": "idle"}
                if earned_break:
                    self.queue(earned_break, now, parent=state["id"], automatic=True)
                elif auto and self.settings["auto_break"] and self.earned_seconds("short", now) >= 1:
                    self.queue("short", now, parent=state["id"], automatic=True)
                return
            self.data["count"] += int(status == "completed")
            long_break = self.data["count"] >= state["config"]["cycle"]
            if long_break:
                self.data["count"] = 0
            self.queue("long" if long_break else "short", now, parent=state["id"],
                       automatic=auto and self.settings["auto_break"])
        else:
            parent = next((r for r in self.data["sessions"] if r["id"] == state["parent"]), None)
            if parent:
                length = max(0, now - state.get("start", now))
                if length:
                    parent.setdefault("breaks", []).append([state["start"], now])
                parent["break_seconds"] = parent["break_seconds"] + length if "ratio" in state else length
                parent["break_status"] = status
            if "ratio" in state:
                used = max(0, now - state.get("start", now))
                self.data["credit"] = max(0, self.data["credit"] - used * state["ratio"])
                self.data["timer"] = {"phase": "idle"}
                if auto and status == "completed" and self.settings["auto_focus"]:
                    self.queue("focus", now, automatic=True)
                return
            if auto and self.settings["auto_focus"]:
                self.queue("focus", now, automatic=True)
            else:
                self.data["timer"] = {"phase": "idle"}

    def tick(self):
        now = self.clock()
        state = self.state
        phase = state["phase"]
        if phase not in ("running", "countdown"):
            return
        if phase == "running" and state["kind"] == "focus" and state["config"].get("earned_breaks"):
            return
        deadline = state["deadline"]
        if now >= deadline:
            if phase == "countdown":
                # Time away during a pre-start countdown does not generate focus.
                self.activate(now)
                self.save()
                self.sound_start(None)
                return
            config = state["config"]
            label = "Focus" if state["kind"] == "focus" else "Break"
            # Do not generate unattended chains after sleep or process downtime.
            self.finish(deadline, "completed", auto=(now - deadline < 5))
            self.save()
            # Keep the completion message. An automatic handoff uses only the next interval's sound.
            if self.state["phase"] in ("countdown", "running"):
                config = config | {"silent": True}
            self.notify(label + " complete", config)
            self.sound_start(state["id"])
        elif phase == "running" and not state["warned"] and deadline - now <= state["config"]["warning"]:
            state["warned"] = True
            self.save()
            label = "Focus" if state["kind"] == "focus" else "Break"
            self.notify(f"{label} ends in {max(1, round(deadline - now))} seconds", state["config"])

    def command(self, action, details=None):
        self.tick()
        now = self.clock()
        s = self.state
        phase, kind = s["phase"], s.get("kind")
        cfg = self.settings if phase == "ready" else s.get("config", self.settings)
        if action in ("TAKE SHORT BREAK", "TAKE LONG BREAK"):
            target = "short" if action == "TAKE SHORT BREAK" else "long"
            if not self.settings["earned_breaks"] or self.earned_seconds(target, now) < 1:
                return False
            if kind == "focus" and phase in ("running", "paused") and cfg.get("earned_breaks"):
                self.finish(now, "completed", earned_break=target)
            elif phase == "idle":
                sessions = self.data["sessions"]
                self.queue(target, now, parent=sessions[-1]["id"] if sessions else None, automatic=True)
            else:
                return False
        elif action == "START FOCUS" and phase == "idle":
            self.queue("focus", now, details, automatic=True)
        elif action == "START BREAK" and phase == "ready" and kind != "focus":
            # Editable preferences apply up to the moment the break starts.
            if self.settings["earned_breaks"] and self.earned_seconds(kind, now) < 1:
                # This ready break was earned under a fixed timer already in use.
                self.data["timer"] = s | {"config": self.settings | {"earned_breaks": False},
                                          "planned": self.settings[kind]}
                self.begin(now)
                self.save()
                self.sound_start(None)
                return True
            self.queue(kind, now, parent=s["parent"], automatic=True)
        elif action == "PAUSE" and phase == "running" and kind == "focus":
            s["accrued"] += max(0, now - s["resumed"])
            s.update(phase="paused", left=max(0, s["deadline"] - now))
            s["pauses"].append([now, None])
        elif action == "RESUME" and phase == "paused":
            s["pauses"][-1][1] = now
            s.update(phase="running", resumed=now, deadline=now + s["left"])
        elif action == "END FOCUS" and kind == "focus" and phase in ("running", "paused"):
            self.finish(now, "ended")
        elif action == "CANCEL COUNTDOWN" and phase == "countdown":
            if kind == "focus" or "ratio" in s:
                self.data["timer"] = {"phase": "idle"}
            else:
                s.update(phase="ready")
                s.pop("deadline", None)
        elif action == "SKIP BREAK" and kind in ("short", "long") and not cfg["mandatory"] and cfg["skip"]:
            self.finish(now, "skipped")
        elif action == "END BREAK" and phase == "running" and "ratio" in s:
            self.finish(now, "ended")
        elif action == "SHORTEN BREAK" and phase == "running" and kind != "focus" and not cfg["mandatory"] and cfg["shorten"]:
            s["deadline"] = max(now, s["deadline"] - 60)
        elif action == "+5 MIN FOCUS" and phase in ("running", "paused") and kind == "focus" and cfg["extend_focus"]:
            s["left" if phase == "paused" else "deadline"] += 300
            s["extensions"] = s.get("extensions", 0) + 300
            s["warned"] = False
        elif action == "+1 MIN BREAK" and phase == "running" and kind != "focus" and cfg["extend"]:
            s["deadline"] += 60
            s["extensions"] = s.get("extensions", 0) + 60
            s["warned"] = False
        else:
            return False
        self.save()
        ended = action in ("END FOCUS", "END BREAK") or (action == "SKIP BREAK" and phase == "running")
        if ended and self.state["phase"] in ("idle", "ready"):
            self.sound("end", cfg)
        self.sound_start(s.get("id"))
        self.tick()
        return True

    def actions(self):
        s = self.state
        phase, kind = s["phase"], s.get("kind")
        cfg = self.settings if phase == "ready" else s.get("config", self.settings)
        breaks = [f"TAKE {kind.upper()} BREAK" for kind in ("short", "long")
                  if self.settings["earned_breaks"] and self.earned_seconds(kind) >= 1]
        if phase == "idle":
            return ["START FOCUS", *breaks]
        if phase == "countdown":
            return ["CANCEL COUNTDOWN"]
        if kind == "focus":
            if cfg.get("earned_breaks"):
                return ["RESUME" if phase == "paused" else "PAUSE", "END FOCUS", *breaks]
            return ["RESUME" if phase == "paused" else "PAUSE", "END FOCUS"] + (
                ["+5 MIN FOCUS"] if cfg["extend_focus"] else [])
        if "ratio" in s:
            return ["END BREAK"]
        actions = ["START BREAK"] if phase == "ready" else []
        if not cfg["mandatory"]:
            if cfg["skip"]:
                actions.append("SKIP BREAK")
            if phase == "running" and cfg["shorten"]:
                actions.append("SHORTEN BREAK")
        if phase == "running" and cfg["extend"]:
            actions.append("+1 MIN BREAK")
        return actions
