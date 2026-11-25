// Run: gjs -m focus-bar@mohammed/test.js
import * as c from './core.js';

function eq(a, b, msg) {
    const A = JSON.stringify(a), B = JSON.stringify(b);
    if (A !== B) throw new Error(`${msg}: got ${A}, want ${B}`);
}

const MIN = 60_000;
const t0 = new Date(2026, 10, 25, 9, 0).getTime();

// garbage / missing file -> empty state
eq(c.load('not json', t0), c.emptyState(), 'garbage');
eq(c.load('', t0), c.emptyState(), 'empty');

// tasks
let s = c.emptyState();
eq(c.addTask(s, '   '), null, 'blank task ignored');
const a = c.addTask(s, ' Fix SRS form ');
const b = c.addTask(s, 'Email');
eq(s.tasks.map(t => t.text), ['Fix SRS form', 'Email'], 'tasks trimmed');
c.setCurrent(s, a);

// focus completes -> logged, short break starts from original end time
c.startFocus(s, t0);
eq(c.remaining(s, t0 + 60_000), 24 * 60, 'remaining');
eq(c.tick(s, t0 + 10 * MIN), null, 'mid focus');
eq(c.tick(s, t0 + 25 * MIN), 'focus-done', 'focus done');
eq(s.sessions, [{task: 'Fix SRS form', at: t0 + 25 * MIN, min: 25}], 'session logged');
eq(s.timer.mode, 'break', 'break auto');
eq(s.timer.endsAt, t0 + 30 * MIN, 'short break');
eq(c.tick(s, t0 + 30 * MIN), 'break-done', 'break done');
eq(s.timer, null, 'idle after break');

// pause freezes time, resume continues
c.startFocus(s, t0);
c.pause(s, t0 + 5 * MIN);
eq(c.remaining(s, t0 + 60 * MIN), 20 * 60, 'paused frozen');
eq(c.tick(s, t0 + 60 * MIN), null, 'no tick while paused');
c.resume(s, t0 + 60 * MIN);
eq(c.remaining(s, t0 + 60 * MIN), 20 * 60, 'resumed');

// stop/skip focus logs nothing
c.stop(s);
eq(s.sessions.length, 1, 'skip not logged');

// long sleep mid-focus: logged once, then break catches up
c.startFocus(s, t0);
eq(c.tick(s, t0 + 120 * MIN), 'focus-done', 'catch-up focus');
eq(c.tick(s, t0 + 120 * MIN), 'break-done', 'catch-up break');
eq(c.tick(s, t0 + 120 * MIN), null, 'nothing more');
eq(s.sessions.length, 2, 'logged once');

// 4th focus -> long break
c.startFocus(s, t0); c.tick(s, t0 + 25 * MIN); c.stop(s);
c.startFocus(s, t0); c.tick(s, t0 + 25 * MIN);
eq(s.focusCount, 4, 'four focus');
eq(s.timer.endsAt - (t0 + 25 * MIN), 15 * MIN, 'long break');
c.stop(s);

// removing current task: current cleared, log keeps name
c.removeTask(s, a);
eq(s.current, null, 'current cleared');
eq(s.tasks.map(t => t.id), [b], 'task removed');
c.startFocus(s, t0); c.tick(s, t0 + 25 * MIN); c.stop(s);
eq(s.sessions.at(-1).task, 'No task', 'no task label');

// summary: today only, session ending after midnight counts for next day
s.sessions.push({task: 'Old', at: t0 - 24 * 60 * MIN, min: 25});
const sum = c.todaySummary(s, t0);
eq(sum.count, 5, 'count today');
eq(sum.min, 125, 'minutes today');
eq(sum.perTask, [['Fix SRS form', 100], ['No task', 25]], 'per task sorted');

// load prunes > 30 days, round-trips the rest
s.sessions.push({task: 'Ancient', at: t0 - 31 * 24 * 60 * MIN, min: 25});
const r = c.load(JSON.stringify(s), t0);
eq(r.sessions.some(x => x.task === 'Ancient'), false, 'pruned');
eq(r.sessions.some(x => x.task === 'Old'), true, 'kept');

// phase length for the progress ring; cycle position for "2 of 4"
let d = c.emptyState();
eq(c.duration(d), c.FOCUS, 'idle = focus length');
c.startFocus(d, t0);
eq(c.duration(d), c.FOCUS, 'focus length');
c.tick(d, t0 + 25 * MIN);
eq(c.duration(d), c.BREAK, 'short break length');
d.focusCount = 4;
eq(c.duration(d), c.LONG_BREAK, 'long break length');
eq(c.cyclePos({focusCount: 5}), 2, 'cycle pos');
eq(c.cyclePos({focusCount: 4}), 1, 'cycle wraps');

// week: 7 days oldest -> today, minutes per day, older days ignored
const DAY = 24 * 60 * MIN;
const w = {sessions: [
    {task: 'a', at: t0, min: 25},
    {task: 'b', at: t0 - 2 * DAY, min: 25},
    {task: 'b', at: t0 - 2 * DAY, min: 25},
    {task: 'c', at: t0 - 7 * DAY, min: 25},
]};
const week = c.weekSummary(w, t0);
eq(week.length, 7, 'seven days');
eq(week.map(d => d.min), [0, 0, 0, 0, 50, 0, 25], 'minutes per day');
eq(week[6].day, 'Wed', 'today label'); // 2026-11-25 is a Wednesday
eq(week[4].day, 'Mon', 'label two days back');

eq(c.fmt(65), '01:05', 'fmt');
eq(c.fmtMin(75), '1h 15m', 'fmtMin h');
eq(c.fmtMin(25), '25m', 'fmtMin m');

print('ok');
