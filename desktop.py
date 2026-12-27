"""Optional operating-system integration for the desktop window."""

import ctypes
import io
import math
import queue
import shutil
import struct
import subprocess
import sys
import threading
import wave

from model import alert_preferences

TONE_SHAPES = {"Chime": (720, .40), "Tap": (460, .18), "Pop": (1020, .11),
               "Knock": (240, .24), "Bell": (910, .48)}
BEAT_SECONDS = {"Quick": .34, "Normal": .5, "Slow": .75}


def alert_beat(tone, volume, speed="Quick"):
    """Make one audible beep and the gap before the next beep."""
    data = io.BytesIO()
    rate = 16000
    frequency, length = TONE_SHAPES[tone]
    samples = int(rate * length)
    with wave.open(data, "wb") as stream:
        stream.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        stream.writeframes(b"".join(struct.pack("<h", int(
            volume * 130 * math.sin(2 * math.pi * frequency * i / rate)
            * min(1, i / 90) * (1 - i / samples) ** 2
        )) for i in range(samples)))
        stream.writeframes(b"\x00\x00" * (max(0, round(rate * BEAT_SECONDS[speed]) - samples)))
    return data.getvalue()


class Desktop:
    def __init__(self, root, open_window, actions, command, quit_app, use_tray=True):
        self.root = root
        self.tray = None
        self.sound_queue = None
        self.preview_revision = 0
        if sys.platform == "win32" and use_tray:
            self.tray = WindowsTray(root, open_window, actions, command, quit_app)

    def notify(self, message, config):
        if config["notifications"]:
            if self.tray:
                self.tray.notify(message)
            elif sys.platform == "darwin" and shutil.which("osascript"):
                subprocess.Popen(["osascript", "-e", "on run argv", "-e",
                                  'display notification (item 1 of argv) with title "Adaptive Pomodoro"',
                                  "-e", "end run", message])
            elif shutil.which("notify-send"):
                subprocess.Popen(["notify-send", "Adaptive Pomodoro", message])
        self.sound_event("end", config)

    def sound_event(self, event, config):
        if not config["silent"] and config["volume"]:
            self.play_tone(alert_preferences(config)[f"{event}_sound"], config["volume"],
                           beeps=config["beeps"], speed=config["beep_speed"])

    def play_tone(self, tone, volume, *, beeps=3, speed="Quick", preview=False):
        self.preview_revision += 1
        revision = self.preview_revision if preview else None
        if sys.platform != "win32":
            def bell():
                if revision is None or revision == self.preview_revision:
                    self.root.bell()

            for beat in range(beeps):
                self.root.after(round(beat * BEAT_SECONDS[speed] * 1000), bell)
            return
        import winsound
        if self.sound_queue is None:
            self.sound_queue = queue.SimpleQueue()

            def playback():
                while True:
                    clip, count, rev = self.sound_queue.get()
                    try:
                        for _ in range(count):
                            if rev is not None and rev != self.preview_revision:
                                break
                            winsound.PlaySound(clip, winsound.SND_MEMORY)
                    except RuntimeError as error:
                        print(f"Timer sound failed: {error}", file=sys.stderr)

            threading.Thread(target=playback, daemon=True).start()
        self.sound_queue.put((alert_beat(tone, volume, speed), beeps, revision))


