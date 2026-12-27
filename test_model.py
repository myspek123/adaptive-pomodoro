import sqlite3
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path

from analysis import day_blocks, day_window, daily_totals, local_day, occurrences, ranked, streaks, weekly_mission
from backup import export_csv, export_json, read_backup
from model import Store, Timer


class TimerTests(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.path = Path(workspace.name) / "journal.db"
        self.store = Store(self.path)
        self.addCleanup(lambda: self.store.close())
        self.now = 1800000000
        self.alerts = []
        self.timer = Timer(self.store, lambda text, _: self.alerts.append(text), lambda: self.now)
        self.timer.settings.update(focus=10, short=6, long=12, warning=2, earned_breaks=False)

    def advance(self, seconds):
        self.now += seconds
        self.timer.tick()

    def reopen(self):
        self.store.close()
        self.store = Store(self.path)
        self.timer = Timer(self.store, lambda text, _: self.alerts.append(text), lambda: self.now)

    def test_deadline_and_single_warning_with_restart(self):
        self.timer.command("START FOCUS", {"task": "Draft"})
        self.advance(8)
        self.assertEqual(self.alerts, ["Focus ends in 2 seconds"])
        self.reopen()
        self.advance(1)
        self.assertEqual(len(self.alerts), 1)
        self.advance(1)
        self.reopen()
        self.advance(5)
        self.assertEqual(self.alerts[-1], "Focus complete")
        self.assertEqual(len(self.timer.data["sessions"]), 1)
        record = self.timer.data["sessions"][0]
        self.assertEqual((record["task"], record["actual"], record["status"]), ("Draft", 10, "completed"))

    def test_pause_resume_and_end_across_restart(self):
        self.timer.command("START FOCUS")
        self.advance(3)
        self.timer.command("PAUSE")
        self.reopen()
        self.advance(45)
        self.assertEqual(self.timer.remaining(), 7)
        self.timer.command("RESUME")
        self.advance(2)
        self.timer.command("END FOCUS")
        record = self.timer.data["sessions"][0]
        self.assertEqual(record["actual"], 5)
        self.assertEqual(record["pauses"][0][1] - record["pauses"][0][0], 45)
        self.assertEqual(record["status"], "ended")

    def test_sleep_recovery_does_not_invent_sessions(self):
        self.timer.settings.update(auto_focus=True, auto_break=True)
        self.timer.command("START FOCUS")
        self.advance(900)
        self.assertEqual(self.timer.state["phase"], "ready")
        self.assertEqual(self.timer.data["sessions"][0]["end"], self.now - 890)

    def test_mandatory_cycle_and_config_snapshot(self):
        self.timer.settings.update(auto_break=True, auto_focus=True, cycle=1, mandatory=True)
        self.timer.command("START FOCUS")
        self.timer.settings["focus"] = 20
        self.timer.save()
        self.advance(10)
        self.assertEqual(self.timer.state["kind"], "long")
        self.assertFalse(self.timer.command("SKIP BREAK"))
        self.assertFalse(self.timer.command("SHORTEN BREAK"))
        self.advance(12)
        self.assertEqual(self.timer.state["planned"], 20)
        self.assertEqual(self.timer.data["sessions"][0]["break_seconds"], 12)

    def test_countdown_and_focus_extensions(self):
        self.timer.settings["countdown"] = 3
        self.timer.command("START FOCUS")
        self.assertEqual(self.timer.state["phase"], "countdown")
        self.advance(100)
        self.assertEqual(self.timer.remaining(), 10)
        self.timer.command("+5 MIN FOCUS")
        self.assertEqual(self.timer.remaining(), 310)
        self.advance(310)
        self.assertEqual(self.timer.data["sessions"][0]["actual"], 310)

    def test_shortening_and_break_extension(self):
        self.timer.settings["short"] = 120
        self.timer.command("START FOCUS")
        self.advance(10)
        self.timer.command("START BREAK")
        self.timer.command("SHORTEN BREAK")
        self.assertEqual(self.timer.remaining(), 60)
        self.timer.command("+1 MIN BREAK")
        self.assertEqual(self.timer.remaining(), 120)
        self.advance(9)
        self.timer.command("SKIP BREAK")
        row = self.timer.data["sessions"][0]
        self.assertEqual((row["break_seconds"], row["break_status"]), (9, "skipped"))

    def test_backup_round_trip_and_csv(self):
        self.timer.command("START FOCUS", {"task": "=1+2"})
        self.advance(10)
        target = self.path.with_suffix(".json")
        export_json(target, self.timer.data)
        imported = read_backup(target)
        self.assertEqual(imported["sessions"], self.timer.data["sessions"])
        self.assertEqual(imported["timer"]["phase"], "idle")
        csv = self.path.with_suffix(".csv")
        export_csv(csv, imported["sessions"], imported["categories"])
        self.assertIn("'=1+2", csv.read_text(encoding="utf-8-sig"))

    def test_alert_sound_backup_formats(self):
        target = self.path.with_suffix(".json")
        for saved, expected in (("Tap", "Tap"), (["Bell", "Tap"], "Bell")):
            legacy = self.timer.settings.copy()
            del legacy["start_sound"], legacy["end_sound"]
            export_json(target, self.timer.data | {"settings": legacy | {"sound": saved}})
            restored = read_backup(target)["settings"]
            self.assertEqual((restored["start_sound"], restored["end_sound"]), ("Tap", expected))
        self.timer.settings.update(start_sound="Pop", end_sound="Bell")
        export_json(target, self.timer.data)
        restored = read_backup(target)["settings"]
        self.assertEqual((restored["start_sound"], restored["end_sound"]), ("Pop", "Bell"))
        self.timer.settings["end_sound"] = "Unknown beep"
        export_json(target, self.timer.data)
        with self.assertRaises(ValueError):
            read_backup(target)

    def test_start_and_end_sound_events(self):
        events = []
        self.timer.sound = lambda event, _: events.append(event)
        self.timer.notify = lambda text, _: events.append(text)
        self.timer.settings.update(countdown=2, auto_break=True, warning=0)
        self.timer.command("START FOCUS")
        self.assertEqual(events, [])
        self.advance(2)
        self.assertEqual(events, ["start"])
        self.timer.command("PAUSE")
        self.timer.command("RESUME")
        self.assertEqual(events, ["start"])
        self.advance(10)
        self.assertEqual(events, ["start", "Focus complete"])
        self.advance(2)
        self.assertEqual(events, ["start", "Focus complete", "start"])
        self.timer.command("SKIP BREAK")
        self.assertEqual(events[-1], "end")

    def test_automatic_handoffs_use_only_the_start_sound(self):
        events = []
        self.timer.sound = lambda event, _: events.append(event)

        def notify(message, config):
            events.append((message, config["silent"], config["notifications"]))

        self.timer.notify = notify
        self.timer.settings.update(auto_break=True, auto_focus=True, warning=0)
        self.timer.command("START FOCUS")
        self.advance(10)
        self.advance(6)
        self.assertEqual(events, [
            "start", ("Focus complete", True, True), "start",
            ("Break complete", True, True), "start",
        ])
        self.timer.command("END FOCUS")
        self.assertEqual(events[-1], "start")
        self.timer.command("SKIP BREAK")
        self.assertEqual(events[-2:], ["start", "start"])
        self.assertNotIn("end", events)
        self.timer.settings["auto_break"] = False
        self.advance(10)
        self.assertEqual(events[-1], ("Focus complete", False, True))

    def test_stopwatch_end_focus_starts_earned_break_when_auto_break_is_on(self):
        self.timer.settings.update(earned_breaks=True, auto_break=True, auto_focus=True, countdown=0)
        self.timer.command("START FOCUS", {"task": "Essay"})
        self.advance(25 * 60)
        self.assertTrue(self.timer.command("END FOCUS"))
        self.assertEqual((self.timer.state["phase"], self.timer.state["kind"]), ("running", "short"))
        self.assertEqual(self.timer.remaining(), 5 * 60)
        self.advance(5 * 60 + 1)
        self.assertEqual((self.timer.state["phase"], self.timer.state["kind"]), ("running", "focus"))
        self.timer.settings["auto_break"] = False
        self.advance(60)
        self.timer.command("END FOCUS")
        self.assertEqual(self.timer.state["phase"], "idle")

    def test_day_runs_seven_to_seven_with_focus_pause_and_break_blocks(self):
        from datetime import date, datetime
        day = date(2026, 12, 21)
        begin, finish = day_window(day)
        self.assertEqual(datetime.fromtimestamp(begin), datetime(2026, 12, 21, 7))
        self.assertEqual(datetime.fromtimestamp(finish), datetime(2026, 12, 22, 7))
        start = begin - 600
        row = dict(start=start, end=start + 3000, pauses=[[start + 1200, start + 1500]],
                   breaks=[[start + 3000, start + 3300]], task="Essay", category="0")
        late = dict(start=finish - 300, end=finish + 300, pauses=[], task="", category="0")
        blocks = [(b["kind"], b["start"] - begin, b["end"] - begin) for b in day_blocks([row, late], day)]
        self.assertEqual(blocks, [("focus", 0, 600), ("pause", 600, 900), ("focus", 900, 2400),
                                  ("break", 2400, 2700), ("focus", 86100, 86400)])

    def test_breaks_record_their_times_on_the_focus_session(self):
        self.timer.settings.update(earned_breaks=True, countdown=0)
        self.timer.command("START FOCUS", {"task": "Essay"})
        self.advance(600)
        started = self.now
        self.assertTrue(self.timer.command("TAKE SHORT BREAK"))
        self.advance(60)
        self.timer.command("END BREAK")
        self.assertEqual(self.timer.data["sessions"][-1]["breaks"], [[started, started + 60]])

    def test_old_ratio_settings_become_minute_pairs(self):
        for key in ("short_work", "short_earn", "long_work", "long_earn"):
            del self.timer.settings[key]
        self.timer.settings.update(short_ratio=6, long_ratio=3)
        self.timer.save()
        self.reopen()
        settings = self.timer.settings
        self.assertEqual((settings["short_work"], settings["short_earn"], settings["long_work"], settings["long_earn"]),
                         (30, 5, 30, 10))
        self.assertNotIn("short_ratio", settings)

    def test_stopwatch_earns_breaks_and_spends_only_used_time(self):
        self.timer.settings.update(earned_breaks=True, short_work=25, short_earn=5, long_work=30, long_earn=10, auto_focus=True)
        self.timer.command("START FOCUS", {"task": "Reading"})
        self.advance(15)
        self.assertEqual(self.timer.elapsed(), 15)
        self.assertEqual((self.timer.earned_seconds("short"), self.timer.earned_seconds("long")), (3, 5))
        self.timer.command("PAUSE")
        self.advance(20)
        self.reopen()
        self.assertEqual(self.timer.elapsed(), 15)
        self.assertTrue(self.timer.command("TAKE SHORT BREAK"))
        self.assertEqual(self.timer.remaining(), 3)
        self.advance(1)
        self.timer.command("END BREAK")
        self.assertEqual(self.timer.state["phase"], "idle")
        self.assertEqual(self.timer.data["credit"], 10)
        self.assertTrue(self.timer.command("TAKE LONG BREAK"))
        self.advance(3)
        self.assertEqual(self.timer.data["credit"], 1)
        self.assertEqual(self.timer.data["sessions"][0]["break_seconds"], 4)

    def test_single_profile_owner(self):
        with self.assertRaises(sqlite3.OperationalError):
            Store(self.path)

    def test_weekday_plan_actual_link_and_ratings(self):
        monday = date(2026, 12, 21)
        key = "test/" + monday.isoformat()
        self.timer.data["plans"] = [{"id": "test", "when": "2026-12-21 09:00", "repeat": "Weekdays"}]
        self.timer.command("START FOCUS", {"plan": key})
        self.advance(10)
        found = list(occurrences(self.timer.data, monday, monday + timedelta(days=6)))
        self.assertEqual([p["done"] for p in found], [True, False, False, False, False])
        samples = [{"quality": quality} for quality in (2, 4, 3, None)]
        self.assertEqual(ranked(samples, lambda _: "slot"), [("slot", 3, 3)])

    def test_daily_totals_and_rest_days(self):
        monday = date(2026, 12, 21)
        self.now = datetime(2026, 12, 21, 23, 59, 55).timestamp()
        self.timer.command("START FOCUS")
        self.advance(10)
        totals = daily_totals(self.timer.data["sessions"])
        self.assertEqual(list(totals.values()), [5, 5])
        wednesday = monday + timedelta(days=2)
        totals[wednesday] = 5
        self.assertEqual(streaks(totals, ["2026-12-22"], 5, wednesday), (2, 2))

    def test_challenges_derive_progress_from_the_journal(self):
        self.timer.settings["focus"] = 300
        self.timer.command("START FOCUS")
        self.advance(300)
        today = local_day(self.now)
        totals = daily_totals(self.timer.data["sessions"])
        self.assertEqual(weekly_mission(self.timer.data, today, totals), (1, 3, "days"))
        self.timer.data["rests"].append(today.isoformat())
        self.assertEqual(weekly_mission(self.timer.data, today, totals), (0, 3, "days"))
        self.timer.settings["mission"] = "Finish 5 sprints"
        self.assertEqual(weekly_mission(self.timer.data, today, totals), (1, 5, "sessions"))
        self.timer.settings["mission"] = "Reach my weekly focus goal"
        self.assertEqual(weekly_mission(self.timer.data, today, totals), (5, 120, "minutes"))


if __name__ == "__main__":
    unittest.main()
