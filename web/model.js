// Deadline-based timer. A port of the desktop model.py; the saved data format is the same,
// so a desktop backup restores here and a web backup restores on the desktop.
import { partsOf } from "./analysis.js";

export function uid() {
  return crypto.randomUUID().replaceAll("-", "");
}

export const COLORS = ["#d5a187", "#a9bc98", "#92b5c8", "#c5a6c8", "#d4b674"];
export const ALERT_TONES = ["Chime", "Tap", "Pop", "Knock", "Bell"];
export const BEEP_SPEEDS = ["Quick", "Normal", "Slow"];
export const CATEGORIES = ["Homework", "Exam prep", "Reading", "Creative projects", "Life admin"];
export const DEFAULTS = {
  focus: 1200, short: 300, long: 900, cycle: 3, countdown: 0, warning: 30,
  auto_focus: false, auto_break: false, mandatory: false, skip: true, shorten: true,
  extend: true, extend_focus: true, start_sound: "Tap", end_sound: "Chime", volume: 50, silent: false,
  beeps: 3, beep_speed: "Quick",
  notifications: true, theme: "Paper", daily: 30, weekly: 120, reminder: 19,
  mission: "Show up 3 days", earned_breaks: true,
  short_work: 25, short_earn: 5, long_work: 30, long_earn: 10, keep_awake: true, long_after: 60, sleep_from: 2, sleep_to: 7,
};

export function alertPreferences(settings) {
  let legacy = settings.sound ?? "Chime";
  if (Array.isArray(legacy)) legacy = legacy[0] ?? "Chime";
  return { start_sound: settings.start_sound ?? "Tap", end_sound: settings.end_sound ?? legacy };
}

export function breakPreferences(settings) {
  // Older profiles stored one work-to-break ratio instead of two minute values.
  const result = {};
  for (const [kind, earn] of [["short", 5], ["long", 10]]) {
    if (!(`${kind}_work` in settings) && `${kind}_ratio` in settings) {
      result[`${kind}_work`] = Math.max(1, Math.round(settings[`${kind}_ratio`] * earn));
      result[`${kind}_earn`] = earn;
    }
  }
  return result;
}

export function breakRatio(settings, kind) {
  return settings[`${kind}_work`] / settings[`${kind}_earn`];
}

function focusMetadata(details) {
  return {
    task: typeof details?.task === "string" ? details.task.trim() : "",
    subject: typeof details?.subject === "string" ? details.subject : "",
    category: typeof details?.category === "string" ? details.category : "",
    task_id: typeof details?.task_id === "string" ? details.task_id : "",
  };
}

export function normalize(raw) {
  const data = structuredClone(raw ?? {});
  data.version ??= 1;
  if (data.version !== 1) throw new Error("This data needs a newer app version.");
  const previous = data.settings ?? {};
  // Fixed behaviour: breaks happen inside one focus session, which only END FOCUS ends.
  data.settings = { ...DEFAULTS, ...previous, ...alertPreferences(previous), ...breakPreferences(previous),
    earned_breaks: true, auto_break: false, auto_focus: false };
  for (const key of ["sound", "short_ratio", "long_ratio"]) delete data.settings[key];
  data.categories ??= CATEGORIES.map((name, i) => ({ id: String(i), name, color: COLORS[i] }));
  for (const field of ["sessions", "plans", "rests", "subjects", "tasks"]) data[field] ??= [];
  data.subjects.forEach((subject, i) => { subject.color ??= COLORS[(i + 2) % COLORS.length]; });
  data.count ??= 0;
  data.credit ??= 0;
  // Short and long breaks are earned separately: credit for short, long_credit for long.
  data.long_credit ??= data.credit;
  data.presets ??= {};
  data.reminder_day ??= "";
  if (!previous.reminder_chosen && !previous.reminder) data.settings.reminder = 19;
  data.timer ??= { phase: "idle" };
  if (data.timer.kind === "focus" && data.timer.config?.earned_breaks === false) {
    data.timer.config.earned_breaks = true;
  }
  data.focus_draft = focusMetadata(data.focus_draft ?? data.timer.details);
  return data;
}

