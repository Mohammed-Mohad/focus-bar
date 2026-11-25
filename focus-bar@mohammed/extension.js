import Cairo from 'cairo';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as c from './core.js';

const FILE = GLib.build_filenamev([GLib.get_user_data_dir(), 'focus-bar', 'data.json']);

// Catppuccin Mocha, as 0..1 RGB for cairo (CSS has the same values).
const RGB = {
    focus: [0.953, 0.545, 0.659],
    break: [0.651, 0.890, 0.631],
    paused: [0.976, 0.886, 0.686],
    idle: [0.271, 0.278, 0.353],
    track: [0.192, 0.196, 0.267],
};

function readState() {
    try {
        const [, bytes] = GLib.file_get_contents(FILE);
        return c.load(new TextDecoder().decode(bytes), Date.now());
    } catch {
        return c.emptyState();
    }
}

function writeState(s) {
    try {
        GLib.mkdir_with_parents(GLib.path_get_dirname(FILE), 0o700);
        GLib.file_set_contents(FILE, JSON.stringify(s));
    } catch (e) {
        console.error('focus-bar: save failed', e);
    }
}

const short = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
const look = t => (!t ? 'idle' : t.endsAt ? t.mode : 'paused');
const vbox = props => new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, ...props});

function iconButton(icon, style, onClick) {
    const b = new St.Button({style_class: style, can_focus: true, child: new St.Icon({icon_name: icon, icon_size: 16})});
    b.connect('clicked', onClick);
    return b;
}

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init() {
        super._init(0.5, 'Focus Bar');
        this._s = readState();
        this._notif = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});

        // Away detection: pause focus after IDLE_MIN without input.
        this._idle = global.backend.get_core_idle_monitor();
        this._activeWatch = 0;
        this._idleWatch = this._idle.add_idle_watch(c.IDLE_MIN * 60_000, () => this._onIdle());

        this._box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        this._box.add_child(new St.Icon({icon_name: 'alarm-symbolic', style_class: 'system-status-icon'}));
        this._label = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        this._box.add_child(this._label);
        this.add_child(this._box);

        // On-screen pill, visible even with the bar hidden. Click-through, hidden in fullscreen.
        this._osd = new St.Label({style_class: 'focus-bar-osd', visible: false, reactive: false});
        Main.layoutManager.addTopChrome(this._osd, {trackFullscreen: true});

        // Hero: progress ring with time inside, task name, round buttons.
        const hero = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false, style_class: 'focus-bar-hero'});
        const col = vbox({x_expand: true, x_align: Clutter.ActorAlign.CENTER});

        this._ring = new St.DrawingArea({width: 132, height: 132});
        this._ring.connect('repaint', area => this._paintRing(area));
        const center = vbox({x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._time = new St.Label({style_class: 'focus-bar-time', x_align: Clutter.ActorAlign.CENTER});
        this._phase = new St.Label({style_class: 'focus-bar-sub', x_align: Clutter.ActorAlign.CENTER});
        center.add_child(this._time);
        center.add_child(this._phase);
        const ringStack = new St.Widget({layout_manager: new Clutter.BinLayout(), x_align: Clutter.ActorAlign.CENTER});
        ringStack.add_child(this._ring);
        ringStack.add_child(center);
        col.add_child(ringStack);

        this._task = new St.Label({style_class: 'focus-bar-task', x_align: Clutter.ActorAlign.CENTER});
        col.add_child(this._task);

        const buttons = new St.BoxLayout({style_class: 'focus-bar-buttons', x_align: Clutter.ActorAlign.CENTER});
        this._secondary = iconButton('media-playback-stop-symbolic', 'focus-bar-ibtn', () => this._act(c.stop));
        this._primary = iconButton('media-playback-start-symbolic', 'focus-bar-ibtn focus-bar-pri', () => this.primaryAction());
        buttons.add_child(this._secondary);
        buttons.add_child(this._primary);
        col.add_child(buttons);
        hero.add_child(col);
        this.menu.addMenuItem(hero);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._today = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._today);
        this._week = new PopupMenu.PopupSubMenuMenuItem('This week');
        this.menu.addMenuItem(this._week);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open)
                this._refresh();
        });

        this._source = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
        this._tick();
    }

    _act(fn) {
        fn(this._s, Date.now());
        this._changed();
    }

    // Big button and Super+Alt+P: start focus, or pause/resume a running one.
    primaryAction() {
        const t = this._s.timer;
        this._act(t?.mode === 'focus' ? (t.endsAt ? c.pause : c.resume) : c.startFocus);
    }

    _onIdle() {
        const t = this._s.timer;
        if (t?.mode !== 'focus' || !t.endsAt)
            return;
        // Pause as of when input stopped, so away time is not counted.
        c.pause(this._s, Date.now() - c.IDLE_MIN * 60_000);
        this._changed();
        if (!this._activeWatch) {
            this._activeWatch = this._idle.add_user_active_watch(() => {
                this._activeWatch = 0;
                Main.notify('Paused while you were away',
                    `${c.fmt(c.remaining(this._s, Date.now()))} of focus left. Resume when ready.`);
            });
        }
    }

    // Banners off only while focus is running; only undo what we did ourselves.
    _syncDnd() {
        const t = this._s.timer;
        const want = t?.mode === 'focus' && !!t.endsAt;
        if (want && !this._s.dndOwned && this._notif.get_boolean('show-banners')) {
            this._notif.set_boolean('show-banners', false);
            this._s.dndOwned = true;
            writeState(this._s);
        } else if (!want && this._s.dndOwned) {
            this._notif.set_boolean('show-banners', true);
            this._s.dndOwned = false;
            writeState(this._s);
        }
    }

    _tick() {
        const ev = c.tick(this._s, Date.now());
        if (ev) {
            this._alert(ev);
            this._changed();
        } else {
            this._render();
        }
    }

    _alert(ev) {
        const [title, body] = ev === 'focus-done'
            ? ['Focus done', `Take a ${c.fmt(c.remaining(this._s, Date.now()))} break.`]
            : ['Break over', 'Start the next focus when ready.'];
        this._syncDnd(); // banners back on before alerting
        Main.notify(title, body);
        global.display.get_sound_player().play_from_theme('complete', title, null);
        if (ev === 'focus-done' && c.todaySummary(this._s, Date.now()).count === c.GOAL)
            Main.notify('Daily goal hit', `${c.GOAL} focus sessions today. Nice work.`);
    }

    // State changed: persist and redraw both indicators.
    _changed() {
        writeState(this._s);
        this._refresh();
        this.tasks?.refresh();
    }

    _paintRing(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const r = Math.min(w, h) / 2 - 7;
        const s = this._s, t = s.timer;
        const frac = t ? c.remaining(s, Date.now()) / c.duration(s) : 1;
        cr.setLineWidth(9);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.setSourceRGB(...RGB.track);
        cr.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
        cr.stroke();
        if (frac > 0) {
            cr.setSourceRGB(...RGB[look(t)]);
            cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * frac);
            cr.stroke();
        }
        cr.$dispose();
    }

    _render() {
        const s = this._s, t = s.timer;
        const left = c.fmt(t ? c.remaining(s, Date.now()) : c.FOCUS);
        const task = c.currentTask(s)?.text;
        const mode = look(t);
        const cls = t ? `focus-bar-${mode}` : '';
        this._syncDnd();

        // Top bar
        let text = '';
        if (t) {
            text = t.endsAt ? left : `⏸ ${left}`;
            if (t.mode === 'focus' && task)
                text += ` · ${short(task, 20)}`;
        }
        this._label.text = text;
        this._label.visible = !!text;
        this._box.style_class = `panel-status-menu-box ${cls}`;

        // Menu hero (cheap to update even when closed)
        const longBreak = c.duration(s) === c.LONG_BREAK;
        this._time.text = left;
        this._time.style_class = `focus-bar-time ${cls}`;
        this._phase.text = t?.mode === 'break'
            ? (longBreak ? 'LONG BREAK' : 'BREAK')
            : `FOCUS · ${c.cyclePos(s)} of ${c.LONG_EVERY}${t && !t.endsAt ? ' · PAUSED' : ''}`;
        this._task.text = task ? short(task, 30) : 'No task picked';
        this._primary.child.icon_name = t?.mode === 'focus' && t.endsAt
            ? 'media-playback-pause-symbolic' : 'media-playback-start-symbolic';
        this._primary.style_class = `focus-bar-ibtn focus-bar-pri focus-bar-pri-${t?.mode === 'focus' && !t.endsAt ? 'paused' : 'focus'}`;
        this._secondary.visible = !!t;
        this._secondary.child.icon_name = t?.mode === 'break' ? 'media-skip-forward-symbolic' : 'media-playback-stop-symbolic';
        this._ring.queue_repaint();

        // On-screen pill
        const m = Main.layoutManager.primaryMonitor; // null during shell startup
        this._osd.visible = !!t && !!m;
        if (this._osd.visible) {
            const goal = `${c.todaySummary(s, Date.now()).count}/${c.GOAL}`;
            this._osd.text = `${t.endsAt ? (t.mode === 'focus' ? 'Focus' : 'Break') : '⏸'}  ${left} · ${goal}`;
            this._osd.style_class = `focus-bar-osd ${cls}`;
            const [, w] = this._osd.get_preferred_width(-1);
            const [, h] = this._osd.get_preferred_height(-1);
            this._osd.set_position(m.x + m.width - w - 24, m.y + m.height - h - 24);
        }
    }

    _refresh() {
        this._render();
        this._today.removeAll();
        const sum = c.todaySummary(this._s, Date.now());
        const head = `TODAY · ${c.fmtMin(sum.min)} · ${sum.count} / ${c.GOAL}${sum.count >= c.GOAL ? ' ✓' : ''}`;
        this._today.addMenuItem(new PopupMenu.PopupMenuItem(head, {reactive: false, style_class: 'focus-bar-head'}));
        for (const [name, min] of sum.perTask) {
            const item = new PopupMenu.PopupMenuItem(short(name, 30), {reactive: false});
            item.add_child(new St.Label({text: c.fmtMin(min), style_class: 'focus-bar-muted', x_expand: true, x_align: Clutter.ActorAlign.END}));
            this._today.addMenuItem(item);
        }

        const week = c.weekSummary(this._s, Date.now());
        const max = Math.max(1, ...week.map(d => d.min));
        this._week.label.text = `This week · ${c.fmtMin(week.reduce((n, d) => n + d.min, 0))}`;
        this._week.menu.removeAll();
        for (const d of week) {
            const item = new PopupMenu.PopupMenuItem(d.day, {reactive: false});
            item.add_child(new St.Label({
                text: '▇'.repeat(Math.round(d.min / max * 10)) || '·',
                style_class: 'focus-bar-weekbar',
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            item.add_child(new St.Label({text: d.min ? c.fmtMin(d.min) : '—', style_class: 'focus-bar-muted'}));
            this._week.menu.addMenuItem(item);
        }
    }

    destroy() {
        GLib.source_remove(this._source);
        this._idle.remove_watch(this._idleWatch);
        if (this._activeWatch)
            this._idle.remove_watch(this._activeWatch);
        if (this._s.dndOwned) {
            this._notif.set_boolean('show-banners', true);
            this._s.dndOwned = false;
        }
        Main.layoutManager.removeChrome(this._osd);
        this._osd.destroy();
        writeState(this._s);
        super.destroy();
    }
});

// Second bar icon: task list. Shares state with the timer, which owns saving.
const TasksIndicator = GObject.registerClass(
class TasksIndicator extends PanelMenu.Button {
    _init(timer) {
        super._init(0.5, 'Focus Bar Tasks');
        this._timer = timer;

        const box = new St.BoxLayout({style_class: 'panel-status-menu-box'});
        box.add_child(new St.Icon({icon_name: 'checkbox-checked-symbolic', style_class: 'system-status-icon'}));
        this._count = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this._count);
        this.add_child(box);

        const entryItem = new PopupMenu.PopupBaseMenuItem({reactive: false, can_focus: false});
        this._entry = new St.Entry({
            style_class: 'focus-bar-entry',
            hint_text: 'Add a task…',
            x_expand: true,
            can_focus: true,
            primary_icon: new St.Icon({icon_name: 'list-add-symbolic', icon_size: 14}),
        });
        this._entry.clutter_text.connect('activate', () => {
            const s = this._timer._s;
            const id = c.addTask(s, this._entry.get_text());
            if (id === null)
                return;
            if (s.current === null)
                c.setCurrent(s, id);
            this._entry.set_text('');
            this._timer._changed();
        });
        entryItem.add_child(this._entry);
        this.menu.addMenuItem(entryItem);
        this._list = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._list);

        this.menu.connect('open-state-changed', (_m, open) => {
            if (open) {
                this.refresh();
                this._entry.grab_key_focus();
            }
        });
        this.refresh();
    }

    refresh() {
        const s = this._timer._s;
        this._count.text = s.tasks.length ? String(s.tasks.length) : '';
        this._count.visible = s.tasks.length > 0;

        this._list.removeAll();
        if (!s.tasks.length)
            this._list.addMenuItem(new PopupMenu.PopupMenuItem('No tasks. Clear head.', {reactive: false, style_class: 'focus-bar-muted'}));
        for (const task of s.tasks) {
            const now = task.id === s.current;
            const item = new PopupMenu.PopupBaseMenuItem({style_class: now ? 'focus-bar-now' : ''});
            const check = new St.Button({style_class: 'focus-bar-check', can_focus: true, y_align: Clutter.ActorAlign.CENTER});
            check.connect('clicked', () => {
                c.removeTask(s, task.id);
                this._timer._changed();
            });
            item.add_child(check);
            item.add_child(new St.Label({text: short(task.text, 34), x_expand: true, y_align: Clutter.ActorAlign.CENTER}));
            if (now)
                item.add_child(new St.Label({text: 'NOW', style_class: 'focus-bar-badge', y_align: Clutter.ActorAlign.CENTER}));
            item.connect('activate', () => {
                c.setCurrent(s, task.id);
                this._timer._changed();
            });
            this._list.addMenuItem(item);
        }
    }
});

export default class FocusBar extends Extension {
    enable() {
        this._timer = new Indicator();
        this._tasks = new TasksIndicator(this._timer);
        this._timer.tasks = this._tasks;
        Main.panel.addToStatusArea(this.uuid, this._timer);
        Main.panel.addToStatusArea(`${this.uuid}-tasks`, this._tasks);
        Main.wm.addKeybinding('toggle-timer', this.getSettings(), Meta.KeyBindingFlags.NONE,
            Shell.ActionMode.NORMAL, () => this._timer.primaryAction());
    }

    disable() {
        Main.wm.removeKeybinding('toggle-timer');
        this._timer.tasks = null;
        this._tasks.destroy();
        this._timer.destroy();
        this._tasks = this._timer = null;
    }
}
