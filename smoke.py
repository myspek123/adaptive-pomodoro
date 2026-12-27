"""Drive the native UI on an isolated profile."""

import sys
import time
from tkinter import ttk


def widgets(parent):
    for child in parent.winfo_children():
        yield child
        yield from widgets(child)


def contrast(foreground, background):
    def luminance(color):
        red, green, blue = (int(color[index:index + 2], 16) / 255 for index in (1, 3, 5))
        return sum(weight * (value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4)
                   for weight, value in zip((0.2126, 0.7152, 0.0722), (red, green, blue)))

    low, high = sorted((luminance(foreground), luminance(background)))
    return (high + 0.05) / (low + 0.05)


def check_sprint_contrast(app):
    controls = [widget for widget in widgets(app.body) if isinstance(widget, (ttk.Entry, ttk.Combobox))]
    assert len(controls) == 2
    labels = [w.cget("text") for w in widgets(app.body) if w.winfo_class() == "Label"]
    assert "Streak" in labels and not {"Today's target", "Weekly challenge"} & set(labels), labels
    for widget in controls:
        style = widget.winfo_class()
        state = ("focus", "readonly") if isinstance(widget, ttk.Combobox) else ("focus",)
        look = lambda option, flags=state: app.style.lookup(style, option, flags)
        field = look("fieldbackground")
        assert contrast(look("foreground"), field) >= 7
        assert contrast(look("bordercolor", ("!focus",)), field) >= 3
        assert contrast(look("selectforeground"), look("selectbackground")) >= 7
        if isinstance(widget, ttk.Combobox):
            assert contrast(look("arrowcolor"), look("background")) >= 7
            popup = app.root.tk.call("ttk::combobox::PopdownWindow", str(widget))
            cget = lambda option: app.root.tk.call(f"{popup}.f.l", "cget", option)
            assert contrast(cget("-foreground"), cget("-background")) >= 7
            assert contrast(cget("-selectforeground"), cget("-selectbackground")) >= 7