export class Timer {
  constructor(store, { notify = () => {}, sound = () => {}, clock = () => Date.now() / 1000 } = {}) {
    this.store = store;
    this.notify = notify;
    this.sound = sound;
    this.clock = clock;
    this.data = normalize(store.load());
  }

  get state() { return this.data.timer; }
  get settings() { return this.data.settings; }
  get focusDraft() { return this.data.focus_draft; }

  save() { this.store.save(this.data); }

  setFocusDetails(changes) {
    const draft = focusMetadata({ ...this.focusDraft, ...changes });
    this.data.focus_draft = draft;
    const active = this.state;
    if (active.kind === "focus" && ["countdown", "running", "paused", "break"].includes(active.phase)) {
      active.details = { ...active.details, ...draft };
      if (active.parts) Object.assign(active.parts.at(-1), draft);
    }
    this.save();
  }

  remaining() {
    const s = this.state;
    if (s.phase === "break") return s.brk.deadline - this.clock();
    if (s.phase === "paused") return s.left;
    if ("deadline" in s) return Math.max(0, s.deadline - this.clock());
    if (s.phase === "ready") return this.settings[s.kind];
    return this.settings.focus;
  }

  elapsed(now) {
    const s = this.state;
    if (s.kind !== "focus" || !["running", "paused", "break"].includes(s.phase)) return 0;
    now ??= this.clock();
    const extra = s.phase === "running" ? Math.max(0, now - s.resumed) : 0;
    return s.accrued + extra;
  }

  unbanked(now) {
    const s = this.state;
    return s.kind === "focus" && s.config?.earned_breaks ? this.elapsed(now) - (s.banked ?? 0) : 0;
  }

  balanceSeconds(kind, now) {
    // Like earnedSeconds, but below zero after break overtime: the work still owed.
    const s = this.state;
    now ??= this.clock();
    if (s.phase === "break" && s.brk.kind === kind && now > s.brk.deadline) return -Math.floor(now - s.brk.deadline);
    let pool = (kind === "short" ? this.data.credit : this.data.long_credit) + this.unbanked(now);
    if (s.phase === "break" && s.brk.kind === kind) pool -= Math.max(0, now - s.brk.start) * s.brk.ratio;
    return Math.trunc(pool / breakRatio(this.settings, kind));
  }

  earnedSeconds(kind, now) {
    // Each break kind has its own pool of work time. A running break spends only its own pool.
    const s = this.state;
    now ??= this.clock();
    let pool = (kind === "short" ? this.data.credit : this.data.long_credit) + this.unbanked(now);
    if (s.phase === "break" && s.brk.kind === kind) pool -= Math.max(0, now - s.brk.start) * s.brk.ratio;
    return Math.max(0, Math.floor(pool / breakRatio(this.settings, kind)));
  }

  longWorkLeft(now) {
    // Work still needed before the long break unlocks; 0 means it is available.
    return Math.max(0, this.settings.long_after * 60 - (this.data.long_credit + this.unbanked(now)));
  }

  bank(now) {
    // Move focus time counted so far into the break credit.
    const s = this.state;
    const elapsed = this.elapsed(now);
    this.data.credit += elapsed - (s.banked ?? 0);
    this.data.long_credit += elapsed - (s.banked ?? 0);
    s.banked = elapsed;
  }

  startBreak(kind, now) {
    const s = this.state;
    if (s.phase === "paused") s.pauses.at(-1)[1] = now;
    else s.accrued += Math.max(0, now - s.resumed);
    s.resumed = now;
    this.bank(now);
    // The long break is the reward: it replaces any short break time still waiting.
    if (kind === "long") this.data.credit = 0;
    const planned = this.earnedSeconds(kind, now);
    Object.assign(s, { phase: "break", brk: { kind, start: now, deadline: now + planned, ratio: breakRatio(this.settings, kind), warned: false } });
  }

