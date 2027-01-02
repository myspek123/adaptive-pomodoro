# Adaptive Pomodoro

A dark desktop workspace for teenagers with a large tabular countdown and direct access to Timer, History, Calendar, Insights, Data, and Settings. Midnight uses lime for focus, periwinkle for breaks and amber for pauses. Charcoal, Forest and Slate remain selectable. State is also written out. Timer actions always have visible labels.

The timer is the largest element, with short study presets, today's goal and a selectable weekly challenge nearby. Segments mark the actual days or completed sprints that count. Calendar cells use intensity for time and category colors for blocks.

The Windows title bar controls window size, minimizes to the taskbar and quits the app. **Keep window on top** lives in Settings.

Settings uses a section list and aligned rows with standard desktop controls. Export, backup, restore and categories live on the separate Data screen.

The web shortcut icon uses a lime stopwatch with an upward arrow on Midnight navy. Settings, Appearance lets the user rename the app and replace the icon in the browser tab and header (the installed shortcut keeps the original). The mark fits inside the Android icon safe area and is shared by the browser tab and installed web shortcuts.

Web navigation uses a compact desktop tab bar and a collapsible screen menu on phones. Calendar puts the date between navigation arrows, then Day, Week and Month, then Now in the same style. Only empty stretches of 3 hours or more fold, into a shaded strip with the hour before it labeled, so every block's height matches its real length. Blocks under 40 px show name and time on one line. Week blocks show the task name only.

The web app's main screens are Timer, Calendar, History, and Settings. Settings contains Subjects, Insights, and Data. The Timer shows Subject above Category and uses hours only once the clock reaches an hour.

