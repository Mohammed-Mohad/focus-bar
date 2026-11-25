// Pure logic, no GNOME imports. Times are ms timestamps; durations in seconds.
export const FOCUS = 25 * 60;
export const BREAK = 5 * 60;
export const LONG_BREAK = 15 * 60;
export const LONG_EVERY = 4;
export const KEEP_DAYS = 30;
export const GOAL = 8; // focus sessions per day
export const IDLE_MIN = 5; // away this long during focus -> auto-pause

export function emptyState() {
    return {tasks: [], current: null, sessions: [], timer: null, focusCount: 0, nextId: 1};
}

export function load(text, now) {
    let s;
    try {
        s = {...emptyState(), ...JSON.parse(text)};
    } catch {
        return emptyState();
    }
    if (!Array.isArray(s.tasks) || !Array.isArray(s.sessions))
        return emptyState();
    const cutoff = now - KEEP_DAYS * 86400_000;
    s.sessions = s.sessions.filter(x => x.at >= cutoff);
    return s;
}

export function addTask(s, text) {
    text = text.trim();
    if (!text)
        return null;
    const id = s.nextId++;
    s.tasks.push({id, text});
    return id;
}

export function removeTask(s, id) {
    s.tasks = s.tasks.filter(t => t.id !== id);
    if (s.current === id)
        s.current = null;
}

export function setCurrent(s, id) {
    s.current = id;
}

export function currentTask(s) {
    return s.tasks.find(t => t.id === s.current) ?? null;
}

function run(s, mode, endsAt) {
    s.timer = {mode, endsAt, left: null};
}

export function startFocus(s, now) {
    run(s, 'focus', now + FOCUS * 1000);
}

export function pause(s, now) {
    if (s.timer?.endsAt)
        s.timer = {...s.timer, left: remaining(s, now), endsAt: null};
}

export function resume(s, now) {
    if (s.timer && !s.timer.endsAt)
        run(s, s.timer.mode, now + s.timer.left * 1000);
}

export function stop(s) {
    s.timer = null;
}

export function remaining(s, now) {
    if (!s.timer)
        return 0;
    if (!s.timer.endsAt)
        return s.timer.left;
    return Math.max(0, Math.ceil((s.timer.endsAt - now) / 1000));
}

// Full length of the current phase (idle counts as focus). focusCount is
// already bumped when a break starts, so it says whether this break is long.
export function duration(s) {
    if (s.timer?.mode !== 'break')
        return FOCUS;
    return s.focusCount % LONG_EVERY === 0 ? LONG_BREAK : BREAK;
}

// Which focus of the cycle this is (or will be): 1..LONG_EVERY.
export const cyclePos = s => (s.focusCount % LONG_EVERY) + 1;

// Advances at most one phase per call; the caller ticks every second, so a
// long sleep catches up over a couple of ticks.
export function tick(s, now) {
    const t = s.timer;
    if (!t?.endsAt || now < t.endsAt)
        return null;
    if (t.mode === 'break') {
        s.timer = null;
        return 'break-done';
    }
    s.sessions.push({task: currentTask(s)?.text ?? 'No task', at: t.endsAt, min: FOCUS / 60});
    s.focusCount++;
    const len = s.focusCount % LONG_EVERY === 0 ? LONG_BREAK : BREAK;
    run(s, 'break', t.endsAt + len * 1000);
    return 'focus-done';
}

export function todaySummary(s, now) {
    const day = new Date(now).toDateString();
    const today = s.sessions.filter(x => new Date(x.at).toDateString() === day);
    const per = new Map();
    for (const x of today)
        per.set(x.task, (per.get(x.task) ?? 0) + x.min);
    return {
        min: today.reduce((n, x) => n + x.min, 0),
        count: today.length,
        perTask: [...per].sort((a, b) => b[1] - a[1]),
    };
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Last 7 days, oldest first, ending today: [{day: 'Mon', min}].
export function weekSummary(s, now) {
    const out = [];
    for (let i = 6; i >= 0; i--) {
        const d = new Date(now);
        d.setDate(d.getDate() - i);
        out.push({day: DAYS[d.getDay()], min: todaySummary(s, d.getTime()).min});
    }
    return out;
}

const pad = n => String(n).padStart(2, '0');
export const fmt = sec => `${pad(Math.floor(sec / 60))}:${pad(sec % 60)}`;
export const fmtMin = m => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);
