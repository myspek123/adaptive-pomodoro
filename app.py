"""Adaptive Pomodoro desktop interface."""

import argparse
import calendar
import math
import os
from pathlib import Path
import sqlite3
import sys
import time
import tkinter as tk
from datetime import date, datetime, timedelta
from tkinter import colorchooser, filedialog, messagebox, simpledialog, ttk
from tkinter import font as tkfont

from analysis import day_blocks, day_window, daily_totals, focus_text, local_day, occurrences, ranked, streaks, week_start
from backup import export_csv, export_json, read_backup
from desktop import Desktop
from model import ALERT_TONES, BEEP_SPEEDS, COLORS, Store, Timer, uid

THEMES = {
    "Midnight": ("#19192b", "#24243c", "#383956", "#f7f4ff", "#c5c2dd"),
    "Charcoal": ("#191816", "#24221f", "#34302b", "#f3ede4", "#bab0a4"),
    "Forest": ("#171e1a", "#222c25", "#354438", "#edf1e9", "#b4c3b4"),
    "Slate": ("#1a1e23", "#242b33", "#364453", "#edf1f7", "#b3bfce"),
}
FOCUS, BREAK, PAUSED = "#e3ae93", "#b2c7a0", "#e4c078"
FIELD_BORDER = "#858a9d"
SELECTION_INK = "#171822"
FONT = ("Segoe UI", 11)