  endBreak(at) {
    // Focus picks up again from the moment the break ends.
    const s = this.state;
    const used = Math.max(0, at - s.brk.start);
    const overtime = at - s.brk.deadline;
    // Every break, however short, is a break: the work clock stood still for all of it.
    const pool = s.brk.kind === "short" ? "credit" : "long_credit";
    // The work clock stood still during the break. After overtime the balance is exactly the
    // overtime below zero, whatever it was before; more work earns it back.
    // A long break that runs over pushes the next long break back by exactly the time it ran over.
    if (overtime > 0) this.data[pool] = s.brk.kind === "long" ? -overtime : -overtime * s.brk.ratio;
    else this.data[pool] -= used * s.brk.ratio;
    if (used) (s.breaks ??= []).push([s.brk.start, at]);
    delete s.brk;
    Object.assign(s, { phase: "running", resumed: at });
  }

  switchTask(details) {
    // Move on to another task without stopping the clock; the work block keeps each part.
    const s = this.state;
    const now = this.clock();
    if (s.kind !== "focus" || !["running", "paused"].includes(s.phase)) return false;
    const next = focusMetadata(details);
    s.parts ??= [{ at: s.start, ...focusMetadata(s.details) }];
    // Switching again within a minute replaces the part just started.
    if (s.parts.length && now - s.parts.at(-1).at < 60) s.parts.pop();
    s.parts.push({ at: s.parts.length ? now : s.start, ...next });
    s.details = { ...s.details, ...next };
    this.data.focus_draft = next;
    this.save();
    return true;
  }

  undoSwitch() {
    // Take back the last switch: its time goes back to the task before it.
    const s = this.state;
    if (s.kind !== "focus" || !(s.parts?.length > 1)) return false;
    s.parts.pop();
    const previous = focusMetadata(s.parts.at(-1));
    s.details = { ...s.details, ...previous };
    this.data.focus_draft = previous;
    if (s.parts.length === 1) delete s.parts;
    this.save();
    return true;
  }

  lastSession(now) {
    // The most recent work block, if it ended within the last 6 hours. A newer work block started
    // by mistake may be running; continuing folds it in. Not during a break.
    now ??= this.clock();
    const s = this.state;
    const free = s.phase === "idle" || (s.kind === "focus" && ["running", "paused"].includes(s.phase));
    const row = this.data.sessions.at(-1);
    return free && row && now - row.end <= 6 * 3600 ? row : null;
  }

  continueLast(countGap) {
    // Pick an ended work block up again. The time since it ended counts as work, or as a pause.
    const now = this.clock();
    const row = this.lastSession(now);
    if (!row) return false;
    const accidental = this.state;
    if (accidental.kind === "focus" && accidental.phase !== "idle") {
      // Drop the work block started by mistake; its time is the gap below.
      this.data.credit = Math.max(0, this.data.credit - (accidental.banked ?? 0));
      this.data.long_credit = Math.max(0, this.data.long_credit - (accidental.banked ?? 0));
    }
    this.data.sessions.pop();
    const ended = this.data.ended_credit;
    if (ended?.id === row.id) Object.assign(this.data, { credit: ended.credit, long_credit: ended.long_credit });
    delete this.data.ended_credit;
    const gap = Math.max(0, now - row.end);
    const pauses = row.pauses.map(([a, b]) => [a, b ?? row.end]);
    if (!countGap && gap >= 1) pauses.push([row.end, now]);
    const current = row.parts?.at(-1) ?? row;
    const details = { task: current.task, subject: current.subject ?? "", category: current.category, task_id: current.task_id ?? "", plan: row.plan };
    this.data.timer = { phase: "running", kind: "focus", id: row.id, start: row.start, planned: row.planned,
      config: { ...this.settings }, details, parent: null, accrued: row.actual + (countGap ? gap : 0), resumed: now,
      deadline: now + row.planned, pauses, breaks: row.breaks ?? [], banked: row.actual, extensions: row.extensions ?? 0, warned: false,
      ...(row.parts ? { parts: row.parts.map(({ at, task, subject, category, task_id }) => ({ at, task, subject, category, task_id })) } : {}) };
    this.data.focus_draft = focusMetadata(details);
    delete this.data.credit_until;
    this.save();
    return true;
  }

