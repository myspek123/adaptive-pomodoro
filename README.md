# Adaptive Pomodoro

Copy **Adaptive Pomodoro.exe** from the **Windows** folder to the destination Windows 10 or 11 PC and open it there. The x64 build includes Python and Tk and uses the signed-in user's local app data automatically. No environment variables or installer are required. The executable is unsigned, so destination security policies may affect whether it can run.

For source use, open **Start Adaptive Pomodoro.cmd** on Windows with Python 3.12 and Tk installed, or run `python app.py` on macOS or Linux with Tk installed. Use `--data-dir <folder>` with either the EXE or source to choose an alternate local profile. To transfer an existing journal, save a backup on the original PC and restore it from **Data** on the destination PC.

## Architecture

A resident desktop process owns the timer and its SQLite journal. Tk renders the state and can be minimized or hidden. Windows Shell provides the notification area menu, notifications and Ctrl+Alt+P. The native integration is isolated from the portable timer, storage and statistical analysis. On macOS and Linux the window minimizes, and alerts use the local notification command when available.

Browser timers can be throttled or suspended by the browser. Electron has cross-platform tray and notification APIs at the cost of a bundled browser runtime. Tauri uses the operating system webview and requires a Rust and platform build toolchain. Python/Tk has a smaller runtime dependency for this workspace. The cost is platform-specific integration, currently implemented for Windows.

Running intervals store an absolute deadline and paused intervals store the remaining duration. A timer that expires while the machine is asleep or the app is closed is recorded at its original deadline on recovery. Auto-start runs only for transitions observed within five seconds of the deadline. System settings control whether a notification is visible on the lock screen. A powered-off computer cannot display the alert at the original deadline.

## Using the app

- Ctrl+Space starts, pauses or resumes the timer, or starts a waiting break. Ctrl+Alt+P provides the same shortcut on Windows when registration succeeds.
- Use the Windows title bar to minimize to the taskbar, maximize, restore, or close with **X**. The timer keeps running when minimized. **Keep window on top** is available in Settings.
- Set timer durations, automation, warning, sound and focus goals in Settings. An active interval keeps its settings. Presets load durations for upcoming intervals.
- The default focus stopwatch keeps counting until you take a break or end focus. Pause time earns no break credit. In Settings under Timer, the short and long ratios set how many work seconds earn one break second. Both draw from the same balance. Ending a break early leaves the unused credit available. Turn off **Stopwatch with earned breaks** to use a traditional countdown.
- Calendar opens in Month view. Day number and focus duration are on separate lines, and the activity totals count the focus time within the selected period.

## Research on breaks