class App:
    def __init__(self, root, store):
        self.root = root
        self.timer = Timer(store, self.notify, sound=self.timer_sound)
        self.page, self.span = "Timer", "Month"
        self.settings_section = "Timer"
        self.day = date.today()
        self.notice = tk.StringVar()
        self.task = tk.StringVar()
        self.category = tk.StringVar()
        self.status = tk.StringVar()
        self.digits = tk.StringVar()
        self.signature = None
        self.style = ttk.Style(root)
        self.style.theme_use("clam")
        self.root.title("Adaptive Pomodoro")
        self.root.geometry("1020x740")
        self.root.minsize(900, 540)
        try:
            self.desktop = Desktop(root, self.show, self.timer.actions, self.command, self.quit)
        except (OSError, sqlite3.Error) as error:
            self.notice.set(str(error))
            self.desktop = Desktop(root, self.show, self.timer.actions, self.command, self.quit, False)
        root.protocol("WM_DELETE_WINDOW", self.quit)
        root.bind("<Control-space>", lambda _: self.primary())
        root.bind("<Control-q>", lambda _: self.quit())
        self.render()
        self.pulse()

    @property
    def data(self):
        return self.timer.data

    def show(self):
        self.root.deiconify()
        self.root.lift()

    def quit(self):
        if self.desktop.tray:
            self.desktop.tray.close()
        self.timer.store.close()
        self.root.destroy()

    def notify(self, message, config):
        self.notice.set(message)
        self.desktop.notify(message, config)

    def timer_sound(self, event, config):
        self.desktop.sound_event(event, config)

    def colors(self):
        self.bg, self.panel, self.line, self.ink, self.muted = THEMES[self.timer.settings["theme"]]
        self.focus_color = "#c5ee89" if self.timer.settings["theme"] == "Midnight" else FOCUS
        self.break_color = "#acaeff" if self.timer.settings["theme"] == "Midnight" else BREAK
        self.root.configure(bg=self.bg)
        self.root.option_add("*Font", FONT)
        for name in ("TButton", "TEntry", "TCombobox", "TCheckbutton", "TRadiobutton"):
            self.style.configure(name, background=self.panel, fieldbackground=self.panel,
                                 foreground=self.ink, bordercolor=self.line, lightcolor=self.line,
                                 darkcolor=self.line, insertcolor=self.ink, padding=7)
            self.style.map(name, background=[("active", self.line)], foreground=[("disabled", self.muted)])
        self.style.configure("TCombobox", arrowcolor=self.ink, arrowsize=17)
        for name in ("TEntry", "TCombobox"):
            self.style.configure(name, background=self.panel, fieldbackground=self.bg,
                                 foreground=self.ink, insertcolor=self.ink, padding=8, font=FONT,
                                 bordercolor=FIELD_BORDER, lightcolor=FIELD_BORDER, darkcolor=FIELD_BORDER,
                                 selectbackground=self.focus_color, selectforeground=SELECTION_INK)
            self.style.map(name,
                           fieldbackground=[("disabled", self.panel), ("readonly", self.bg), ("!disabled", self.bg)],
                           foreground=[("disabled", self.muted), ("!disabled", self.ink)],
                           bordercolor=[("focus", self.focus_color), ("!focus", FIELD_BORDER)],
                           lightcolor=[("focus", self.focus_color), ("!focus", FIELD_BORDER)],
                           darkcolor=[("focus", self.focus_color), ("!focus", FIELD_BORDER)],
                           selectbackground=[("!disabled", self.focus_color)],
                           selectforeground=[("!disabled", SELECTION_INK)])
        self.style.map("TCombobox", arrowcolor=[("disabled", self.muted), ("!disabled", self.ink)])
        for name in ("TCheckbutton", "TRadiobutton"):
            self.style.map(name, indicatorbackground=[("disabled", self.bg),
                                                       ("selected", self.focus_color),
                                                       ("!selected", self.panel)],
                           indicatorforeground=[("selected", "#211915")])
        self.root.option_add("*TCombobox*Listbox.background", self.bg)
        self.root.option_add("*TCombobox*Listbox.foreground", self.ink)
        self.root.option_add("*TCombobox*Listbox.selectBackground", self.focus_color)
        self.root.option_add("*TCombobox*Listbox.selectForeground", SELECTION_INK)
        self.root.option_add("*TCombobox*Listbox.font", FONT)
        self.style.configure("Settings.TRadiobutton", padding=(12, 9), indicatormargin=(0, 0, 8, 0))
        self.style.map("Settings.TRadiobutton", background=[("selected", self.line), ("active", self.line)])
        self.style.configure("Accent.TButton", foreground="#211915", background=self.focus_color)
        self.style.map("Accent.TButton", background=[("active", self.focus_color), ("pressed", self.focus_color)])
        self.style.configure("Horizontal.TProgressbar", background=self.focus_color, troughcolor=self.line)

    def label(self, parent, text="", *, size=11, color=None, bg=None, variable=None, bold=False):
        return tk.Label(parent, text=text, textvariable=variable, background=bg or self.bg,
                        foreground=color or self.ink, font=("Segoe UI", size, "bold" if bold else "normal"),
                        anchor="w", justify="left")

    def button(self, parent, text, command, accent=False):
        return ttk.Button(parent, text=text, command=command, style="Accent.TButton" if accent else "TButton")

    def tooltip(self, widget, text):
        state = {"job": None, "popup": None}

        def show():
            state["job"] = None
            tip = tk.Toplevel(widget)
            tip.wm_overrideredirect(True)
            label = self.label(tip, text, bg=self.line)
            label.configure(wraplength=330)
            label.pack(ipadx=9, ipady=6)
            tip.update_idletasks()
            x = max(0, min(widget.winfo_rootx(), tip.winfo_screenwidth() - tip.winfo_reqwidth() - 10))
            y = widget.winfo_rooty() + widget.winfo_height() + 5
            if y + tip.winfo_reqheight() > tip.winfo_screenheight() - 30:
                y = widget.winfo_rooty() - tip.winfo_reqheight() - 5
            tip.wm_geometry(f"+{x}+{max(0, y)}")
            state["popup"] = tip

        def hide(_event):
            if state["job"] is not None:
                widget.after_cancel(state["job"])
                state["job"] = None
            if state["popup"] is not None:
                state["popup"].destroy()
                state["popup"] = None

        def schedule(event):
            hide(event)
            state["job"] = widget.after(550, show)

        for event in ("<Enter>", "<FocusIn>"):
            widget.bind(event, schedule, add="+")
        for event in ("<Leave>", "<FocusOut>", "<ButtonPress>", "<Destroy>"):
            widget.bind(event, hide, add="+")

    def render(self):
        self.colors()
        for child in self.root.winfo_children():
            if not isinstance(child, tk.Toplevel):
                child.destroy()
        header = tk.Frame(self.root, bg=self.bg)
        header.pack(fill="x", padx=20, pady=(14, 8))
        for name in ("Timer", "History", "Calendar", "Insights", "Data", "Settings"):
            self.button(header, name, lambda p=name: self.navigate(p), name == self.page).pack(side="left", padx=2)

        footer = self.label(self.root, variable=self.notice, color=self.muted)
        footer.pack(side="bottom", fill="x", padx=20, pady=(4, 10))
        self.body = tk.Frame(self.root, bg=self.bg)
        self.body.pack(fill="both", expand=True, padx=20, pady=(5, 0))
        self.signature = None
        if self.page == "Timer":
            self.timer_view()
            self.paint_timer()
        else:
            getattr(self, self.page.lower() + "_view")()

    def navigate(self, page):
        self.page = page
        self.render()

    def heading(self, text):
        self.label(self.body, text, size=23, bold=True).pack(anchor="w", pady=(1, 12))

    def scroll(self, parent):
        shell = tk.Frame(parent, bg=self.bg)
        shell.pack(fill="both", expand=True)
        canvas = tk.Canvas(shell, background=self.bg, highlightthickness=0)
        bar = ttk.Scrollbar(shell, orient="vertical", command=canvas.yview)
        canvas.configure(yscrollcommand=bar.set)
        bar.pack(side="right", fill="y")
        canvas.pack(side="left", fill="both", expand=True)
        frame = tk.Frame(canvas, bg=self.bg)
        window = canvas.create_window((0, 0), window=frame, anchor="nw")
        frame.bind("<Configure>", lambda _: canvas.configure(scrollregion=canvas.bbox("all")))
        canvas.bind("<Configure>", lambda event: canvas.itemconfigure(window, width=event.width))
        def wheel(event):
            canvas.yview_scroll(-1 if event.delta > 0 else 1, "units")
        def bind_tree(widget):
            widget.bind("<MouseWheel>", wheel, add="+")
            for child in widget.winfo_children():
                bind_tree(child)
        frame.after_idle(lambda: bind_tree(frame) if frame.winfo_exists() else None)
        return frame

    def category_choices(self):
        return {"Uncategorized": "", **{
            r["name"]: r["id"] for r in self.data["categories"]
        }}

    def category_choice(self, key):
        return next((name for name, value in self.category_choices().items() if value == key), "Uncategorized")

    def category_row(self, key):
        return next((r for r in self.data["categories"] if r["id"] == key),
                    {"name": "Uncategorized", "color": self.muted})

    def timer_view(self):
        work = tk.Frame(self.body, bg=self.panel, highlightthickness=1, highlightbackground=self.line)
        work.pack(side="left", fill="both", expand=True)
        side = tk.Frame(self.body, bg=self.bg, width=265)
        side.pack(side="right", fill="y", padx=(18, 0))
        self.label(side, "Set up your sprint", size=15, bold=True).pack(fill="x", pady=(10, 7))
        self.label(side, "What are you working on?").pack(fill="x")
        ttk.Entry(side, textvariable=self.task, width=23, font=FONT).pack(fill="x", pady=(2, 12))
        self.label(side, "Category").pack(fill="x")
        if self.category.get() not in self.category_choices():
            self.category.set("Uncategorized")
        ttk.Combobox(side, state="readonly", textvariable=self.category,
                     values=list(self.category_choices()), width=21, font=FONT).pack(fill="x", pady=(2, 16))
        self.streak(side)
        upcoming = sorted((p for p in occurrences(self.data, date.today(), date.today() + timedelta(days=7))
                           if p["start"] >= time.time() and not p["done"]), key=lambda p: p["start"])
        if upcoming:
            plan = upcoming[0]
            self.label(side, "Next planned block", size=15, bold=True).pack(fill="x", pady=(14, 4))
            self.label(side, (plan["task"] or "Focus block")[:27]).pack(fill="x")
            self.label(side, datetime.fromtimestamp(plan["start"]).strftime("%a %d %b, %H:%M"),
                       color=self.muted).pack(fill="x")
        shortcut = "Ctrl+Alt+P from any app" if self.desktop.tray and self.desktop.tray.shortcut else "Ctrl+Space in this window"
        self.label(side, shortcut, color=self.muted).pack(side="bottom", fill="x", pady=9)
        inner = tk.Frame(work, bg=self.panel)
        inner.place(relx=.5, rely=.47, anchor="center", relwidth=.96)
        self.state_label = self.label(inner, variable=self.status, size=15, bg=self.panel, bold=True)
        self.state_label.pack()
        self.clock_label = tk.Label(inner, textvariable=self.digits, background=self.panel, foreground=self.ink,
                                    font=("Consolas", 76))
        self.clock_label.pack(pady=(0, 7))
        self.timer_progress = ttk.Progressbar(inner, length=235, maximum=100)
        self.timer_progress.pack(pady=(0, 12))
        self.earned_label = self.label(inner, bg=self.panel, color=self.muted)
        self.earned_label.pack(pady=(0, 8))
        self.controls = tk.Frame(inner, bg=self.panel)
        self.controls.pack()
        self.session_label = self.label(inner, bg=self.panel, color=self.muted)
        self.session_label.pack(pady=(9, 0))

    def streak(self, parent):
        totals = daily_totals(self.data["sessions"])
        today = date.today()
        goal = self.timer.settings["daily"] * 60
        current, longest = streaks(totals, self.data["rests"], goal, today)
        done = totals.get(today, 0)
        self.label(parent, "Streak", size=15, bold=True).pack(fill="x", pady=(10, 2))
        self.label(parent, f"{current} day" + ("" if current == 1 else "s"), size=26, bold=True,
                   color=self.focus_color if current else self.ink).pack(fill="x")
        self.label(parent, f"Today  {focus_text(done)} of {focus_text(goal)}").pack(fill="x", pady=(6, 0))
        ttk.Progressbar(parent, maximum=goal, value=min(done, goal)).pack(fill="x", pady=(5, 5))
        if today.isoformat() in self.data["rests"]:
            status, color = "Rest day. The streak is kept.", self.muted
        elif done >= goal:
            status, color = "Today counts.", self.focus_color
        else:
            status, color = f"{focus_text(goal - done)} left today to keep the streak.", self.muted
        self.label(parent, status, color=color).pack(fill="x")
        self.label(parent, f"Longest  {longest} day" + ("" if longest == 1 else "s"), color=self.muted).pack(fill="x", pady=(4, 0))

    def paint_timer(self):
        s = self.timer.state
        phase = s["phase"]
        kind = s.get("kind", "focus")
        name = {"focus": "Focus", "short": "Short break", "long": "Long break"}[kind]
        label = {"idle": "Ready to focus", "ready": f"{name} ready", "countdown": f"{name} starts in",
                 "running": name, "paused": "Focus paused"}[phase]
        stopwatch = kind == "focus" and s.get("config", self.timer.settings).get("earned_breaks")
        seconds = (int(self.timer.elapsed()) if stopwatch and phase != "countdown" else
                   math.ceil(self.timer.remaining()))
        minutes, seconds_part = divmod(seconds, 60)
        self.digits.set(f"{minutes:02d}:{seconds_part:02d}")
        if self.timer.settings["earned_breaks"]:
            short = self.timer.earned_seconds("short")
            long = self.timer.earned_seconds("long")
            self.earned_label.configure(text=f"Break available   Short {short // 60}:{short % 60:02d}   Long {long // 60}:{long % 60:02d}")
        planned = s.get("planned", self.timer.settings["focus"]) + s.get("extensions", 0)
        self.timer_progress["value"] = 0 if stopwatch or phase in ("idle", "ready", "countdown") else (
            100 * max(0, planned - seconds) / planned)
        actions = self.timer.actions()
        signature = (label, tuple(actions), s.get("id"), self.timer.data["count"])
        if signature == self.signature:
            return
        self.signature = signature
        color = PAUSED if phase == "paused" else self.focus_color if kind == "focus" else self.break_color
        self.status.set(label)
        self.state_label.configure(fg=color)
        self.clock_label.configure(fg=color)
        for child in self.controls.winfo_children():
            child.destroy()
        for index, action in enumerate(actions):
            columns = 2 if self.timer.settings["earned_breaks"] else 4
            self.button(self.controls, action, lambda a=action: self.command(a), index == 0).grid(
                row=index // columns, column=index % columns, padx=3, pady=2, sticky="ew")
        self.session_label.configure(text=s.get("details", {}).get("task", "")[:55])

    def primary(self):
        actions = self.timer.actions()
        if actions and actions[0] in ("START FOCUS", "PAUSE", "RESUME", "START BREAK"):
            self.command(actions[0])

    def command(self, action, detail=None, shortcut=False):
        base = {"task": self.task.get().strip(), "category": self.category_choices().get(self.category.get(), "")}
        try:
            old_count = len(self.data["sessions"])
            if not self.timer.command(action, base if detail is None else detail):
                self.notice.set("That action is unavailable in the current timer state.")
            elif shortcut:
                self.announce_shortcut()
            if len(self.data["sessions"]) != old_count:
                self.render()
            elif self.page == "Timer":
                self.paint_timer()
        except (OSError, sqlite3.Error) as error:
            self.notice.set(str(error))

    def announce_shortcut(self):
        """Confirm a Ctrl+Alt+P press, which usually happens while another app is in front."""
        s = self.timer.state
        phase, kind = s["phase"], s.get("kind", "focus")
        if phase == "countdown":
            seconds = math.ceil(self.timer.remaining())
            message = f"Focus starts in {seconds} seconds." if kind == "focus" else f"Break starts in {seconds} seconds."
        elif kind == "focus":
            minutes, seconds = divmod(int(self.timer.elapsed()), 60)
            worked = f"{minutes:02d}:{seconds:02d}"
            stopwatch = s.get("config", self.timer.settings).get("earned_breaks")
            if not stopwatch:
                minutes, seconds = divmod(math.ceil(self.timer.remaining()), 60)
            clock = f"{minutes:02d}:{seconds:02d}"
            message = {"paused": f"Focus paused. {worked} worked so far.",
                       "running": f"Focus running. {worked} worked so far." if stopwatch
                       else f"Focus running. {clock} left."}.get(phase, "Ready to focus.")
        else:
            minutes, seconds = divmod(math.ceil(self.timer.remaining()), 60)
            message = f"Break running. {minutes:02d}:{seconds:02d} left."
        self.notice.set(message)
        if self.desktop.tray:
            self.desktop.tray.notify(message)

    def pulse(self):
        try:
            previous = len(self.data["sessions"])
            self.timer.tick()
            if len(self.data["sessions"]) != previous:
                self.render()
            elif self.page == "Timer":
                self.paint_timer()
            today = date.today()
            reminder = self.timer.settings["reminder"]
            if reminder and datetime.now().hour == reminder and self.data["reminder_day"] != today.isoformat():
                self.data["reminder_day"] = today.isoformat()
                self.timer.save()
                totals = daily_totals(self.data["sessions"])
                if (today.isoformat() not in self.data["rests"] and
                        totals.get(today, 0) < self.timer.settings["daily"] * 60):
                    self.notify("Your streak goal for today is not reached yet.", self.timer.settings)
        except Exception as error:
            self.notice.set(f"Timer error: {error}")
        self.root.after(200, self.pulse)

    def dialog(self, title, specs, submit, remove=None):
        dialog = tk.Toplevel(self.root)
        dialog.title(title)
        dialog.configure(bg=self.bg)
        dialog.transient(self.root)
        dialog.grab_set()
        outer = tk.Frame(dialog, bg=self.bg, padx=18, pady=16)
        outer.pack(fill="both", expand=True)
        self.label(outer, title, size=18, bold=True).grid(row=0, columnspan=2, sticky="w", pady=(0, 10))
        fields = {}
        for index, (key, label, initial, choices) in enumerate(specs, 1):
            self.label(outer, label).grid(row=index, column=0, sticky="w", padx=(0, 10), pady=3)
            value = tk.StringVar(value=initial)
            fields[key] = value
            widget = (ttk.Combobox(outer, textvariable=value, values=choices, state="readonly", width=33)
                      if choices else ttk.Entry(outer, textvariable=value, width=36))
            widget.grid(row=index, column=1, sticky="ew", pady=3)
        def save():
            try:
                submit({key: value.get() for key, value in fields.items()})
            except (ValueError, KeyError, TypeError) as error:
                messagebox.showerror(title, str(error), parent=dialog)
                return
            dialog.destroy()
            self.render()
        def delete():
            if messagebox.askyesno(title, "Delete this record?", default="no", parent=dialog):
                remove()
                dialog.destroy()
                self.render()
        bottom = tk.Frame(outer, bg=self.bg)
        bottom.grid(row=len(specs) + 1, columnspan=2, sticky="ew", pady=(12, 0))
        self.button(bottom, "Save", save, True).pack(side="right")
        self.button(bottom, "Cancel", dialog.destroy).pack(side="right", padx=5)
        if remove:
            self.button(bottom, "Delete", delete).pack(side="left")
        dialog.bind("<Escape>", lambda _: dialog.destroy())

    def history_view(self):
        self.heading("Session history")
        body = self.scroll(self.body)
        rows = sorted(self.data["sessions"], key=lambda r: r["start"], reverse=True)
        if not rows:
            self.label(body, "Your completed and ended focus sessions will appear here.", color=self.muted).pack(anchor="w")
        for row in rows:
            self.session_card(body, row)

    def session_card(self, parent, row):
        card = tk.Frame(parent, bg=self.panel, padx=12, pady=7)
        card.pack(fill="x", pady=(0, 5))
        info = tk.Frame(card, bg=self.panel)
        info.pack(side="left", fill="x", expand=True)
        category = self.category_row(row["category"])
        start = datetime.fromtimestamp(row["start"])
        end = datetime.fromtimestamp(row["end"])
        end_text = end.strftime("%H:%M") if start.date() == end.date() else end.strftime("%d %b %H:%M")
        self.label(info, (row["task"] or "Untitled focus")[:65], bg=self.panel, bold=True).pack(anchor="w")
        self.label(info, f'{start:%d %b %Y}  ·  {category["name"]}  ·  {row["status"].capitalize()}',
                   bg=self.panel, color=category["color"]).pack(anchor="w")
        self.label(info, f'{start:%H:%M} to {end_text}   |   {focus_text(row["actual"])} focused'
                   f'   |   {len(row["pauses"])} pauses   |   {focus_text(row["break_seconds"])} break',
                   bg=self.panel, color=self.muted).pack(anchor="w")
        self.button(card, "Edit", lambda: self.edit_session(row)).pack(side="right")

    def edit_session(self, row):
        categories = self.category_choices()
        fmt = "%Y-%m-%d %H:%M:%S"
        specs = [
            ("task", "Task", row["task"], None),
            ("category", "Category", self.category_choice(row["category"]), list(categories)),
            ("start", "Started (local time)", datetime.fromtimestamp(row["start"]).strftime(fmt), None),
            ("end", "Ended (local time)", datetime.fromtimestamp(row["end"]).strftime(fmt), None),
            ("planned", "Planned seconds", round(row["planned"]), None),
            ("actual", "Focused seconds", round(row["actual"]), None),
            ("break_seconds", "Break seconds", round(row["break_seconds"]), None),
            ("status", "Status", row["status"], ["completed", "ended"]),
            ("quality", "Focus quality", str(row["quality"] or "Unrated"), ["Unrated", "1", "2", "3", "4", "5"]),
            ("notes", "Notes", row["notes"], None),
        ]
        def save(fields):
            for key in ("start", "end"):
                displayed = datetime.fromtimestamp(row[key]).strftime(fmt)
                fields[key] = row[key] if fields[key] == displayed else datetime.fromisoformat(fields[key]).timestamp()
            for key in ("planned", "actual", "break_seconds"):
                fields[key] = int(fields[key])
                if fields[key] < 0:
                    raise ValueError("Durations must be positive or zero.")
            shift = fields["start"] - row["start"]
            pauses = [[a + shift, b + shift] for a, b in row["pauses"]]
            if (not 0 <= fields["start"] <= fields["end"] < 4102444800 or
                    fields["actual"] > math.ceil(fields["end"] - fields["start"]) or
                    any(b > fields["end"] for _, b in pauses)):
                raise ValueError("Check that the timestamps contain the focus and pause time.")
            fields.update(category=categories[fields["category"]], pauses=pauses,
                          quality=None if fields["quality"] == "Unrated" else int(fields["quality"]))
            row.update(fields)
            self.timer.save()
        def remove():
            self.data["sessions"].remove(row)
            self.timer.save()
        self.dialog("Edit session", specs, save, remove)

    def calendar_view(self):
        self.heading("Focus calendar")
        controls = tk.Frame(self.body, bg=self.bg)
        controls.pack(fill="x", pady=(0, 8))
        for span in ("Day", "Week", "Month"):
            self.button(controls, span, lambda value=span: self.set_span(value),
                        self.span == span).pack(side="left", padx=(0, 4))
        current = {"Day": "Today", "Week": "This week", "Month": "This month"}[self.span]
        for title, offset in (("Previous", -1), (current, 0), ("Next", 1)):
            self.button(controls, title, lambda value=offset: self.move_date(value)).pack(side="left", padx=2)
        self.button(controls, "+ Schedule", lambda: self.edit_plan()).pack(side="right")
        if self.span == "Day":
            rest = self.day.isoformat() in self.data["rests"]
            self.button(controls, "Remove rest day" if rest else "Mark rest day",
                        self.toggle_rest).pack(side="right", padx=(0, 6))
        if self.span in ("Day", "Week"):
            first = week_start(self.day) if self.span == "Week" else self.day
            self.timeline([first + timedelta(days=n) for n in range(7 if self.span == "Week" else 1)])
            return
        frame = self.scroll(self.body)
        first = self.day
        width = 1
        count = 1
        if self.span == "Week":
            first, count, width = week_start(self.day), 7, 7
        elif self.span == "Month":
            first, count, width = self.day.replace(day=1), calendar.monthrange(self.day.year, self.day.month)[1], 7
        last = first + timedelta(days=count - 1)
        title = first.strftime("%B %Y") if self.span == "Month" else first.strftime("%a, %d %b %Y")
        if self.span == "Week":
            title += last.strftime(" to %a, %d %b %Y")
        self.label(frame, title, size=16, bold=True).pack(anchor="w", pady=(2, 8))
        grid = tk.Frame(frame, bg=self.bg)
        grid.pack(fill="x", pady=(0, 12))
        totals = daily_totals(self.data["sessions"])
        plans = sorted(occurrences(self.data, first, last), key=lambda plan: plan["start"])
        for column in range(width):
            grid.columnconfigure(column, weight=1, uniform="day")
            if width > 1:
                self.label(grid, calendar.day_abbr[column], color=self.muted).grid(row=0, column=column, padx=2, sticky="w")
        for offset in range(count):
            day = first + timedelta(days=offset)
            index = offset + (first.weekday() if self.span == "Month" else 0)
            seconds = totals.get(day, 0)
            mark = "Rest" if day.isoformat() in self.data["rests"] else ""
            scheduled = sum(local_day(p["start"]) == day for p in plans)
            intensity = min(1, seconds / (self.timer.settings["daily"] * 60))
            intensity = (0.25 + .75 * intensity) if seconds else 0
            start_rgb = tuple(int(self.panel[n:n + 2], 16) for n in (1, 3, 5))
            color = "#" + "".join(f"{round(low + (high - low) * intensity):02x}"
                                  for low, high in zip(start_rgb, (103, 70, 53)))
            outline = self.focus_color if day == date.today() else color
            tile = tk.Frame(grid, bg=color, padx=7, pady=5, cursor="hand2",
                            highlightthickness=2, highlightbackground=outline, highlightcolor=outline)
            tile.grid(row=index // width + 1, column=index % width, sticky="nsew", padx=2, pady=2)
            top = tk.Frame(tile, bg=color)
            top.pack(fill="x")
            self.label(top, str(day.day), size=15, bold=True, bg=color).pack(side="left")
            if mark:
                self.label(top, mark, size=9, color=self.muted, bg=color).pack(side="right")
            self.label(tile, focus_text(seconds) if seconds else "No focus", size=10,
                       color=self.ink if seconds else self.muted, bg=color).pack(anchor="w")
            if scheduled:
                self.label(tile, f"{scheduled} planned", size=9, color=self.muted, bg=color).pack(anchor="w")
            for part in (tile, top, *top.winfo_children(), *tile.winfo_children()):
                part.bind("<Button-1>", lambda _, value=day: self.open_day(value))
        self.label(frame, "Planned blocks", size=15, bold=True).pack(anchor="w", pady=(4, 5))
        if not plans:
            self.label(frame, "No focus blocks scheduled.", color=self.muted).pack(anchor="w")
        for plan in plans:
            self.plan_card(frame, plan)
        self.label(frame, "Time by activity", size=15, bold=True).pack(anchor="w", pady=(12, 4))
        activities = {}
        for row in self.data["sessions"]:
            seconds = sum(value for day, value in daily_totals([row]).items() if first <= day <= last)
            if seconds:
                key = (row["task"] or "Untitled focus", row["category"])
                activities[key] = activities.get(key, 0) + seconds
        if not activities:
            self.label(frame, "No focus time in this view.", color=self.muted).pack(anchor="w")
        for (task, category), seconds in sorted(activities.items(), key=lambda item: (-item[1], item[0])):
            entry = tk.Frame(frame, bg=self.panel, padx=10, pady=5)
            entry.pack(fill="x", pady=2)
            cat = self.category_row(category)
            self.label(entry, f'{task[:55]}  ·  {cat["name"]}', color=cat["color"], bg=self.panel).pack(side="left")
            self.label(entry, focus_text(seconds), bg=self.panel, bold=True).pack(side="right")
        self.label(frame, "Recorded sessions", size=15, bold=True).pack(anchor="w", pady=(12, 4))
        rows = [r for r in self.data["sessions"] if first <= local_day(r["start"]) <= last]
        if not rows:
            self.label(frame, "No focus sessions recorded.", color=self.muted).pack(anchor="w")
        for row in sorted(rows, key=lambda r: r["start"], reverse=True):
            self.session_card(frame, row)

    def timeline(self, days):
        """Google Calendar style columns. Busy hours get room; empty hours fold into thin bands."""
        windows = [day_window(day) for day in days]
        blocks = [day_blocks(self.data["sessions"], day) for day in days]
        plans = [[p for p in occurrences(self.data, day, day) if begin <= p["start"] < finish]
                 for day, (begin, finish) in zip(days, windows)]
        totals = {kind: sum(b["end"] - b["start"] for day in blocks for b in day if b["kind"] == kind)
                  for kind in ("focus", "pause", "break")}
        top = tk.Frame(self.body, bg=self.bg)
        top.pack(fill="x", pady=(2, 6))
        if len(days) == 1:
            title = f"{days[0]:%a, %d %b %Y}"
        else:
            title = f"{days[0]:%d %b} to {days[-1]:%d %b %Y}"
        self.label(top, title, size=16, bold=True).pack(side="left")
        legend = tk.Frame(top, bg=self.bg)
        legend.pack(side="right")
        swatch = FOCUS
        for text, fill, outline in ((f"Focus {focus_text(totals['focus'])}", swatch, swatch),
                                    (f"Paused {focus_text(totals['pause'])}", self.shade(swatch, .65), swatch),
                                    (f"Break {focus_text(totals['break'])}", self.bg, self.break_color)):
            box = tk.Canvas(legend, width=14, height=14, bg=self.bg, highlightthickness=0)
            box.create_rectangle(1, 1, 13, 13, fill=fill, outline=outline, width=2)
            box.pack(side="left", padx=(14, 5))
            self.label(legend, text).pack(side="left")
        canvas = tk.Canvas(self.body, background=self.bg, highlightthickness=0)
        canvas.pack(fill="both", expand=True, pady=(0, 4))
        self.day_canvas = canvas
        canvas.bind("<Configure>", lambda _: self.draw_timeline(canvas, days, windows, blocks, plans))

    def shade(self, color, amount=.5):
        """Mix a color toward the background, used for pauses inside a focus block."""
        pairs = zip((int(color[n:n + 2], 16) for n in (1, 3, 5)), (int(self.bg[n:n + 2], 16) for n in (1, 3, 5)))
        return "#" + "".join(f"{round(a + (b - a) * amount):02x}" for a, b in pairs)

    def draw_timeline(self, canvas, days, windows, blocks, plans):
        canvas.delete("all")
        width, height = canvas.winfo_width(), canvas.winfo_height()
        gutter, header = 104, (30 if len(days) > 1 else 0)
        font = tkfont.Font(family="Segoe UI", size=11)
        bold = tkfont.Font(family="Segoe UI", size=11, weight="bold")
        busy = set()
        for (begin, _), day_blocks_, day_plans in zip(windows, blocks, plans):
            spans = [(b["start"], b["end"]) for b in day_blocks_]
            spans += [(p["start"], p["start"] + p["duration"]) for p in day_plans]
            for start, end in spans:
                busy.update(range(int((start - begin) // 3600), int((end - begin - 1) // 3600) + 1))
        busy = {hour for hour in busy if 0 <= hour < 24} or set(range(24))
        # Rows: an hour with activity, or a run of empty hours folded into one band.
        rows = []
        for hour in range(24):
            if hour in busy:
                rows.append([hour, hour + 1, True])
            elif rows and not rows[-1][2]:
                rows[-1][1] = hour + 1
            else:
                rows.append([hour, hour + 1, False])
        band = 24
        free = height - header - band * sum(not r[2] for r in rows)
        hour_h = min(150, max(22, free / max(1, sum(r[2] for r in rows))))
        y = header
        for row in rows:
            row.append(y)
            y += hour_h if row[2] else band

        def y_of(offset):
            hours = offset / 3600
            for first, last, active, top in rows:
                if first <= hours <= last:
                    size = hour_h if active else band
                    return top + size * (hours - first) / (last - first)
            return y

        column = (width - gutter - 6) / len(days)
        label_of = {}
        for index, day in enumerate(days):
            x0 = gutter + index * column
            if header:
                today = day == date.today()
                tag = f"head{index}"
                canvas.create_text(x0 + column / 2, header / 2, text=f"{day:%a %d}", tags=tag,
                                   font=bold if today else font, fill=self.focus_color if today else self.ink)
                canvas.tag_bind(tag, "<Button-1>", lambda _, value=day: self.open_day(value))
            canvas.create_line(x0, header, x0, y, fill=self.line)
        for first, last, active, top in rows:
            start = datetime.fromtimestamp(windows[0][0] + first * 3600)
            if active:
                canvas.create_line(gutter, top, width - 6, top, fill=self.line)
                canvas.create_text(gutter - 8, top + 2, text=f"{start:%H}:00", anchor="ne",
                                   fill=self.muted, font=font)
            else:
                canvas.create_rectangle(gutter, top + 2, width - 6, top + band - 2, fill=self.panel, outline="")
                end = datetime.fromtimestamp(windows[0][0] + last * 3600)
                canvas.create_text(gutter - 8, top + band / 2, text=f"{start:%H:%M}–{end:%H:%M}", anchor="e",
                                   fill=self.muted, font=font)

        def fit(text, room, face=font):
            if face.measure(text) <= room:
                return text
            while text and face.measure(text + "…") > room:
                text = text[:-1]
            return text + "…" if text else ""

        def write(x, top, room_w, room_h, lines):
            used = 0
            for face, text in lines:
                used += face.metrics("linespace")
                if used > room_h + 1:
                    break
                text = fit(text, room_w)
                if text:
                    canvas.create_text(x, top, text=text, anchor="nw", font=face, fill=SELECTION_INK)
                top += face.metrics("linespace")

        clickable = []
        line = font.metrics("linespace") + 2
        for index, ((begin, _), day_blocks_, day_plans) in enumerate(zip(windows, blocks, plans)):
            x0 = gutter + index * column + 3
            x1 = gutter + (index + 1) * column - 3
            for plan in day_plans:
                color = self.category_row(plan["category"])["color"]
                top, bottom = y_of(plan["start"] - begin), y_of(plan["start"] + plan["duration"] - begin)
                canvas.create_rectangle(x0, top, x1, bottom, outline=color, dash=(4, 3), width=2)
                canvas.create_text(x0 + 6, top + 3, anchor="nw", fill=color, font=font,
                                   text=fit(f"Planned · {plan['task'] or 'Focus block'}", x1 - x0 - 12))
            sessions = {}
            for block in day_blocks_:
                kind, row = block["kind"], block["row"]
                color = self.category_row(row["category"])["color"]
                top, bottom = y_of(block["start"] - begin), y_of(block["end"] - begin)
                bottom = max(bottom, top + (line if kind == "break" else 3))
                when = (f"{datetime.fromtimestamp(block['start']):%H:%M}"
                        f"–{datetime.fromtimestamp(block['end']):%H:%M}")
                length = focus_text(block["end"] - block["start"])
                if kind == "break":
                    item = canvas.create_rectangle(x0 + 10, top + 1, x1, bottom - 1, fill=self.bg,
                                                   outline=self.break_color, width=2)
                    canvas.create_text(x0 + 18, (top + bottom) / 2, anchor="w", font=font, fill=self.break_color,
                                       text=fit(f"Break {length}  {when}", x1 - x0 - 30))
                    clickable.append((item, row, f"Break  ·  {when}  ·  {length}"))
                    continue
                if kind == "pause":
                    # Pauses mark the block's left edge so they never cross the session text.
                    whole = canvas.create_rectangle(x0, top, x1, bottom, fill=color, outline=color)
                    clickable.append((whole, row, None))
                    item = canvas.create_rectangle(x0, top, x0 + 7, bottom, fill=self.shade(color, .65), outline="")
                    if row["id"] in sessions:
                        sessions[row["id"]][3] += block["end"] - block["start"]
                    clickable.append((item, row, f"Paused  ·  {when}  ·  {length}"))
                    continue
                item = canvas.create_rectangle(x0, top, x1, bottom, fill=color, outline=color, width=1)
                sessions.setdefault(row["id"], [row, top, bottom, 0])
                sessions[row["id"]][2] = bottom
                clickable.append((item, row, None))
            for row, top, bottom, paused in sessions.values():
                category = self.category_row(row["category"])["name"]
                span = (f"{datetime.fromtimestamp(row['start']):%H:%M}"
                        f"–{datetime.fromtimestamp(row['end']):%H:%M}")
                title = row["task"] or "Untitled focus"
                detail = f"{span}  ·  {focus_text(row['actual'])}"
                if paused:
                    detail += f"  ·  paused {focus_text(paused)}"
                room = bottom - top - 4
                if room >= 2 * bold.metrics("linespace"):
                    write(x0 + 12, top + 2, x1 - x0 - 18, room, ((bold, title), (font, detail), (font, category)))
                else:
                    write(x0 + 12, top + 1, x1 - x0 - 18, room + 3, ((font, f"{span[:5]}  {title}"),))
                label_of[row["id"]] = f"{title}  ·  {span}  ·  {focus_text(row['actual'])} focused  ·  {category}"

        def target(event):
            for item, row, text in reversed(clickable):
                x0, y0, x1, y1 = canvas.coords(item)
                if x0 <= event.x <= x1 and y0 <= event.y <= y1:
                    return row, text or label_of.get(row["id"], "")
            return None, ""

        def hover(event):
            row, text = target(event)
            canvas.configure(cursor="hand2" if row or event.y > header else "")
            if row:
                self.notice.set(text)

        def click(event):
            row, _ = target(event)
            if row:
                self.edit_session(row)
                return
            index = int((event.x - gutter) // column)
            if event.x < gutter or not 0 <= index < len(days) or event.y < header:
                if header and 0 <= index < len(days) and event.y < header:
                    self.open_day(days[index])
                return
            offset = next(((first + (event.y - top) / hour_h) * 3600 for first, last, active, top in rows
                           if active and top <= event.y <= top + hour_h),
                          next((first * 3600 for first, last, active, top in rows
                                if not active and top <= event.y <= top + band), None))
            if offset is None:
                return
            moment = datetime.fromtimestamp(windows[index][0] + offset // 900 * 900)
            self.edit_plan(when=f"{moment:%Y-%m-%d %H:%M}")

        canvas.bind("<Motion>", hover)
        canvas.bind("<Button-1>", click)
        now = time.time()
        for index, (begin, finish) in enumerate(windows):
            if begin <= now < finish:
                line_y = y_of(now - begin)
                x0 = gutter + index * column
                canvas.create_line(x0, line_y, x0 + column, line_y, fill=self.focus_color, width=2)
                canvas.create_oval(x0 - 4, line_y - 4, x0 + 4, line_y + 4, fill=self.focus_color, outline="")

    def move_date(self, direction):
        if direction == 0:
            self.day = date.today()
        elif self.span == "Month":
            index = self.day.year * 12 + self.day.month - 1 + direction
            self.day = date(index // 12, index % 12 + 1, 1)
        else:
            self.day += timedelta(days=direction * (7 if self.span == "Week" else 1))
        self.render()

    def set_span(self, span):
        self.span = span
        self.render()

    def open_day(self, day):
        self.day = day
        self.set_span("Day")

    def toggle_rest(self):
        value = self.day.isoformat()
        if value in self.data["rests"]:
            self.data["rests"].remove(value)
        else:
            self.data["rests"].append(value)
        self.timer.save()
        self.render()

    def plan_card(self, parent, plan):
        card = tk.Frame(parent, bg=self.panel, padx=12, pady=7)
        card.pack(fill="x", pady=(0, 5))
        cat = self.category_row(plan["category"])
        when = datetime.fromtimestamp(plan["start"])
        missed = plan["start"] + plan["duration"] < time.time()
        rest = local_day(plan["start"]).isoformat() in self.data["rests"]
        status = "Completed" if plan["done"] else "Rest day" if rest else "Missed" if missed else "Planned"
        detail = f'{when:%H:%M}   |   {focus_text(plan["duration"])} planned   |   {cat["name"]}   |   {status}'
        stack = tk.Frame(card, bg=self.panel)
        stack.pack(side="left")
        self.label(stack, (plan["task"] or "Focus block")[:65], bg=self.panel, bold=True).pack(anchor="w")
        self.label(stack, when.strftime("%a %d %b %Y"), bg=self.panel, color=self.muted).pack(anchor="w")
        self.label(stack, detail, bg=self.panel, color=cat["color"]).pack(anchor="w")
        source = next(p for p in self.data["plans"] if p["id"] == plan["id"])
        self.button(card, "Edit series" if plan["repeat"] != "Once" else "Edit",
                    lambda: self.edit_plan(source)).pack(side="right")
        if not plan["done"]:
            self.button(card, "START FOCUS", lambda: self.start_plan(plan)).pack(side="right", padx=5)

    def start_plan(self, plan):
        if self.timer.state["phase"] != "idle":
            self.notice.set("Finish the current timer before starting a planned block.")
            return
        self.task.set(plan["task"])
        self.category.set(self.category_choice(plan["category"]))
        self.command("START FOCUS", {key: plan[key] for key in ("task", "category", "duration")} | {"plan": plan["key"]})
        self.navigate("Timer")

    def edit_plan(self, plan=None, when=None):
        categories = self.category_choices()
        plan = plan or {"when": when or self.day.isoformat() + " 09:00", "task": "", "category": "",
                        "duration": self.timer.settings["focus"], "repeat": "Once"}
        existing = "id" in plan
        fields = [
            ("task", "Task", plan["task"], None),
            ("category", "Category", self.category_choice(plan["category"]), list(categories)),
            ("when", "Local date and time", plan["when"], None),
            ("duration", "Focus duration (seconds)", plan["duration"], None),
            ("repeat", "Repeat", plan["repeat"], ["Once", "Daily", "Weekdays", "Weekly"]),
        ]
        def save(values):
            when = datetime.fromisoformat(values["when"])
            if when.tzinfo or not 1970 <= when.year <= 2099 or ":" not in values["when"]:
                raise ValueError("Enter local date and time as YYYY-MM-DD HH:MM.")
            duration = int(values["duration"])
            if not 1 <= duration <= 359999:
                raise ValueError("Enter a duration between 1 and 359999 seconds.")
            plan.update(values | {"when": when.isoformat(sep=" ", timespec="minutes"),
                                  "duration": duration, "category": categories[values["category"]]})
            if not existing:
                plan["id"] = uid()
                self.data["plans"].append(plan)
            self.timer.save()
        def remove():
            self.data["plans"].remove(plan)
            self.timer.save()
        self.dialog("Edit focus block" if existing else "Schedule focus block", fields, save, remove if existing else None)

    def insights_view(self):
        self.heading("Productivity insights")
        content = self.scroll(self.body)
        rows = self.data["sessions"]
        totals = daily_totals(rows)
        today = date.today()
        week = week_start(today)
        goal = self.timer.settings["daily"]
        weekly = self.timer.settings["weekly"]
        total = sum(v for d, v in totals.items() if week <= d <= today)
        previous = sum(v for d, v in totals.items() if week - timedelta(days=7) <= d < week)
        current, longest = streaks(totals, self.data["rests"], goal * 60, today)
        series_origin = min((datetime.fromisoformat(p["when"]).date() for p in self.data["plans"]), default=today)
        plans = [p for p in occurrences(self.data, max(week, series_origin), today)
                 if p["done"] or p["start"] + p["duration"] < time.time()
                 and local_day(p["start"]).isoformat() not in self.data["rests"]]
        completed = sum(p["done"] for p in plans)
        self.metric(content, "Focus goals",
                    f'Today  {focus_text(totals.get(today, 0))} / {goal} min'
                    f'     This week  {focus_text(total)} / {weekly} min'
                    f'     Last week  {focus_text(previous)}')
        self.metric(content, "Consistency",
                    f'Current streak  {current} days     Longest  {longest} days'
                    f'     Highest day  {focus_text(max(totals.values(), default=0))}')
        self.metric(content, "Weekly commitments",
                    f'{completed / len(plans):.0%} completed ({completed}/{len(plans)})  ·  '
                    f'{len(plans) - completed} missed' if plans else "No completed or due commitments this week.")
        if total >= weekly * 60:
            self.label(content, "Weekly target achieved.", color=BREAK).pack(anchor="w", pady=4)
        if rows:
            pauses = sum(len(row["pauses"]) for row in rows)
            self.metric(content, "Interruptions", f'{pauses / len(rows):.1f} pauses per session ({len(rows)} sessions)')
        self.label(content, "Focus quality patterns", size=16, bold=True).pack(anchor="w", pady=(8, 4))
        self.label(content, "Average self-rating out of 5. Each group needs at least 3 rated sessions.",
                   color=self.muted).pack(anchor="w", pady=(0, 7))
        paired = []
        prior = None
        for row in sorted(rows, key=lambda r: r["start"]):
            if prior and 0 <= row["start"] - prior["end"] <= 3600 and prior["break_status"] in ("completed", "skipped"):
                paired.append(row | {"prior_break": prior["break_seconds"]})
            prior = row
        groups = (
            ("Start hour", rows, lambda r: datetime.fromtimestamp(r["start"]).strftime("%H:00")),
            ("Weekday", rows, lambda r: datetime.fromtimestamp(r["start"]).strftime("%A")),
            ("Planned duration", rows, lambda r: f'{int(r["planned"]) // 600 * 10}–{int(r["planned"]) // 600 * 10 + 9} min'),
            ("Previous break", paired, lambda r: ("Skipped / 0 min" if not r["prior_break"] else
                                                  "Under 5 min" if r["prior_break"] < 300 else
                                                  "5–9 min" if r["prior_break"] < 600 else "10+ min")),
            ("Work category", rows, lambda r: self.category_row(r["category"])["name"]),
        )
        for label, sample, classify in groups:
            results = ranked(sample, classify)
            self.metric(content, label, "  ·  ".join(f"{name} {score:.1f} (n={n})" for name, score, n in results[:4])
                        if results else "More ratings needed.")
        combined = ranked(rows, lambda r: datetime.fromtimestamp(r["start"]).strftime("%w %H:00"))
        if combined:
            day_of_week, hour = combined[0][0].split()
            candidate = today + timedelta(days=(int(day_of_week) - (today.weekday() + 1) % 7) % 7)
            while (datetime.fromisoformat(f"{candidate} {hour}") <= datetime.now()
                   or candidate.isoformat() in self.data["rests"]
                   or any(abs(p["start"] - datetime.fromisoformat(f"{candidate} {hour}").timestamp()) < max(
                       p["duration"], self.timer.settings["focus"]) for p in occurrences(self.data, candidate, candidate))):
                candidate += timedelta(days=7)
            self.metric(content, "Suggested focus block", f'{candidate:%A %d %b} at {hour}  ·  '
                        f'{combined[0][1]:.1f}/5 across {combined[0][2]} rated sessions')
            self.button(content, "+ Schedule suggested block",
                        lambda: self.edit_plan(when=f"{candidate} {hour}")).pack(anchor="w", pady=5)

    def metric(self, parent, title, value):
        row = tk.Frame(parent, bg=self.panel, padx=12, pady=7)
        row.pack(fill="x", pady=(0, 5))
        self.label(row, title, bg=self.panel, bold=True).pack(anchor="w")
        self.label(row, value, bg=self.panel, color=self.muted).pack(anchor="w")

    def settings_view(self):
        self.heading("Settings")
        shell = tk.Frame(self.body, bg=self.bg)
        shell.pack(fill="both", expand=True)
        sidebar = tk.Frame(shell, bg=self.panel, padx=8, pady=8)
        sidebar.pack(side="left", fill="y")
        view = tk.Frame(shell, bg=self.bg)
        view.pack(side="left", fill="both", expand=True, padx=(18, 0))
        settings = self.timer.settings
        values = {}
        limits = {}
        duration_keys = ("focus", "short", "long")
        pages = {}
        section = tk.StringVar(value=self.settings_section)
        hints = {
            "focus": "How long a focus session runs. Enter minutes and seconds, such as 20:00.",
            "short": "Length of the break between focus sessions. Enter minutes and seconds, such as 5:00.",
            "long": "Length of the break after several focus sessions. Enter minutes and seconds, such as 15:00.",
            "cycle": "How many completed focus sessions earn a long break. Ending one early doesn't count.",
            "countdown": "Seconds between pressing Start and the timer beginning. Set 0 to start immediately.",
            "earned_breaks": "Focus counts up until you pause, end it, or take an earned break. Turn off to use fixed timers.",
            "short_work": "Minutes of focus needed to earn the short break on the right. Shorter amounts are earned proportionally.",
            "short_earn": "Minutes of short break earned for the focus minutes on the left.",
            "long_work": "Minutes of focus needed to earn the long break on the right. Shorter amounts are earned proportionally.",
            "long_earn": "Minutes of long break earned for the focus minutes on the left.",
            "auto_break": "Starts a break as soon as focus ends. With the stopwatch, END FOCUS starts your earned short break. When off, you start the break yourself.",
            "auto_focus": "Starts the next focus session when a break runs out or is skipped. Ending a stopwatch break early waits for you.",
            "mandatory": "Turns off Skip Break and Shorten Break. You still choose when to start it if auto-start is off.",
            "skip": "Lets you go straight to focus without taking the break. Unavailable when full breaks are required.",
            "shorten": "Lets you subtract one minute from a running break. Unavailable when full breaks are required.",
            "extend": "Shows a button to add one minute to a running break.",
            "extend_focus": "Shows a button to add five minutes to a running or paused focus session.",
            "start_sound": "Plays when focus or a break begins. Selecting a sound plays the full alert.",
            "end_sound": "Plays when a timer ends and waits for you, and for enabled warnings and reminders. Automatic handoffs use the start sound.",
            "volume": "Controls both beeps. Release the slider or use the arrow keys to hear the last beep you selected. 0% is silent.",
            "beeps": "How many times the sound repeats in each alert. Selecting a number plays the alert.",
            "beep_speed": "Time between beeps. Quick takes about 1 second for 3 beeps, Slow about 2 seconds. Selecting a speed plays the alert.",
            "silent": "Mutes automatic timer sounds. Selecting a beep still lets you hear it at the chosen volume.",
            "notifications": "Shows Windows pop-ups when time runs out and for enabled warnings and goal reminders. Sounds have a separate mute control.",
            "warning": "Sends an alert this many seconds before focus or a break ends. Set 0 to turn it off.",
            "theme": "Changes the app's colors as soon as you pick one.",
            "daily": "Focus time needed each day to keep your streak. Enter hours and minutes, such as 1:30. Missing a day resets the streak to 0; rest days don't count against it.",
            "weekly": "Minutes of focus you want to log each week. The week starts Monday.",
            "reminder": "The hour to remind you if today's goal is unfinished. Use 0 for off or 18 for 6 p.m.",
        }

        def open_section():
            for page in pages.values():
                page.pack_forget()
            self.settings_section = section.get()
            pages[self.settings_section].pack(fill="both", expand=True)

        for name, description in (
            ("Timer", "Set how long focus and breaks last."),
            ("Start & breaks", "Choose when timers start and which timer controls are available."),
            ("Alerts", "Choose start and end beeps, volume and Windows notifications."),
            ("Appearance", "Change the app's colors or keep it above other windows."),
            ("Goals", "Set the daily streak goal, weekly goal and reminder."),
        ):
            item = ttk.Radiobutton(sidebar, text=name, style="Settings.TRadiobutton", variable=section,
                                   value=name, command=open_section, width=15)
            item.pack(fill="x", pady=2)
            self.tooltip(item, description)
            page = tk.Frame(view, bg=self.bg)
            self.label(page, name, size=17, bold=True).pack(anchor="w", pady=(3, 10))
            pages[name] = page

        def row(parent, title, detail=""):
            group = tk.Frame(parent, bg=self.panel, padx=13, pady=9)
            group.pack(fill="x", pady=(0, 3))
            text = tk.Frame(group, bg=self.panel)
            text.pack(side="left", fill="x", expand=True)
            self.label(text, title, bg=self.panel, bold=True).pack(anchor="w")
            if detail:
                description = self.label(text, detail, bg=self.panel, color=self.muted)
                description.configure(wraplength=365)
                description.pack(anchor="w", pady=(2, 0))
            controls = tk.Frame(group, bg=self.panel)
            controls.pack(side="right", padx=(8, 0))
            return controls

        def number(parent, key, title, low, high, detail=""):
            control = row(parent, title, detail)
            current = settings[key]
            if key in duration_keys or key == "daily":
                current = f"{current // 60}:{current % 60:02d}"
            values[key] = tk.StringVar(value=current)
            limits[key] = (title, low, high)
            entry = ttk.Entry(control, textvariable=values[key], width=11, font=FONT)
            entry.pack(side="right")
            self.tooltip(entry, hints[key])

        def choice(parent, key, title, detail, options):
            control = row(parent, title, detail)
            variable = tk.StringVar(value=settings[key])
            values[key] = variable
            menu = ttk.Combobox(control, state="readonly", textvariable=variable,
                                values=options, width=13, font=FONT)
            menu.pack(side="right")
            self.tooltip(menu, hints[key])
            return menu

        def toggle(parent, key, title, detail=""):
            control = row(parent, title, detail)
            variable = tk.BooleanVar(value=settings[key])
            values[key] = variable
            box = ttk.Checkbutton(control, variable=variable, text="On" if variable.get() else "Off", width=4)
            variable.trace_add("write", lambda *_: box.configure(text="On" if variable.get() else "Off"))
            box.pack(side="right")
            self.tooltip(box, hints[key])
            return box

        timer, starts, alerts, appearance, goals = (self.scroll(page) for page in pages.values())
        toggle(timer, "earned_breaks", "Stopwatch with earned breaks", "Count up during focus and choose when to take a break.")
        for kind, title in (("short", "Short break earned"), ("long", "Long break earned")):
            control = row(timer, title)
            for key, text in ((f"{kind}_earn", "min break"), (f"{kind}_work", "min focus, allow")):
                self.label(control, text, bg=self.panel).pack(side="right", padx=(5, 8))
                values[key] = tk.StringVar(value=settings[key])
                limits[key] = (f"{title.split()[0]} break {'focus' if key.endswith('work') else 'break'} minutes", 1, 600)
                entry = ttk.Entry(control, textvariable=values[key], width=4, font=FONT, justify="center")
                entry.pack(side="right")
                self.tooltip(entry, hints[key])
            self.label(control, "For every", bg=self.panel).pack(side="right", padx=(0, 5))
        for key, title in zip(duration_keys, ("Focus length", "Short break", "Long break")):
            number(timer, key, title, 1, 359999, "Minutes and seconds, for example 20:00." if key == "focus" else "")
        number(timer, "cycle", "Focus sessions before a long break", 1, 99)
        number(timer, "countdown", "Countdown before starting", 0, 3600, "Seconds. Use 0 to start right away.")

        toggle(starts, "auto_break", "Start the break after focus",
               "When focus ends, the break timer starts automatically.")
        toggle(starts, "auto_focus", "Start the next focus session after a break",
               "When a break ends or you skip it, the next focus timer starts automatically.")
        toggle(starts, "mandatory", "Require the full break", "Turns off skipping and shortening breaks.")
        skip = toggle(starts, "skip", "Allow skipping breaks")
        shorten = toggle(starts, "shorten", "Allow shortening a break by one minute")
        toggle(starts, "extend", "Allow adding one minute to a break")
        toggle(starts, "extend_focus", "Allow adding five minutes to focus")

        def sync_break_options(*_):
            state = "disabled" if values["mandatory"].get() else "!disabled"
            skip.state((state,))
            shorten.state((state,))

        values["mandatory"].trace_add("write", sync_break_options)
        sync_break_options()

        level = tk.DoubleVar(value=settings["volume"])
        values["volume"] = level
        limits["volume"] = ("Sound volume", 0, 100)
        last_sound = tk.StringVar(value=settings["end_sound"])

        def listen(tone):
            last_sound.set(tone)
            volume = round(level.get())
            if volume:
                self.desktop.play_tone(tone, volume, beeps=int(values["beeps"].get()),
                                       speed=values["beep_speed"].get(), preview=True)
            else:
                self.notice.set("Volume is 0%. Raise it to hear the beep.")

        for key, title, detail in (
            ("start_sound", "Start sound", "When focus or a break begins."),
            ("end_sound", "End sound", "When a timer ends and the app waits."),
        ):
            menu = choice(alerts, key, title, detail, ALERT_TONES)
            menu.bind("<<ComboboxSelected>>", lambda event: listen(event.widget.get()), add="+")

        for key, title, detail, options in (
            ("beeps", "Beeps per alert", "How many times the sound repeats.", tuple(range(1, 11))),
            ("beep_speed", "Beep speed", "Time between beeps.", BEEP_SPEEDS),
        ):
            menu = choice(alerts, key, title, detail, options)
            menu.bind("<<ComboboxSelected>>", lambda _: listen(last_sound.get()), add="+")
        limits["beeps"] = ("Beeps per alert", 1, 10)

        volume_control = row(alerts, "Sound volume", "Release the slider to hear the selected beep.")
        percent = tk.StringVar(value=f'{settings["volume"]}%')
        self.label(volume_control, variable=percent, bg=self.panel).pack(side="right", padx=(7, 0))
        slider = ttk.Scale(volume_control, from_=0, to=100, variable=level, length=120,
                           command=lambda value: percent.set(f"{round(float(value))}%"))
        slider.pack(side="right")
        self.tooltip(slider, hints["volume"])
        slider.bind("<ButtonRelease-1>", lambda _: listen(last_sound.get()), add="+")
        for key in ("Left", "Right", "Up", "Down", "Home", "End"):
            slider.bind(f"<KeyRelease-{key}>", lambda _: listen(last_sound.get()), add="+")

        toggle(alerts, "silent", "Mute timer sounds", "Quiet during sessions. Sound choices still play when selected.")
        toggle(alerts, "notifications", "Show Windows pop-ups",
               "Messages appear when time runs out and for enabled warnings or reminders.")
        number(alerts, "warning", "Advance warning", 0, 3600, "Seconds before the timer ends. Use 0 for no warning.")

        theme = choice(appearance, "theme", "Color theme", "", tuple(THEMES))

        def apply_theme(_event):
            # Repainting rebuilds this screen, so carry over edits that are not saved yet.
            self.settings_draft = {key: variable.get() for key, variable in values.items() if key != "theme"}
            settings["theme"] = theme.get()
            self.timer.save()
            self.render()

        theme.bind("<<ComboboxSelected>>", apply_theme, add="+")
        pin = tk.BooleanVar(value=bool(self.root.attributes("-topmost")))
        pin_control = row(appearance, "Keep window on top")
        pin_button = ttk.Checkbutton(pin_control, variable=pin, text="On" if pin.get() else "Off", width=4)

        def set_pin():
            self.root.attributes("-topmost", pin.get())
            pin_button.configure(text="On" if pin.get() else "Off")

        pin_button.configure(command=set_pin)
        pin_button.pack(side="right")
        self.tooltip(pin_button, "Keeps Pomodoro in front of other apps until you turn it off or close the window.")

        number(goals, "daily", "Daily streak goal", 1, 1440, "Hours and minutes, for example 1:30.")
        number(goals, "weekly", "Weekly focus goal", 1, 10080, "Minutes of focus per week.")
        number(goals, "reminder", "Daily goal reminder", 0, 23,
               "Hour of the day. Use 18 for 6 p.m. or 0 to turn it off.")

        def selected(keys):
            result = {}
            for key in keys:
                value = values[key].get()
                if key in limits:
                    title, low, high = limits[key]
                    try:
                        if key in duration_keys:
                            minutes, seconds = map(int, value.split(":"))
                            if minutes < 0 or not 0 <= seconds < 60:
                                raise ValueError()
                            value = minutes * 60 + seconds
                        elif key == "daily":
                            hours, minutes = map(int, value.split(":"))
                            if hours < 0 or not 0 <= minutes < 60:
                                raise ValueError()
                            value = hours * 60 + minutes
                        elif key == "volume":
                            value = round(value)
                        else:
                            value = int(value)
                    except ValueError:
                        format_hint = (" as minutes:seconds, for example 20:00" if key in duration_keys else
                                       " as hours:minutes, for example 1:30" if key == "daily" else " as a whole number")
                        raise ValueError(f"Enter {title.lower()}{format_hint}.") from None
                    if not low <= value <= high:
                        hint = ("must be greater than 00:00 and at most 5999:59" if key in duration_keys else
                                "must be between 0:01 and 24:00" if key == "daily" else f"must be between {low} and {high}")
                        raise ValueError(f"{title} {hint}.")
                result[key] = value
            return result

        def save():
            try:
                proposed = selected(values)
            except ValueError as error:
                messagebox.showerror("Check settings", str(error), parent=self.root)
                return
            settings.update(proposed)
            self.timer.save()
            self.notice.set("Settings saved.")
            self.render()

        footer = tk.Frame(view, bg=self.bg)
        footer.pack(side="bottom", fill="x", pady=(8, 0))
        apply = self.button(footer, "Save settings", save, True)
        apply.pack(side="right")
        self.tooltip(apply, "Saves changes from all sections. An interval already running keeps its original settings.")
        for key, value in getattr(self, "settings_draft", {}).items():
            values[key].set(value)
        self.settings_draft = {}
        percent.set(f"{round(level.get())}%")
        open_section()

    def data_view(self):
        self.heading("Data")
        content = self.scroll(self.body)
        for title, detail, label, action in (
            ("Session spreadsheet", "Save your recorded focus sessions as a CSV spreadsheet.",
             "Export sessions", lambda: self.export("csv")),
            ("Backup", "Save your sessions, schedule and settings in one JSON file.",
             "Save backup", lambda: self.export("json")),
            ("Restore a backup", "Replace the current journal with a previously saved backup.",
             "Choose backup", self.restore),
        ):
            line = tk.Frame(content, bg=self.panel, padx=14, pady=10)
            line.pack(fill="x", pady=(0, 5))
            self.button(line, label, action).pack(side="right")
            self.label(line, title, bg=self.panel, bold=True).pack(anchor="w")
            self.label(line, detail, bg=self.panel, color=self.muted).pack(anchor="w", pady=(2, 0))
        header = tk.Frame(content, bg=self.bg)
        header.pack(fill="x", pady=(16, 5))
        self.label(header, "Categories", size=16, bold=True).pack(side="left")
        self.button(header, "+ Category", self.edit_category).pack(side="right")
        for category in self.data["categories"]:
            line = tk.Frame(content, bg=self.panel, padx=14, pady=5)
            line.pack(fill="x", pady=2)
            self.label(line, category["name"], bg=self.panel, color=category["color"], bold=True).pack(side="left")
            self.button(line, "Delete", lambda item=category: self.delete_category(item)).pack(side="right")
            self.button(line, "Edit", lambda item=category: self.edit_category(item)).pack(side="right", padx=5)

    def delete_category(self, row):
        used = sum(item.get("category") == row["id"] for group in ("sessions", "plans")
                   for item in self.data[group])
        active = self.timer.state.get("details", {}).get("category") == row["id"]
        if used or active:
            self.notice.set(f'Category is in use by {used} saved records and {int(active)} active timer.')
            return
        if messagebox.askyesno("Delete category", f'Delete the unused category “{row["name"]}”?',
                               default="no", parent=self.root):
            self.data["categories"].remove(row)
            self.timer.save()
            self.render()

    def edit_category(self, row=None):
        row = row or {"name": "", "color": COLORS[len(self.data["categories"]) % len(COLORS)]}
        name = simpledialog.askstring("Category", "Category name", initialvalue=row["name"], parent=self.root)
        if name is None or not name.strip():
            return
        if name.strip().casefold() == "uncategorized" or any(
                c is not row and c["name"].casefold() == name.strip().casefold() for c in self.data["categories"]):
            self.notice.set("This category name already exists.")
            return
        color = colorchooser.askcolor(color=row["color"], title="Category color", parent=self.root)[1]
        if "id" not in row:
            row["id"] = uid()
            self.data["categories"].append(row)
        row.update(name=name.strip(), color=color or row["color"])
        self.timer.save()
        self.render()

    def export(self, kind):
        target = filedialog.asksaveasfilename(parent=self.root, defaultextension=f".{kind}",
                                               initialfile=f"pomodoro-{date.today()}.{kind}")
        if target:
            try:
                if kind == "json":
                    export_json(target, self.data)
                else:
                    export_csv(target, self.data["sessions"], self.data["categories"])
                self.notice.set(f"{kind.upper()} export saved.")
            except (OSError, ValueError) as error:
                messagebox.showerror("Export failed", str(error), parent=self.root)

    def restore(self):
        if self.timer.state["phase"] != "idle":
            self.notice.set("Finish the current focus and break before restoring a backup.")
            return
        target = filedialog.askopenfilename(parent=self.root, filetypes=[("JSON backup", "*.json")])
        if not target:
            return
        try:
            replacement = read_backup(Path(target))
            old = len(self.data["sessions"])
            new = len(replacement["sessions"])
            if not messagebox.askyesno("Restore backup", f"Replace the current journal ({old} sessions) with "
                                       f"this backup ({new} sessions)? A recovery copy will be saved.",
                                       default="no", parent=self.root):
                return
            db_path = Path(self.timer.store.db.execute("PRAGMA database_list").fetchone()[2])
            recovery = db_path.with_name(f"before-restore-{uid()[:10]}.json")
            export_json(recovery, self.data)
            self.timer.store.save(replacement)
            self.timer.data = replacement
            self.notice.set(f"Backup restored. Recovery copy: {recovery.name}")
            self.render()
        except (ValueError, KeyError, TypeError, AttributeError, OSError, sqlite3.Error) as error:
            messagebox.showerror("Restore failed", str(error), parent=self.root)


def main():
    parser = argparse.ArgumentParser(description="Adaptive Pomodoro")
    parser.add_argument("--data-dir", type=Path, help="Use a separate local profile")
    parser.add_argument("--smoke", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--smoke-report", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    if sys.platform == "win32":
        default = Path(os.environ["LOCALAPPDATA"]) / "AdaptivePomodoro"
    elif sys.platform == "darwin":
        default = Path.home() / "Library" / "Application Support" / "AdaptivePomodoro"
    else:
        default = Path(os.getenv("XDG_DATA_HOME", Path.home() / ".local" / "share")) / "adaptive-pomodoro"
    directory = (args.data_dir or default).resolve()
    if args.smoke and (not args.data_dir or directory == default.resolve()):
        parser.error("--smoke requires a separate --data-dir")
    if any("noagent" in part.casefold().replace("_", "").replace("-", "").replace(" ", "")
           for part in directory.parts):
        parser.error("Choose an unprotected profile folder.")
    root = tk.Tk()
    try:
        directory.mkdir(parents=True, exist_ok=True)
        app = App(root, Store(directory / "journal.sqlite3"))
    except Exception as error:
        if args.smoke:
            raise
        messagebox.showerror("Adaptive Pomodoro", str(error), parent=root)
        root.destroy()
        return
    if args.smoke:
        import smoke
        try:
            smoke.run(app)
        except Exception:
            if args.smoke_report:
                import traceback
                args.smoke_report.write_text(traceback.format_exc(), encoding="utf-8")
            raise
        if args.smoke_report:
            args.smoke_report.write_text("Native smoke passed.\n", encoding="utf-8")
        return
    root.mainloop()


if __name__ == "__main__":
    main()
