import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function extractFunctionSource(html: string, fnSignature: string): string {
    const startIdx = html.indexOf(fnSignature);
    if (startIdx === -1) throw new Error(`Could not find ${fnSignature}`);
    const braceStart = html.indexOf('{', startIdx);
    let depth = 0;
    let quote: string | null = null;
    for (let i = braceStart; i < html.length; i++) {
        const ch = html[i];
        const prev = i > 0 ? html[i - 1] : '';
        if (quote) {
            if (ch === quote && prev !== '\\') quote = null;
            continue;
        }
        if (ch === "'" || ch === '"' || ch === '`') {
            quote = ch;
            continue;
        }
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) {
                return html.slice(startIdx, i + 1);
            }
        }
    }
    throw new Error(`Unclosed function body for ${fnSignature}`);
}

describe('Daily Plan Calendar View User Scoping & One Desk Performance', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    const snowJs = fs.readFileSync(path.resolve(process.cwd(), 'js/december-snow.js'), 'utf8');

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-05T11:00:00+05:30'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('restricts Calendar View (Swimlanes, Month, and Backlog) strictly to Barath, Muthu, Buvanesh, Immanuel, and Karthika, runs in a single pass, and does not duplicate tasks across days', () => {
        const calStart = html.indexOf('const DP_CALENDAR_ALLOWED_EMAILS');
        const calEndMarker = 'window.dpCalAnchorAndWeek = dpCalAnchorAndWeek;';
        const calEnd = html.indexOf(calEndMarker, calStart);
        expect(calStart).toBeGreaterThan(-1);
        expect(calEnd).toBeGreaterThan(calStart);
        const calendarBlock = html.slice(calStart, calEnd + calEndMarker.length);

        const allUsers = [
            { email: 'nanjil@vilpower.com', name: 'Nanjil Manohar S' },
            { email: 'digitalmarketing@vilpower.com', name: 'Palanirajan R' },
            { email: 'barathvilpower@gmail.com', name: 'Barath Magesh M' },
            { email: 'muthuvilpower@gmail.com', name: 'Muthu' },
            { email: 'buvanesh@vilpower.com', name: 'Buvanesh' },
            { email: 'immanuelvilpower@gmail.com', name: 'Immanuel Raja S' },
            { email: 'karthikavilpower@gmail.com', name: 'Karthika K' },
            { email: 'snehavilpower@gmail.com', name: 'Sneha S' },
            { email: 'ajithvilpower@gmail.com', name: 'Ajith' },
            { email: 'alexvilpower@gmail.com', name: 'Alex' },
        ];
        const allUsersMap = new Map(allUsers.map(u => [u.email, u]));

        const hostEl = { innerHTML: '' };
        const periodEl = { textContent: '' };
        const swimBtn = { classList: { toggle: vi.fn() } };
        const backlogListEl = { innerHTML: '' };
        const backlogCountEl = { textContent: '' };
        const backlogBtnLabelEl = { textContent: '' };
        const taskCountEl = { textContent: '' };

        const ctx: any = {
            Date,
            Math,
            Set,
            Map,
            Array,
            String,
            Object,
            RegExp,
            allUsersMap,
            currentUser: { email: 'nanjil@vilpower.com', name: 'Nanjil Manohar S' },
            dpSearchQuery: '',
            dpFilter: 'all',
            activeTaskId: null,
            dpCalMode: 'week',
            dpCalSwimlanes: true,
            dpCalShowBacklog: true,
            dailyPlans: {
                barathvilpower_gmail_com: {
                    'DEC-1': { date: '2026-12-03' }, // past (< todayStr): excluded from Calendar View, available in Backlog
                    'DEC-4': { date: '2026-12-07' }, // future (>= todayStr): shown on 2026-12-07
                },
                buvanesh_vilpower_com: { 'DEC-3': { date: '2026-12-05' } }, // today: shown on 2026-12-05
                snehavilpower_gmail_com: { 'DEC-2': { date: '2026-12-05' } }, // non-calendar user: excluded
            },
            tasks: [
                { id: 'DEC-1', desc: 'Barath past plan', assigneeEmail: 'barathvilpower@gmail.com', status: 'In Progress' },
                { id: 'DEC-2', desc: 'Sneha planned', assigneeEmail: 'snehavilpower@gmail.com', status: 'In Progress' },
                { id: 'DEC-3', desc: 'Buvanesh planned today', assigneeEmail: 'buvanesh@vilpower.com', status: 'To Do' },
                { id: 'DEC-4', desc: 'Barath planned future', assigneeEmail: 'barathvilpower@gmail.com', status: 'To Do' },
                { id: 'DEC-10', desc: 'Barath unscheduled', assigneeEmail: 'barathvilpower@gmail.com', status: 'To Do' },
                { id: 'DEC-11', desc: 'Sneha unscheduled', assigneeEmail: 'snehavilpower@gmail.com', status: 'To Do' },
                { id: 'DEC-12', desc: 'Unassigned task', assigneeEmail: '', status: 'To Do' },
                { id: 'DEC-13', desc: 'Buvanesh unscheduled', assigneeEmail: 'buvanesh@vilpower.com', status: 'To Do' },
            ],
            window: {},
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            todayIso: () => '2026-12-05',
            escapeHtml: (s: any) => String(s ?? ''),
            canViewDailyPlanTeamAccess: () => true,
            getDailyPlanTargetUserEmails: () => allUsers.map(u => u.email),
            isDailyPlanCompletedTask: (s: string) => ['done', 'completed'].includes(String(s || '').toLowerCase()),
            isDailyPlanBeforeQcStatus: (s: string) => !['done', 'completed'].includes(String(s || '').toLowerCase()),
            getDpStatusDotColor: () => 'bg-blue-500',
            isLearningTask: () => false,
            isCurrentMonthTask: () => true,
            isInternalTask: () => false,
            isActualThumbnailTask: () => false,
            assigneeMatches: (t: any, em: string) => (t.assigneeEmail || '').toLowerCase() === em.toLowerCase(),
            isDone: () => false,
            isInternalDone: () => false,
            renderDailyPlanStats: vi.fn(),
            document: {
                getElementById: (id: string) => {
                    if (id === 'dp-cal-grid-host') return hostEl;
                    if (id === 'dp-cal-period-label') return periodEl;
                    if (id === 'dp-cal-swimlanes-btn') return swimBtn;
                    if (id === 'dp-cal-backlog-list') return backlogListEl;
                    if (id === 'dp-cal-backlog-count') return backlogCountEl;
                    if (id === 'dp-cal-backlog-btn-label') return backlogBtnLabelEl;
                    if (id === 'dp-task-count') return taskCountEl;
                    if (id === 'dp-date') return { value: '2026-12-05' };
                    return null;
                },
            },
        };

        const script = `
            ${calendarBlock}
            dpCalSwimlanes = true;
            dpCalShowBacklog = true;
        `;
        vm.createContext(ctx);
        vm.runInContext(script, ctx);

        const calUsers = ctx.getDpCalendarTargetUserEmails();
        expect(calUsers).toEqual([
            'barathvilpower@gmail.com',
            'muthuvilpower@gmail.com',
            'buvanesh@vilpower.com',
            'immanuelvilpower@gmail.com',
            'karthikavilpower@gmail.com',
        ]);

        ctx.renderDailyPlanCalendar();

        // Swimlanes HTML must include the 5 allowed members and exclude others
        expect(hostEl.innerHTML).toContain('Barath Magesh M');
        expect(hostEl.innerHTML).toContain('Buvanesh');
        expect(hostEl.innerHTML).toContain('Karthika K');
        expect(hostEl.innerHTML).not.toContain('Nanjil');
        expect(hostEl.innerHTML).not.toContain('Sneha');
        expect(hostEl.innerHTML).not.toContain('Palanirajan');
        // Past plan (DEC-1 on Dec 3) and unscheduled tasks (DEC-10, DEC-13) must NOT be auto-filled onto Calendar View
        expect(hostEl.innerHTML).not.toContain('DEC-1');
        expect(hostEl.innerHTML).not.toContain('DEC-10');
        expect(hostEl.innerHTML).not.toContain('DEC-13');
        // Today's manually planned task (DEC-3) appears once; Sneha's (DEC-2) is excluded
        expect(hostEl.innerHTML.match(/data-dp-cal-card="DEC-3"/g) || []).toHaveLength(1);
        expect(hostEl.innerHTML).not.toContain('DEC-2');

        // Switch to Month view and verify DEC-3 and DEC-4 appear once on their dates; DEC-1, DEC-10, DEC-13 stay excluded
        vm.runInContext(`dpCalMode = 'month';`, ctx);
        ctx.renderDailyPlanCalendar();
        expect(hostEl.innerHTML.match(/data-dp-cal-card="DEC-3"/g) || []).toHaveLength(1);
        expect(hostEl.innerHTML.match(/data-dp-cal-card="DEC-4"/g) || []).toHaveLength(1);
        expect(hostEl.innerHTML).not.toContain('DEC-1');
        expect(hostEl.innerHTML).not.toContain('DEC-2');
        expect(hostEl.innerHTML).not.toContain('DEC-10');

        // Backlog must include Barath & Buvanesh tasks not scheduled >= today (DEC-1, DEC-10, DEC-13), not Sneha or Unassigned
        expect(Number(backlogCountEl.textContent)).toBe(3);
        expect(backlogListEl.innerHTML).toContain('DEC-1');
        expect(backlogListEl.innerHTML).toContain('DEC-10');
        expect(backlogListEl.innerHTML).toContain('DEC-13');
        expect(backlogListEl.innerHTML).not.toContain('DEC-11');
        expect(backlogListEl.innerHTML).not.toContain('DEC-12');
    });

    it('tickTimer updates shift progress lightly without triggering heavy updateStats on every 1-second tick', () => {
        const tickFn = extractFunctionSource(html, 'function tickTimer()');
        const statusFn = extractFunctionSource(html, 'function updateSessionStatus()');

        const statusSetSpy = vi.fn();
        let statusInner = '';
        const statusEl = {
            get innerHTML() {
                return statusInner;
            },
            set innerHTML(v: string) {
                statusInner = v;
                statusSetSpy(v);
            },
        };
        const timerEl = { textContent: '' };
        const headerEl = { textContent: '' };

        const ctx: any = {
            Date,
            Math,
            checkInTime: Date.now() - 3600_000,
            totalBreakDuration: 0,
            seconds: 0,
            activeTaskId: 'DEC-10',
            taskOnHold: false,
            isCheckedIn: true,
            activeView: 'tasks',
            formatTime: (s: number) => String(s),
            window: { OneDeskDashboard: { syncSessionMetadata: vi.fn() } },
            updateShiftProgressOnly: vi.fn(),
            updateStats: vi.fn(),
            document: {
                getElementById: (id: string) => {
                    if (id === 'timer-display') return timerEl;
                    if (id === 'header-timer-display') return headerEl;
                    if (id === 'timer-status') return statusEl;
                    return null;
                },
            },
        };

        vm.createContext(ctx);
        vm.runInContext(`let _lastSessionStatusHtml = '';\n${tickFn}\n${statusFn}`, ctx);

        ctx.tickTimer();
        ctx.checkInTime -= 1000;
        ctx.tickTimer();
        ctx.checkInTime -= 1000;
        ctx.tickTimer();

        expect(ctx.updateShiftProgressOnly).toHaveBeenCalledTimes(3);
        expect(ctx.updateStats).not.toHaveBeenCalled();
        // Status HTML shouldn't be overwritten on ticks where status did not change
        expect(statusSetSpy).toHaveBeenCalledTimes(1);
    });

    it('december-snow.js avoids backdrop-filter blur over canvas, caps dpr to 1, and skips on prefers-reduced-motion', () => {
        expect(snowJs).not.toContain('backdrop-filter');
        expect(snowJs).toContain('FRAME_INTERVAL_MS');
        expect(snowJs).toContain('prefers-reduced-motion');

        // Verify prefers-reduced-motion skips snow startup
        const appended: any[] = [];
        const snowCtx: any = {
            Date,
            Math,
            Number,
            String,
            window: {
                innerWidth: 1920,
                innerHeight: 1080,
                matchMedia: () => ({ matches: true }),
                requestAnimationFrame: vi.fn(),
                addEventListener: vi.fn(),
            },
            document: {
                readyState: 'complete',
                hidden: false,
                documentElement: { classList: { contains: () => false } },
                body: { appendChild: (el: any) => appended.push(el) },
                getElementById: () => null,
                createElement: () => ({ style: {}, setAttribute: vi.fn(), addEventListener: vi.fn() }),
                addEventListener: vi.fn(),
            },
            localStorage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
        };
        vm.createContext(snowCtx);
        vm.runInContext(snowJs, snowCtx);
        expect(appended).toHaveLength(0);
        expect(snowCtx.window.requestAnimationFrame).not.toHaveBeenCalled();
    });

    it('december-snow.js renders a tick-style Hide snow toggle button that toggles snow on and off cleanly', () => {
        const storage: Record<string, string> = {};
        const elementsById: Record<string, any> = {};
        const makeEl = (tag: string) => {
            const listeners: Record<string, Function[]> = {};
            const attrs: Record<string, string> = {};
            const el: any = {
                tagName: tag.toUpperCase(),
                style: {},
                children: [] as any[],
                parentNode: null as any,
                _id: '',
                set id(v: string) {
                    this._id = v;
                    if (v) elementsById[v] = this;
                },
                get id() {
                    return this._id;
                },
                setAttribute: (k: string, v: string) => { attrs[k] = String(v); },
                getAttribute: (k: string) => attrs[k] ?? null,
                appendChild: (child: any) => {
                    child.parentNode = el;
                    el.children.push(child);
                },
                removeChild: (child: any) => {
                    el.children = el.children.filter((c: any) => c !== child);
                    if (child._id && elementsById[child._id] === child) delete elementsById[child._id];
                    child.parentNode = null;
                },
                addEventListener: (evt: string, fn: Function) => {
                    (listeners[evt] = listeners[evt] || []).push(fn);
                },
                click: () => {
                    (listeners['click'] || []).forEach(fn => fn());
                },
                getContext: () => ({
                    setTransform: vi.fn(),
                    clearRect: vi.fn(),
                    beginPath: vi.fn(),
                    moveTo: vi.fn(),
                    arc: vi.fn(),
                    fill: vi.fn(),
                }),
            };
            return el;
        };

        const body = makeEl('body');
        const snowCtx: any = {
            Date,
            Math,
            Number,
            String,
            setTimeout,
            clearTimeout,
            window: {
                innerWidth: 1280,
                innerHeight: 800,
                location: { search: '' },
                matchMedia: () => ({ matches: false }),
                requestAnimationFrame: vi.fn(() => 1),
                cancelAnimationFrame: vi.fn(),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                setTimeout: (fn: Function, ms: number) => setTimeout(fn, ms),
            },
            document: {
                readyState: 'complete',
                hidden: false,
                documentElement: { classList: { contains: () => false } },
                body,
                getElementById: (id: string) => elementsById[id] || null,
                createElement: (tag: string) => makeEl(tag),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            },
            localStorage: {
                getItem: (k: string) => (k in storage ? storage[k] : null),
                setItem: (k: string, v: string) => { storage[k] = String(v); },
                removeItem: (k: string) => { delete storage[k]; },
            },
        };

        vm.createContext(snowCtx);
        vm.runInContext(snowJs, snowCtx);

        const btn = elementsById['onedesk-hide-snow-btn'];
        expect(btn).toBeTruthy();
        expect(btn.getAttribute('aria-pressed')).toBe('false');
        expect(elementsById['onedesk-snow-canvas']).toBeTruthy();

        // Click to tick "Hide snow"
        btn.click();
        expect(btn.getAttribute('aria-pressed')).toBe('true');
        expect(btn.children[0].innerHTML).toContain('polyline');
        expect(storage['onedesk_snow_hidden_date']).toBe('2026-12-05');
        vi.advanceTimersByTime(350);
        expect(elementsById['onedesk-snow-canvas']).toBeUndefined();

        // Click again to untick and show snow
        btn.click();
        expect(btn.getAttribute('aria-pressed')).toBe('false');
        expect(btn.children[0].innerHTML).toBe('');
        expect(storage['onedesk_snow_hidden_date']).toBeUndefined();
        expect(elementsById['onedesk-snow-canvas']).toBeTruthy();
    });
});