  keepBreakTime(keep) {
    // After END FOCUS: keep the leftover break time for the next focus, or clear it.
    if (keep) this.data.credit_until = this.clock() + 3600;
    else { this.data.credit = 0; this.data.long_credit = 0; delete this.data.credit_until; }
    this.save();
  }

  queue(kind, now, details = {}, parent = null, automatic = false) {
    const config = { ...this.settings };
    details = { ...details };
    if (kind === "focus") {
      this.data.focus_draft = focusMetadata({ ...this.focusDraft, ...details });
      details = { ...details, ...this.focusDraft };
    }
    let planned = details.duration ?? config[kind];
    delete details.duration;
    if (config.earned_breaks && kind !== "focus") planned = this.earnedSeconds(kind, now);
    const state = { phase: "ready", kind, planned, config, details, parent };
    if (config.earned_breaks && kind !== "focus") state.ratio = breakRatio(config, kind);
    this.data.timer = state;
    if (automatic) this.begin(now);
  }

  begin(now) {
    const s = this.state;
    if (s.config.countdown) Object.assign(s, { phase: "countdown", deadline: now + s.config.countdown });
    else this.activate(now);
  }

  activate(now) {
    Object.assign(this.state, { phase: "running", id: uid(), start: now, deadline: now + this.state.planned,
      accrued: 0, resumed: now, pauses: [], warned: false });
  }

  soundStart(previousId) {
    if (this.state.phase === "running" && this.state.id !== previousId) this.sound("start", this.state.config);
  }

  finish(now, status, auto = true, earnedBreak = null) {
    const s = this.state;
    if (s.kind === "focus") {
      let actual = s.accrued;
      if (s.phase === "running") actual += Math.max(0, now - s.resumed);
      else if (s.pauses.length && s.pauses.at(-1)[1] === null) s.pauses.at(-1)[1] = now;
      const breaks = s.breaks ?? [];
      const row = { id: s.id, start: s.start, end: now, actual, planned: s.planned,
        break_seconds: breaks.reduce((sum, [a, b]) => sum + b - a, 0), break_status: breaks.length ? "completed" : "pending",
        pauses: s.pauses, breaks, status, task: "", subject: "", category: "", notes: "",
        quality: null, plan: "", extensions: s.extensions ?? 0, ...s.details };
      if (s.parts?.length > 1) {
        // The block is named after the task with the most work time.
        row.parts = s.parts;
        const longest = partsOf(row).reduce((a, b) => (b.work > a.work ? b : a));
        Object.assign(row, { task: longest.task, subject: longest.subject, category: longest.category, task_id: longest.task_id });
      }
      this.data.sessions.push(row);
      this.data.focus_draft = focusMetadata({});
      if (s.config.earned_breaks) {
        this.bank(now);
        // Kept so that continuing this block brings its break balance back, debt included.
        this.data.ended_credit = { id: s.id, credit: this.data.credit, long_credit: this.data.long_credit };
        this.data.credit_until = now + 3600;
        if (this.data.credit < 0 || this.data.long_credit < 0) {
          // Ending work while owing break time wipes the slate: no debt and no leftover break time.
          this.data.credit = 0;
          this.data.long_credit = 0;
          delete this.data.credit_until;
        }
        this.data.timer = { phase: "idle" };
        return;
      }
      this.data.count += Number(status === "completed");
      const long = this.data.count >= s.config.cycle;
      if (long) this.data.count = 0;
      this.queue(long ? "long" : "short", now, {}, s.id, auto && this.settings.auto_break);
      return;
    }
    const parent = this.data.sessions.find((r) => r.id === s.parent);
    if (parent) {
      const length = Math.max(0, now - (s.start ?? now));
      if (length >= 1) (parent.breaks ??= []).push([s.start, now]);
      parent.break_seconds = "ratio" in s ? parent.break_seconds + length : length;
      parent.break_status = status;
    }
    if ("ratio" in s) {
      const used = Math.max(0, now - (s.start ?? now));
      this.data.credit = Math.max(0, this.data.credit - used * s.ratio);
      this.data.timer = { phase: "idle" };
      if (auto && status === "completed" && this.settings.auto_focus) this.queue("focus", now, {}, null, true);
      return;
    }
    if (auto && this.settings.auto_focus) this.queue("focus", now, {}, null, true);
    else this.data.timer = { phase: "idle" };
  }

