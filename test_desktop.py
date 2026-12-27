import io
import sys
import threading
import unittest
import wave
from unittest.mock import patch

from desktop import BEAT_SECONDS, TONE_SHAPES, Desktop, alert_beat


class AlertTests(unittest.TestCase):
    def test_all_alerts_have_an_audible_beat_and_gap(self):
        for tone, (_, length) in TONE_SHAPES.items():
            for speed, seconds in BEAT_SECONDS.items():
                with self.subTest(tone=tone, speed=speed),                         wave.open(io.BytesIO(alert_beat(tone, 50, speed)), "rb") as clip:
                    self.assertAlmostEqual(clip.getnframes() / clip.getframerate(), max(seconds, length), places=3)
                    self.assertTrue(any(clip.readframes(int(length * clip.getframerate()))))

    def test_default_alert_is_three_quick_beeps(self):
        from model import DEFAULTS
        self.assertEqual((DEFAULTS["beeps"], DEFAULTS["beep_speed"]), (3, "Quick"))
        self.assertLessEqual(3 * BEAT_SECONDS["Quick"], 1.1)

    @unittest.skipUnless(sys.platform == "win32", "Requires Windows audio API")
    def test_preview_and_timer_play_the_chosen_beep_count(self):
        calls = []
        complete = threading.Event()

        def capture(data, _flags):
            calls.append(data)
            if len(calls) == 3 + 7:
                complete.set()

        desktop = Desktop(None, None, None, None, None, use_tray=False)
        with patch("winsound.PlaySound", capture):
            desktop.play_tone("Tap", 50)
            desktop.play_tone("Tap", 50, beeps=7, speed="Slow", preview=True)
            self.assertTrue(complete.wait(3))
        self.assertEqual(calls, [alert_beat("Tap", 50)] * 3 + [alert_beat("Tap", 50, "Slow")] * 7)
