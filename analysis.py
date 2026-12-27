"""Calendar and descriptive statistics, based on local calendar dates."""

from collections import defaultdict
from datetime import date, datetime, timedelta
from statistics import mean

from model import MISSIONS


def local_day(timestamp):
    return datetime.fromtimestamp(timestamp).date()


def week_start(day):
    return day - timedelta(days=day.weekday())


def daily_totals(sessions):
    result = defaultdict(float)
    for row in sessions:
        # Pause intervals split active time across local day boundaries.
        cursor = row["start"]
        pieces = []
        for start, end in row["pauses"]:
            pieces.append((cursor, start))
            cursor = end
        pieces.append((cursor, row["end"]))
        measured = sum(max(0, end - start) for start, end in pieces)
        if not measured:
            result[local_day(row["start"])] += row["actual"]
            continue
        for start, end in pieces:
            while start < end:
                day = local_day(start)
                midnight = datetime.combine(day + timedelta(days=1), datetime.min.time()).timestamp()
                segment_end = min(midnight, end)
                result[day] += (segment_end - start) * row["actual"] / measured
                start = segment_end
    return result


DAY_START = 7


def day_window(day, start_hour=DAY_START):
    """A calendar day runs from 07:00 to 07:00 the next morning."""
    begin = datetime.combine(day, datetime.min.time()).replace(hour=start_hour)
    return begin.timestamp(), (begin + timedelta(days=1)).timestamp()


def day_blocks(sessions, day):
    """Focus, pause and break intervals inside one day window, clipped to its edges."""
    begin, finish = day_window(day)
    blocks = []
    for row in sessions:
        cursor = row["start"]
        pieces = []
        for start, end in row["pauses"]:
            end = row["end"] if end is None else end
            pieces += [("focus", cursor, start), ("pause", start, end)]
            cursor = end
        pieces.append(("focus", cursor, row["end"]))
        pieces += [("break", start, end) for start, end in row.get("breaks", [])]
        for kind, start, end in pieces:
            start, end = max(start, begin), min(end, finish)
            if end > start:
                blocks.append(dict(kind=kind, start=start, end=end, row=row))
    return sorted(blocks, key=lambda block: block["start"])


def occurrences(data, first, last):
    rows = {r["plan"] for r in data["sessions"] if r["plan"] and r["status"] == "completed"}
    for plan in data["plans"]:
        origin = datetime.fromisoformat(plan["when"])
        repeat = plan["repeat"]
        for offset in range((last - first).days + 1):
            day = first + timedelta(days=offset)
            delta = (day - origin.date()).days
            if delta < 0:
                continue
            if delta != 0 and not (repeat == "Daily" or repeat == "Weekdays" and day.weekday() < 5
                                   or repeat == "Weekly" and delta % 7 == 0):
                continue
            key = plan["id"] + "/" + day.isoformat()
            yield dict(plan, key=key, start=datetime.combine(day, origin.time()).timestamp(),
                       done=key in rows)


def streaks(totals, rests, goal, today):
    rests = set(rests)
    tracked = set(totals)
    if not tracked:
        return 0, 0
    current = longest = 0
    day = min(tracked)
    while day <= today:
        if day.isoformat() not in rests:
            if totals.get(day, 0) >= goal:
                current += 1
                longest = max(longest, current)
            elif day < today:
                current = 0
        day += timedelta(days=1)
    return current, longest


def ranked(rows, key, minimum=3):
    groups = defaultdict(list)
    for row in rows:
        if row["quality"] is not None:
            groups[key(row)].append(row["quality"])
    return sorted(((label, mean(values), len(values)) for label, values in groups.items()
                   if len(values) >= minimum), key=lambda x: (-x[1], -x[2], x[0]))


def focus_text(seconds):
    minutes = int(seconds) // 60
    if 0 < seconds < 60:
        return f"{int(seconds)} sec"
    if minutes < 60:
        return f"{minutes} min"
    return f"{minutes // 60}h {minutes % 60:02d}m"


def weekly_mission(data, today, totals):
    settings = data["settings"]
    unit, target = MISSIONS[settings["mission"]]
    start = week_start(today)
    if unit == "days":
        progress = sum(seconds >= 300 and day.isoformat() not in data["rests"]
                       for day, seconds in totals.items() if start <= day <= today)
    elif unit == "sessions":
        progress = sum(row["status"] == "completed" and row["actual"] >= 300
                       and start <= local_day(row["start"]) <= today for row in data["sessions"])
    else:
        progress = int(sum(seconds for day, seconds in totals.items() if start <= day <= today) // 60)
        target = settings["weekly"]
    return progress, target, unit