  tick() {
    const now = this.clock();
    const s = this.state;
    if (s.phase === "break") {
      if (now >= s.brk.deadline) {
        if (!s.brk.over) {
          s.brk.over = true;
          this.save();
          this.notify(`${s.brk.kind === "short" ? "Short break" : "Long break"} time is up.`, s.config);
        }
      } else if (!s.brk.warned && s.brk.deadline - now <= s.config.warning) {
        s.brk.warned = true;
        this.save();
        this.notify(`Break ends in ${Math.max(1, Math.round(s.brk.deadline - now))} seconds`, s.config);
      }
      return;
    }
    if (!["running", "countdown"].includes(s.phase)) return;
    if (s.phase === "running" && s.kind === "focus" && s.config.earned_breaks) return;
    if (now >= s.deadline) {
      if (s.phase === "countdown") {
        // Time away during a pre-start countdown does not count as focus.
        this.activate(now);
        this.save();
        this.soundStart(null);
        return;
      }
      let config = s.config;
      const label = s.kind === "focus" ? "Work" : "Break";
      // No unattended chain of sessions after sleep or a closed tab.
      this.finish(s.deadline, "completed", now - s.deadline < 5);
      this.save();
      // An automatic handoff plays only the next interval's start sound.
      if (["countdown", "running"].includes(this.state.phase)) config = { ...config, silent: true };
      this.notify(`${label} complete`, config);
      this.soundStart(s.id);
    } else if (s.phase === "running" && !s.warned && s.deadline - now <= s.config.warning) {
      s.warned = true;
      this.save();
      const label = s.kind === "focus" ? "Work" : "Break";
      this.notify(`${label} ends in ${Math.max(1, Math.round(s.deadline - now))} seconds`, s.config);
    }
  }