Task due dates read Today, Tomorrow, a weekday, Next or Last plus a weekday, and farther dates as "January 12, 2027" (Yaron's explicit exception to DD.MM.YYYY). Subtasks sit indented under their task. A ticked task stays in To do until its due date has passed.

History dates read like the Tasks list (Wednesday, December 30, 2026). History lives only in Settings, grouped by month (latest open, older folded), then by week as folded indented rows ("December 28, 2026 – January 3, 2027", an en dash in the same text style), then by day, each with its work time. Clicking a week opens it. Day and Week show no history list. In Month, double-clicking a subject in Activities opens its work blocks for that month right under it.

All visible dates are DD/MM/YYYY (Yaron, 30.12.2026), except the relative wording in the Tasks list. Date fields open the app's own small calendar on click, in the Appearance colors: darker day-name row, Saturday and Sunday as one merged darker band with bold dates, arrows plus month and year lists, and Today. Picking a day fills the field; the calendar stays open until you click somewhere else. Dropdowns use compact choices; in pop-ups they open towards the larger space and switch to two columns when still too long (first half down column 1, the rest down column 2). The small calendar is always nudged fully inside the window. The page keeps its scroll bar space when a pop-up opens; the scroll bar uses theme colors and its strip darkens with the page under a pop-up. Tasks always opens on To do. Same-day priority: a subcategory ranks with its main category, and a category ranks where its name first appears in the list. Subtask rows show a subcategory by its own name. Things that unfold on the page (History months and weeks, lists, the calendar, Activities) open and close smoothly; pop-up windows do not animate. Done tasks are not crossed out. Add subtask opens name, subject, type and due date, filled in from the task.

Task suggestions (What are you working on?, Switch task, and the Task field when editing a work block) list open subtasks indented under their task, follow the chosen subject, and only filter by name once you type. A picked subtask is linked as "task id:subtask id", so END WORK asks whether that subtask is done. In Month, Activities, a subject split into levels (names ending in HL or SL, or one level dragged under the other in Settings; HL and SL are dropped from the combined name) shows as one combined row; one click shows each level, double-click shows each time.

Every break counts as a break, however short (Yaron, 30.12.2026; the earlier rule that breaks under 60 seconds count as work is removed). The Break time after BACK TO WORK is exactly what showed when it was clicked.

Calendar deadlines show done and open tasks in priority order, each task followed by its subtasks due that day, with a tiny done box on the right that ticks or unticks them. In Week the deadline columns line up with the calendar columns and the day names appear once, above the deadlines.

All text sizes follow the Text size chosen in Appearance (sizes are relative to it, never under 14 px); only the timer digits have their own size. Calendar day names and hour labels use the main text color. Month shows up to three deadlines per day, then "+N more".

Calendar colors are calm (Yaron, 30.12.2026): work blocks are soft tints of the subject color with a thin full-color stripe on the left and the main text color; breaks are a slightly deeper tint; Month days are soft tints of the Appearance work and break colors. Done tasks and subtasks leave the calendar once their due date has passed, the same as in Tasks.

Insights (Settings): this week and today against the goals, daily average, best two hours to work, strongest weekday, where the time went by subject (levels combined), work blocks this month, and tasks done or overdue; every time in hours and minutes. On the Calendar a two-finger sideways touchpad swipe moves one month, week or day. Worked Month days are sage green, deeper toward the daily goal; work blocks are 58% tints of the subject color.

Google Sheet sync (30.12.2026): the browser keeps a working copy and the Sheet "Adaptive Pomodoro data" (Yaron's Google account, view-only for the user) holds the main copy. Each item remembers when it last changed; devices merge item by item and the later change wins; a replaced change shows a notice with Keep mine. Screen-on and notifications stay per device. The Sheet keeps two weekly backup copies in hidden tabs. The key and Sheet id live only in apps-script/Secret.js and sync-connection.txt, both kept out of git.

Phones: Timer panels stack, pop-up forms use one column, Month and Week show "N due" per day (Day lists them), and a connected device can show a QR code that connects a phone in one scan (address and key after # in the link, removed at once). A device joining for the first time drops its own copies of subjects, categories, tasks and sessions the Sheet already has. Week and Day keep done tasks after their date; Month hides them. A task ticks itself when all its subtasks are done. A long break that runs over delays the next long break by exactly the overtime.

HL and SL combine into one subject (Activities, Insights) only when at least two level subjects share the name, such as History and Physics; a single-level subject keeps its full name. Short breaks on the calendar are thin bands at their real size, without text (times in the tooltip). In task suggestions a subtask shows its name and category, not its subject.

Calendar breaks inside a block are a narrow mark on its right edge (Day labels long breaks when there is room), so titles and times stay readable. Blocks made taller by the minimum height move down at most one line and never cascade; otherwise the earlier block is trimmed. Phones: everything one size smaller (text never under 14 px), task names wrap, Week shows three days. The site installs as a phone app (home-screen icon, full screen, works offline through sw.js, updates automatically).

Breaks inside a block are darker bands across the block at their real times, drawn under the text (replaces the right-edge marks, 02.01.2027). History: a week crossing months shows all seven days under both months. Phones are tiny by Yaron's explicit choice (02.01.2027), below the 14 px minimum: one line per task name and date, Month days show "1h10".

Sync speed (02.01.2027): a change is sent 1.5 s after it is made, in one request on top of the last revision seen; while on screen a device asks every 5 s with one "since" request that returns data only when something changed (about 2 s per Google request, so 3 to 8 s end to end). Copies are compared field-order independently, so nothing is re-sent while nothing changes. Streaks use the goal that applied each day (settings.daily_history); a raised goal starts tomorrow if today is already reached. Week shows no breaks; Day shows every break with its text, enlarged when short. The session editor shows each switched task's start and end.

Phones (03.01.2027): one line per task (tick, name, type, date); no subject; a subcategory shows its own name; Month days and the Day and 3-day views fill the screen height. Sync sends a change 0.3 s after it is made and, while on screen, starts the next check 1 s after the last one ends (about 4 s end to end; two Google requests of about 2 s each is the floor with Google Sheets).
