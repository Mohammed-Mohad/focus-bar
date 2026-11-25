# Focus Bar: design

GNOME Shell extension for Mohammed's desktop (GNOME 50.1, Wayland, Catppuccin).

## Why
Three problems: losing focus, forgetting tasks, not knowing where the time went.
It must live in the top bar, stay simple, and look good.

## Goals
- Pomodoro timer in the top bar: `● 18:42 · Fix SRS form` while running, a small icon when idle.
- Task list in the dropdown: type to add, click to pick the current task, check to finish.
- Time log: each finished focus session is recorded against its task. The menu shows today's total, session count and time per task.
- End-of-session notification + sound, because hidetopbar keeps the bar hidden most of the time.

## Non-goals
- No settings window. Durations are constants at the top of the file.
- No sync, no stats beyond today, no charts, no history browser.

## Anti-goals
- Anything that needs more than one click during focus time.
- Losing the running timer or data when the screen locks or the shell restarts.

## Approaches
1. **Custom GNOME Shell extension (picked).** Native, interactive menu with text entry, themeable. Cost: may need a small port on a GNOME major upgrade.
2. Argos-style script in the bar. Rejected: no text entry for tasks, plain look.
3. Separate app + tray icon. Rejected: still needs a tray extension, less native, more parts.

## Decisions (Claude's calls, correct any)
- Durations: 25 min focus, 5 min break, 15 min long break after every 4th focus.
- Break starts automatically after focus ends. Next focus needs a click (so a break never silently becomes work).
- Storage: one JSON file at `~/.local/share/focus-bar/data.json` holding tasks, sessions and the running timer's end time. Timer state is stored as an end timestamp, so lock screen or shell restart resumes it correctly.
- Colors: Catppuccin Mocha accents (red for focus, green for break). Plain stylesheet.
- Sessions older than 30 days are dropped on load to keep the file small.
- Pausing or skipping focus does not log time. Only completed sessions count.
- Two bar icons (one menu was too crowded): timer icon (status, controls, today's log) and tasks icon (open-task count; add box + list). Shared state, sessions still logged per task.
- Menu look picked from mockups (option B): timer menu = draining progress ring with time + "FOCUS · n of 4" inside, task name, round stop/skip + big play/pause buttons, today's log below. Tasks menu = add box with + icon, round checkbox per task, current task highlighted with NOW badge.
- On-screen pill bottom-right while a timer runs, click-through, hidden in fullscreen (bar is usually hidden by hidetopbar).
- UUID `focus-bar@mohammed`, single `extension.js` + `stylesheet.css` + `metadata.json`.

## Additions (approved 2026-11-25)
- Do Not Disturb during running focus: turn off `org.gnome.desktop.notifications show-banners`, restore on break/stop/disable. Only restore what we changed (flag persisted in state). Restore before the focus-done alert.
- Away pause: 5 min idle during focus → pause, give back the 5 idle minutes, notify on return. Stays paused until Resume.
- Shortcut Super+Alt+P (Super+P is GNOME's display switch): start / pause / resume.
- "This week" collapsed submenu at the bottom of the timer menu: 7 days with bars + total.
- Daily goal 8 sessions: Today header `3 / 8`, pill `· 3/8`, notification when hit.
- All values are constants; no settings window.

## Left to the builder
- Menu layout details, icon choice (a stock symbolic icon).
- Testing via `dbus-run-session gnome-shell --devkit` (nested shell on GNOME 50).