if sys.platform == "win32":
    from ctypes import wintypes as W

    PTR = ctypes.c_ssize_t
    WINAPI = ctypes.WINFUNCTYPE(PTR, W.HWND, W.UINT, W.WPARAM, W.LPARAM)
    USER = ctypes.windll.user32
    SHELL = ctypes.windll.shell32
    KERNEL = ctypes.windll.kernel32

    class Notification(ctypes.Structure):
        _fields_ = [
            ("size", W.DWORD), ("window", W.HWND), ("id", W.UINT), ("flags", W.UINT),
            ("message", W.UINT), ("icon", W.HICON), ("tip", W.WCHAR * 128),
            ("state", W.DWORD), ("mask", W.DWORD), ("info", W.WCHAR * 256),
            ("timeout", W.UINT), ("title", W.WCHAR * 64), ("info_flags", W.DWORD),
            ("guid", ctypes.c_byte * 16), ("balloon_icon", W.HICON),
        ]

    class WindowClass(ctypes.Structure):
        _fields_ = [
            ("style", W.UINT), ("proc", WINAPI), ("extra", ctypes.c_int),
            ("window_extra", ctypes.c_int), ("instance", W.HINSTANCE), ("icon", W.HICON),
            ("cursor", W.HANDLE), ("background", W.HBRUSH), ("menu", W.LPCWSTR), ("name", W.LPCWSTR),
        ]

    def signature(lib, name, result, *args):
        fn = getattr(lib, name)
        fn.restype = result
        fn.argtypes = args
        return fn

    class WindowsTray:
        EVENT = 0x8001

        def __init__(self, root, show, actions, command, quit_app):
            self.root, self.show, self.actions, self.command, self.quit = root, show, actions, command, quit_app
            self.proc = WINAPI(self.message)
            self.default = signature(USER, "DefWindowProcW", PTR, W.HWND, W.UINT, W.WPARAM, W.LPARAM)
            self.send = signature(SHELL, "Shell_NotifyIconW", W.BOOL, W.DWORD, ctypes.POINTER(Notification))
            self.taskbar = signature(USER, "RegisterWindowMessageW", W.UINT, W.LPCWSTR)("TaskbarCreated")
            instance = signature(KERNEL, "GetModuleHandleW", W.HINSTANCE, W.LPCWSTR)(None)
            name = "AdaptivePomodoroTray"
            wc = WindowClass(proc=self.proc, instance=instance, name=name)
            if not signature(USER, "RegisterClassW", W.ATOM, ctypes.POINTER(WindowClass))(ctypes.byref(wc)):
                raise OSError("Windows could not register the tray window.")
            create = signature(USER, "CreateWindowExW", W.HWND, W.DWORD, W.LPCWSTR, W.LPCWSTR,
                               W.DWORD, *([ctypes.c_int] * 4), W.HWND, W.HMENU, W.HINSTANCE, W.LPVOID)
            self.hwnd = create(0, name, name, 0, 0, 0, 0, 0, None, None, instance, None)
            if not self.hwnd:
                raise OSError("Windows could not create the tray window.")
            icon = signature(USER, "LoadIconW", W.HICON, W.HINSTANCE, ctypes.c_void_p)(None, 32512)
            self.data = Notification(size=ctypes.sizeof(Notification), window=self.hwnd, id=1,
                                     flags=7, message=self.EVENT, icon=icon, tip="Adaptive Pomodoro")
            self.available = bool(self.send(0, ctypes.byref(self.data)))
            hotkey = signature(USER, "RegisterHotKey", W.BOOL, W.HWND, ctypes.c_int, W.UINT, W.UINT)
            self.shortcut = bool(hotkey(self.hwnd, 1, 0x4003, ord("P")))

        def message(self, hwnd, msg, wparam, lparam):
            if msg == self.taskbar and hasattr(self, "data"):
                self.data.flags = 7
                self.available = bool(self.send(0, ctypes.byref(self.data)))
            elif msg == 0x0312:
                actions = self.actions()
                if actions and actions[0] in ("START FOCUS", "PAUSE", "RESUME", "START BREAK"):
                    self.root.after_idle(lambda action=actions[0]: self.command(action, shortcut=True))
                else:
                    self.root.after_idle(self.show)
            elif msg == self.EVENT:
                if lparam in (0x0202, 0x0405):
                    self.root.after_idle(self.show)
                elif lparam == 0x0205:
                    self.root.after_idle(self.menu)
            return self.default(hwnd, msg, wparam, lparam)

        def menu(self):
            menu = signature(USER, "CreatePopupMenu", W.HMENU)()
            append = signature(USER, "AppendMenuW", W.BOOL, W.HMENU, W.UINT, ctypes.c_size_t, W.LPCWSTR)
            point = W.POINT()
            USER.GetCursorPos(ctypes.byref(point))
            signature(USER, "SetForegroundWindow", W.BOOL, W.HWND)(self.hwnd)
            options = ["Open Pomodoro", *self.actions(), "Quit Pomodoro"]
            for index, label in enumerate(options, 1):
                append(menu, 0, index, label)
            selected = signature(USER, "TrackPopupMenu", W.BOOL, W.HMENU, W.UINT, ctypes.c_int,
                                 ctypes.c_int, ctypes.c_int, W.HWND, W.LPVOID)(
                                     menu, 0x0102, point.x, point.y, 0, self.hwnd, None)
            signature(USER, "DestroyMenu", W.BOOL, W.HMENU)(menu)
            if selected == 1:
                self.show()
            elif selected == len(options):
                self.quit()
            elif selected:
                self.command(options[selected - 1])

        def notify(self, message):
            self.data.flags = 0x10
            self.data.title = "Adaptive Pomodoro"
            self.data.info = message
            self.data.info_flags = 0x10  # Silence the system sound. The app supplies its own.
            return bool(self.send(1, ctypes.byref(self.data)))

        def close(self):
            self.send(2, ctypes.byref(self.data))
            signature(USER, "DestroyWindow", W.BOOL, W.HWND)(self.hwnd)