  command(action, details) {
    this.tick();
    const now = this.clock();
    const s = this.state;
    const { phase, kind } = s;
    const cfg = phase === "ready" ? this.settings : (s.config ?? this.settings);
    if (action === "TAKE SHORT BREAK" || action === "TAKE LONG BREAK") {
      const target = action === "TAKE SHORT BREAK" ? "short" : "long";
      if (kind !== "focus" || !["running", "paused"].includes(phase) || this.earnedSeconds(target, now) < 1) return false;
      if (target === "long" && this.longWorkLeft(now) > 0) return false;
      this.startBreak(target, now);
      this.save();
      return true;
    } else if (action === "END BREAK" && kind === "focus" && phase === "break") {
      this.endBreak(now);
      this.save();
      return true;
    } else if (action === "START FOCUS" && phase === "idle") {
      if (this.data.credit_until && now > this.data.credit_until) { this.data.credit = 0; this.data.long_credit = 0; }
      delete this.data.credit_until;
      this.queue("focus", now, details, null, true);
    } else if (action === "START BREAK" && phase === "ready" && kind !== "focus") {
      if (s.config?.earned_breaks === false) this.begin(now);
      else this.queue(kind, now, {}, s.parent, true);
    } else if (action === "PAUSE" && phase === "running" && kind === "focus") {
      s.accrued += Math.max(0, now - s.resumed);
      Object.assign(s, { phase: "paused", left: Math.max(0, s.deadline - now) });
      s.pauses.push([now, null]);
    } else if (action === "RESUME" && phase === "paused") {
      s.pauses.at(-1)[1] = now;
      Object.assign(s, { phase: "running", resumed: now, deadline: now + s.left });
    } else if (action === "END FOCUS" && kind === "focus" && ["running", "paused", "break"].includes(phase)) {
      if (phase === "break") this.endBreak(now);
      this.finish(now, "ended");
    } else if (action === "CANCEL COUNTDOWN" && phase === "countdown") {
      if (kind === "focus" || "ratio" in s) this.data.timer = { phase: "idle" };
      else { s.phase = "ready"; delete s.deadline; }
    } else if (action === "SKIP BREAK" && ["short", "long"].includes(kind) && !cfg.mandatory && cfg.skip) {
      this.finish(now, "skipped");
    } else if (action === "END BREAK" && phase === "running" && "ratio" in s) {
      this.finish(now, "ended");
    } else if (action === "SHORTEN BREAK" && phase === "running" && kind !== "focus" && !cfg.mandatory && cfg.shorten) {
      s.deadline = Math.max(now, s.deadline - 60);
    } else if (action === "+5 MIN FOCUS" && ["running", "paused"].includes(phase) && kind === "focus" && cfg.extend_focus) {
      s[phase === "paused" ? "left" : "deadline"] += 300;
      s.extensions = (s.extensions ?? 0) + 300;
      s.warned = false;
    } else if (action === "+1 MIN BREAK" && phase === "running" && kind !== "focus" && cfg.extend) {
      s.deadline += 60;
      s.extensions = (s.extensions ?? 0) + 60;
      s.warned = false;
    } else {
      return false;
    }
    this.save();
    const ended = ["END FOCUS", "END BREAK"].includes(action) || (action === "SKIP BREAK" && phase === "running");
    if (ended && ["idle", "ready"].includes(this.state.phase)) this.sound("end", cfg);
    this.soundStart(s.id);
    this.tick();
    return true;
  }

  actions() {
    const s = this.state;
    const { phase, kind } = s;
    const cfg = phase === "ready" ? this.settings : (s.config ?? this.settings);
    // A short break when earned; the long break only once enough work has built up.
    const breaks = ["short", "long"].filter((k) => this.settings.earned_breaks && this.earnedSeconds(k) >= 1
      && (k === "short" || this.longWorkLeft() === 0)).map((k) => `TAKE ${k.toUpperCase()} BREAK`);
    if (phase === "idle") return ["START FOCUS", ...(this.lastSession() ? ["CONTINUE LAST"] : [])];
    if (phase === "countdown") return ["CANCEL COUNTDOWN"];
    if (kind === "focus" && phase === "break") return ["END BREAK", "END FOCUS"];
    if (kind === "focus") {
      const first = [phase === "paused" ? "RESUME" : "PAUSE", "END FOCUS"];
      if (cfg.earned_breaks) return [...first, ...breaks, "SWITCH TASK"];
      return [...first, ...(cfg.extend_focus ? ["+5 MIN FOCUS"] : [])];
    }
    if ("ratio" in s) return ["END BREAK"];
    const actions = phase === "ready" ? ["START BREAK"] : [];
    if (!cfg.mandatory) {
      if (cfg.skip) actions.push("SKIP BREAK");
      if (phase === "running" && cfg.shorten) actions.push("SHORTEN BREAK");
    }
    if (phase === "running" && cfg.extend) actions.push("+1 MIN BREAK");
    return actions;
  }
}