def run(app):
    root = app.root
    root.update()
    assert app.span == "Month" and app.timer.settings["earned_breaks"]
    app.timer.settings.update(focus=1, auto_break=False, warning=0, silent=True, earned_breaks=False)
    if sys.platform == "win32":
        assert app.desktop.tray and app.desktop.tray.available, app.notice.get()
        assert app.desktop.tray.notify("Notification integration test")
    header = root.winfo_children()[0]
    buttons = [widget.cget("text") for widget in header.winfo_children() if isinstance(widget, ttk.Button)]
    assert buttons == ["Timer", "History", "Calendar", "Insights", "Data", "Settings"], buttons
    timer_body = app.body
    if sys.platform == "win32":
        root.state("zoomed")
        root.update()
        assert root.state() == "zoomed" and app.body is timer_body
        root.state("normal")
        root.update()
        assert root.state() == "normal" and app.body is timer_body
    start = next(child for child in app.controls.winfo_children() if child.cget("text") == "START FOCUS")
    start.invoke()
    root.iconify()
    root.update()
    assert root.state() == "iconic", root.state()
    limit = time.monotonic() + 2.5
    while not app.data["sessions"] and time.monotonic() < limit:
        root.update()
        time.sleep(.025)
    assert app.data["sessions"][0]["status"] == "completed"
    assert app.notice.get() == "Focus complete"
    app.show()
    root.update()
    assert root.state() == "normal", root.state()
    app.command("START BREAK")
    app.command("SKIP BREAK")
    app.data["sessions"][0]["quality"] = 4
    app.data["plans"].append({"id": "test-block", "when": f"{app.day} 18:00", "category": "0",
                              "task": "Review", "duration": 1200, "repeat": "Weekly"})
    for theme, width in zip(("Midnight", "Charcoal", "Forest", "Slate"), (1020, 1280, 1366, 1536)):
        app.timer.settings["theme"] = theme
        root.geometry(f"{width}x740")
        for page in ("Timer", "History", "Calendar", "Insights", "Data", "Settings"):
            app.navigate(page)
            root.update()
            assert app.body.winfo_ismapped()
            if page == "Timer":
                check_sprint_contrast(app)
            if page == "Calendar":
                app.open_day(app.day)
                root.update()
                texts = [app.day_canvas.itemcget(i, "text") for i in app.day_canvas.find_all() if app.day_canvas.type(i) == "text"]
                assert texts and texts[0].startswith("07"), texts[:3]
                app.set_span("Week")
                root.update()
                assert app.day_canvas.winfo_ismapped()
                app.set_span("Month")
        save = next(widget for widget in widgets(app.body)
                    if isinstance(widget, ttk.Button) and widget.cget("text") == "Save settings")
        save.invoke()
        assert app.notice.get() == "Settings saved."
    assert app.style.lookup("TCombobox", "fieldbackground", ("readonly",)) == app.bg
    assert app.style.lookup("TCombobox", "foreground", ("readonly",)) == app.ink
    def section(name):
        item = next(item for item in widgets(app.body)
                    if isinstance(item, ttk.Radiobutton) and item.cget("text") == name)
        item.invoke()
        root.update()

    def control_for(name, kind):
        label = next(item for item in widgets(app.body)
                     if item.winfo_class() == "Label" and item.cget("text") == name and item.winfo_ismapped())
        return next(item for item in widgets(label.master.master) if isinstance(item, kind))

    def action(name):
        return next(item for item in widgets(app.body) if isinstance(item, ttk.Button) and item.cget("text") == name)

    section("Start & breaks")
    mandatory = control_for("Require the full break", ttk.Checkbutton)
    skip = control_for("Allow skipping breaks", ttk.Checkbutton)
    shorten = control_for("Allow shortening a break by one minute", ttk.Checkbutton)
    mandatory.invoke()
    assert skip.instate(("disabled",)) and shorten.instate(("disabled",))
    mandatory.invoke()
    assert not skip.instate(("disabled",))
    section("Alerts")
    start = control_for("Start sound", ttk.Combobox)
    end = control_for("End sound", ttk.Combobox)
    assert tuple(start.cget("values")) == tuple(end.cget("values")) == ("Chime", "Tap", "Pop", "Knock", "Bell")
    calls = []
    app.desktop.play_tone = lambda tone, volume, beeps, speed, **_: calls.append((tone, volume, beeps, speed))
    for dropdown, tone in ((start, "Pop"), (end, "Bell")):
        dropdown.set(tone)
        dropdown.event_generate("<<ComboboxSelected>>")
    count = control_for("Beeps per alert", ttk.Combobox)
    count.set("2")
    count.event_generate("<<ComboboxSelected>>")
    speed = control_for("Beep speed", ttk.Combobox)
    speed.set("Slow")
    speed.event_generate("<<ComboboxSelected>>")
    volume = control_for("Sound volume", ttk.Scale)
    volume.set(23)
    volume.event_generate("<ButtonRelease-1>", x=10, y=8)
    assert calls == [("Pop", 50, 3, "Quick"), ("Bell", 50, 3, "Quick"), ("Bell", 50, 2, "Quick"),
                     ("Bell", 50, 2, "Slow"), ("Bell", 23, 2, "Slow")], calls
    settings_controls = (ttk.Radiobutton, ttk.Combobox, ttk.Checkbutton, ttk.Scale, ttk.Entry, ttk.Button)
    assert all(item.bind("<Enter>") for item in widgets(app.body) if isinstance(item, settings_controls))
    assert app.timer.state["phase"] == "idle"
    section("Appearance")
    forest = control_for("Color theme", ttk.Combobox)
    forest.set("Forest")
    forest.event_generate("<<ComboboxSelected>>")
    root.update()
    assert app.timer.settings["theme"] == "Forest"
    assert app.bg == sys.modules[type(app).__module__].THEMES["Forest"][0]
    assert app.settings_section == "Appearance"
    section("Alerts")
    assert app.timer.settings["volume"] != 23 and round(control_for("Sound volume", ttk.Scale).get()) == 23
    section("Appearance")
    control_for("Color theme", ttk.Combobox).set("Midnight")
    action("Save settings").invoke()
    root.update()
    assert app.timer.settings["theme"] == "Midnight"
    assert (app.timer.settings["start_sound"], app.timer.settings["end_sound"], app.timer.settings["volume"]) == ("Pop", "Bell", 23)
    assert (app.timer.settings["beeps"], app.timer.settings["beep_speed"]) == (2, "Slow")
    assert app.settings_section == "Appearance"
    assert not any(isinstance(item, ttk.Button) and item.cget("text") == "Export sessions" for item in widgets(app.body))
    app.navigate("Data")
    root.update()
    exports = []
    app.export = exports.append
    action("Export sessions").invoke()
    action("Save backup").invoke()
    assert exports == ["csv", "json"]
    assert action("Choose backup").winfo_ismapped()
    calls.clear()
    app.desktop.sound_event("start", app.timer.settings | {"silent": False})
    app.desktop.notify("Timer complete", app.timer.settings | {"notifications": False, "silent": False})
    assert calls == [("Pop", 23, 2, "Slow"), ("Bell", 23, 2, "Slow")], calls
    shown = []
    if app.desktop.tray:
        app.desktop.tray.notify = shown.append
    app.timer.settings.update(countdown=0, earned_breaks=True)
    app.command("START FOCUS", shortcut=True)
    assert app.notice.get().startswith("Focus running."), app.notice.get()
    app.command("PAUSE", shortcut=True)
    assert app.notice.get().startswith("Focus paused."), app.notice.get()
    assert not app.desktop.tray or len(shown) == 2 and shown[1] == app.notice.get(), shown
    root.tk.call(root.protocol("WM_DELETE_WINDOW"))
    print("Native window controls, minimized timer, notification request and all views passed.")