[1] A 2022 meta-analysis found that micro-breaks improved vigor and reduced fatigue on average. It found no overall performance improvement and established no specific work-to-break ratio. The app starts at 5:1 for short breaks, following the requested example, and 3:1 for long breaks as an editable starting point. [Albulescu et al., PLOS ONE](https://doi.org/10.1371/journal.pone.0272460)
- **Start & breaks** explains when the next timer begins. In **Alerts**, choose a start beep and an end beep. An automatic handoff plays just the next timer's start beep. Each sound offers five choices and plays the full three-second alert at the current volume. Release the volume slider to hear the last selected sound again. **Appearance** contains the theme dropdown. Backup, export and categories are on the **Data** screen.
- Choose a weekly challenge on the Timer screen. Show up 3 days counts days with at least five focused minutes, excluding planned rest days. Finish 5 sprints counts completed sprints of at least five minutes. The weekly focus goal counts total focus minutes.
- Schedule blocks in Calendar. Start a block from its calendar entry to link the session to that commitment. Edit a recorded session in History to add notes and a 1–5 focus rating. Calendar shading represents time. Insights compares focus ratings by schedule, session length, previous break and work category, and shows sample counts.

## Data and backup

The journal lives in `%LOCALAPPDATA%\AdaptivePomodoro` on Windows, `~/Library/Application Support/AdaptivePomodoro` on macOS or `$XDG_DATA_HOME/adaptive-pomodoro` on Linux. The Linux default data root is `~/.local/share`. The app uses one process per profile. No account or network service is required.

Data exports session records to CSV and a full journal snapshot to JSON. Restore accepts version 1 JSON and writes a uniquely named recovery copy beside the journal before replacing it. An in-progress timer resumes from its own journal on app restart. Import restores historical data and settings and opens with an idle timer. Automated backup location, frequency, retention and failure reporting remain to be agreed before live use.

| Action | Effect | Recovery |
|---|---|---|
| Delete session | Removes one session from history and its contribution to statistics and plan completion | Restore a prior JSON export |
| Delete block or series | Removes its scheduled occurrences. Linked historical sessions are retained | Restore a prior JSON export |
| Delete category | Removes one unused category | Recreate the category |
| Restore backup | Replaces the journal, schedules, categories, rest days and settings | Restore the generated recovery copy |

## Test

Run `python -m unittest -v` from the app folder. Run `python app.py --smoke --data-dir <throwaway-folder>` for a native UI smoke test. For operating-system acceptance, check notifications with the screen locked, verify the tray restores the hidden window, and suspend and resume during a short focus interval.

## Open items

- Logo (parked 27.12.2026): replace the default Tk feather with a bold, fun teen productivity mark, for example an upward arrow. Use it for the window, taskbar, EXE file and tray icon.


## Web version (stage 1, 27.12.2026)

The `web` folder is the browser app for phone and PC. Stage 1 saves on the device in the browser. Stage 2 will sync through one Google Sheet. The web app can read existing desktop backups. Use a web backup to preserve the subject list when moving to another browser.

- Main screens: **Timer**, **Calendar**, **History**, and **Settings**. Subjects, Insights, and Data are under Settings.
- Add or rename subjects under **Settings → Subjects**. Your Timer selection is saved with each session and can be changed afterward in History.
- Focus uses the count-up stopwatch. Set short and long break earnings under **Settings → Timer**.
- Online: https://myspek123.github.io/adaptive-pomodoro/web/ (GitHub Pages, deploys from the main branch on every push).
- Start on this PC: double-click `Start web version.cmd`, or open http://127.0.0.1:8791/ while it runs.
- Tests: `node --test tests/model.test.mjs` (timer rules) and `node tests/browser-check.mjs http://127.0.0.1:8791/ <screenshot folder>` (clicks every screen in headless Chrome).
- Keep screen on: uses the browser Screen Wake Lock, which Chrome on Android supports while the app is open and visible.
- SWITCH TASK (agreed 29.12.2026): change task mid-session without stopping the clock; the work block records each part with its own minutes, the calendar shows one block with a stripe per task, History lists the parts.

## Google Sheet sync and backup (30.12.2026)

- **Where data lives:** each browser keeps a working copy; the Google Sheet "Adaptive Pomodoro data" in Yaron's Google account holds the main copy. The user gets view-only access; edits in the Sheet do not flow back to the app.
- **Script:** `apps-script/Code.js`, pushed with the default clasp account: `clasp push --force`, then redeploy the existing deployment (`clasp deploy -i <deployment id>`) so the web address stays the same. The deployment id and web address are only in the private `sync-connection.txt`.
- **Secrets:** the sync key and Sheet id are in `apps-script/Secret.js`; the address and key for devices are in `sync-connection.txt`. Both are git-ignored and must never be committed or pasted in chat.
- **Backup:** the script copies the full data to a hidden tab once a week and keeps the last two. Google also keeps the Sheet's version history. Settings, Data, Save backup still downloads a file.
- **Merge:** every item has a change time (`data.meta`); devices merge item by item, the later change wins, a replaced change shows "Keep mine". Screen-on and notifications stay per device.
- **Tests:** `node --test tests/model.test.mjs tests/sync.test.mjs`, `node tests/browser-check.mjs`, and `node tests/sync-check.mjs 8791 <screenshot folder>` (two devices through a stand-in Sheet).

### Move to the new address (in progress)

1. Done: Sheet and script created and authorised; the first device connected on the old address; the Sheet's copy matched its tabs (checked 30.12.2026).
2. Done: repository `workspace-planner/workspace-planner.github.io` created and pushed (git remote `planner`); push every change to both `origin` and `planner` until the move is finished.
3. Waiting: GitHub's first Pages build of https://workspace-planner.github.io (GitHub Actions was degraded on 30.12.2026).
4. Next: open the new address on each device, connect with `sync-connection.txt`, check the data arrived.
5. Then: replace the old site's app with a page that sends visitors to https://workspace-planner.github.io/web/.
