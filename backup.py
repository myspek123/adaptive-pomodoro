"""Portable backup and spreadsheet export."""

import csv
import json
import math
import re
from datetime import date, datetime

from model import ALERT_TONES, BEEP_SPEEDS, DEFAULTS, MISSIONS, alert_preferences, break_preferences


def export_csv(path, sessions, categories):
    names = {r["id"]: r["name"] for r in categories}
    fields = ("id", "task", "category", "category_id", "start", "end", "planned", "actual",
              "extensions", "break_seconds", "break_status", "pauses", "breaks", "status", "notes", "quality", "plan")
    with open(path, "w", newline="", encoding="utf-8-sig") as file:
        writer = csv.DictWriter(file, fields)
        writer.writeheader()
        for row in sessions:
            out = {key: row.get(key, "") for key in fields}
            out.update(category=names.get(row["category"], ""), category_id=row["category"],
                       start=datetime.fromtimestamp(row["start"]).astimezone().isoformat(),
                       end=datetime.fromtimestamp(row["end"]).astimezone().isoformat(),
                       pauses=json.dumps(row["pauses"]), breaks=json.dumps(row.get("breaks", [])))
            for key, value in out.items():
                if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
                    out[key] = "'" + value
            writer.writerow(out)


def export_json(path, data):
    with open(path, "w", encoding="utf-8") as file:
        json.dump(data, file, ensure_ascii=False, indent=2, allow_nan=False)


def number(value, lower, upper):
    return type(value) in (float, int) and math.isfinite(value) and lower <= value <= upper


def read_backup(path):
    if path.stat().st_size > 50_000_000:
        raise ValueError("The backup exceeds 50 MB.")
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or data.get("version") != 1:
        raise ValueError("Choose a version 1 Adaptive Pomodoro backup.")
    for key in ("categories", "sessions", "plans", "rests"):
        if not isinstance(data.get(key), list):
            raise ValueError(f"Missing or invalid {key}.")
    original = data["settings"]
    settings = DEFAULTS | original | alert_preferences(original) | break_preferences(original)
    for key in ("sound", "short_ratio", "long_ratio"):
        settings.pop(key, None)
    for key, value in DEFAULTS.items():
        if type(settings[key]) is not type(value):
            raise ValueError(f"Invalid setting {key}.")
    limits = dict(focus=(1, 359999), short=(1, 359999), long=(1, 359999), cycle=(1, 99),
                  countdown=(0, 3600), warning=(0, 3600), daily=(1, 1440),
                  weekly=(1, 10080), reminder=(0, 23), volume=(0, 100), beeps=(1, 10),
                  short_work=(1, 600), short_earn=(1, 600), long_work=(1, 600), long_earn=(1, 600))
    for key, (low, high) in limits.items():
        if not number(settings[key], low, high):
            raise ValueError(f"Invalid setting {key}.")
    if (settings["theme"] not in ("Midnight", "Charcoal", "Forest", "Slate")
            or any(settings[key] not in ALERT_TONES for key in ("start_sound", "end_sound"))
            or settings["beep_speed"] not in BEEP_SPEEDS
            or settings["mission"] not in MISSIONS):
        raise ValueError("Unknown theme, sound or weekly challenge.")
    for group in ("categories", "sessions", "plans"):
        ids = [row["id"] for row in data[group]]
        if any(not isinstance(key, str) or not key for key in ids) or len(ids) != len(set(ids)):
            raise ValueError(f"Invalid {group} identifiers.")
    for row in data["categories"]:
        if not isinstance(row["name"], str) or not re.fullmatch(r"#[a-fA-F0-9]{6}", row["color"]):
            raise ValueError("Invalid category.")
    for row in data["sessions"]:
        if any(not isinstance(row[key], str) for key in ("task", "category", "notes", "plan", "break_status")):
            raise ValueError("Invalid session text.")
        if not number(row["start"], 0, 4102444799) or not number(row["end"], row["start"], 4102444799):
            raise ValueError("Invalid session timestamps.")
        if any(not number(row[key], 0, 4102444800) for key in ("planned", "actual", "break_seconds")):
            raise ValueError("Invalid session duration.")
        if row["quality"] is not None and not number(row["quality"], 1, 5):
            raise ValueError("Invalid focus rating.")
        if row["status"] not in ("completed", "ended"):
            raise ValueError("Invalid completion status.")
        cursor = row["start"]
        for start, end in row["pauses"]:
            if not number(start, cursor, row["end"]) or not number(end, start, row["end"]):
                raise ValueError("Invalid pause interval.")
            cursor = end
        breaks = row.get("breaks", [])
        if not isinstance(breaks, list) or any(
                not isinstance(pair, list) or len(pair) != 2 or not number(pair[0], row["start"], 4102444799)
                or not number(pair[1], pair[0], 4102444800) for pair in breaks):
            raise ValueError("Invalid break interval.")
    for row in data["plans"]:
        when = datetime.fromisoformat(row["when"])
        if (when.tzinfo or not 1970 <= when.year <= 2099 or
                not number(row["duration"], 1, 359999) or
                row["repeat"] not in ("Once", "Daily", "Weekdays", "Weekly") or
                not isinstance(row["task"], str) or not isinstance(row["category"], str)):
            raise ValueError("Invalid scheduled block.")
    for day in data["rests"]:
        date.fromisoformat(day)
    presets = data.get("presets", {})
    if not isinstance(presets, dict) or any(
            not name.strip() or not isinstance(durations, list) or len(durations) != 3 or
            any(type(value) is not int or not number(value, 1, 359999) for value in durations)
            for name, durations in presets.items()):
        raise ValueError("Invalid timer preset.")
    if not number(data.get("count", 0), 0, 99):
        raise ValueError("Invalid cycle count.")
    if not number(data.get("credit", 0), 0, 4102444800):
        raise ValueError("Invalid earned break balance.")
    # Backups preserve the journal. Only this machine's own database resumes a live timer.
    return dict(version=1, settings=settings, categories=data["categories"], sessions=data["sessions"],
                plans=data["plans"], rests=data["rests"], presets=presets, count=int(data.get("count", 0)),
                credit=data.get("credit", 0),
                timer={"phase": "idle"}, reminder_day="")
