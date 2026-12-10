import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function extractFunctionSource(html: string, fnSignature: string): string {
    const startIdx = html.indexOf(fnSignature);
    if (startIdx === -1) throw new Error(`Could not find ${fnSignature}`);
    const braceStart = html.indexOf('{', startIdx);
    let depth = 0;
    for (let i = braceStart; i < html.length; i++) {
        const ch = html[i];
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

describe('Daily Plan Month Scoping & December Task Visibility', () => {
    const indexPath = path.resolve(process.cwd(), 'index.html');
    const html = fs.readFileSync(indexPath, 'utf8');

    it('parses all inline <script> blocks in index.html without syntax errors', () => {
        const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
        let match: RegExpExecArray | null;
        let scriptCount = 0;
        while ((match = re.exec(html)) !== null) {
            const attrs = match[1] || '';
            const code = match[2];
            if (!code.trim()) continue;
            let clean = code
                .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
                .replace(/^\s*import\s+['"][^'"]+['"];?/gm, '');
            if (/type\s*=\s*["']module["']/i.test(attrs)) {
                clean = `async function __moduleWrapper__() {\n${clean}\n}`;
            }
            expect(() => new vm.Script(clean, { filename: `inline-${scriptCount}.js` })).not.toThrow();
            scriptCount++;
        }
        expect(scriptCount).toBeGreaterThan(0);
    });

    describe('Extracted index.html Daily Plan functions', () => {
        let context: any;
        let elements: Record<string, any>;

        beforeEach(() => {
            elements = {
                'ap-task-list': { innerHTML: '' },
                'ap-user': { value: 'karthikavilpower@gmail.com' },
                'ap-task-search': { value: '' },
                'ap-client-filter': { value: '' },
                'ap-status-filter': { value: '' },
                'ap-type-filter': { value: '' },
                'ap-due-from': { value: '' },
                'ap-due-to': { value: '' },
                'ap-date': { value: '2026-12-02' },
                'dp-date': { value: '2026-12-02' }
            };

            const stdMapMatch = html.match(/const STANDARD_JIRA_MONTH_NUM\s*=\s*\{[\s\S]*?\};/);
            if (!stdMapMatch) throw new Error('STANDARD_JIRA_MONTH_NUM not found');
            const isCurFn = extractFunctionSource(html, 'function isCurrentMonthTask(');
            const filterApFn = extractFunctionSource(html, 'function filterAssignPlanTasks(');
            const collectDpFn = extractFunctionSource(html, 'function collectDailyPlanTasksForUser(');
            const collectTodayFn = extractFunctionSource(html, 'function collectAllTodayTasksForUser(');
            const taskMapFn = extractFunctionSource(html, 'function dailyPlanTaskMap(');

            const scriptCode = `
                ${stdMapMatch[0]}
                ${isCurFn}
                ${filterApFn}
                ${taskMapFn}
                ${collectDpFn}
                ${collectTodayFn}
                this.isCurrentMonthTask = isCurrentMonthTask;
                this.filterAssignPlanTasks = filterAssignPlanTasks;
                this.collectDailyPlanTasksForUser = collectDailyPlanTasksForUser;
                this.collectAllTodayTasksForUser = collectAllTodayTasksForUser;
            `;

            context = {
                window: {} as any,
                document: {
                    getElementById: (id: string) => elements[id] || null
                },
                todayIso: () => '2026-12-02',
                jiraProjectMappings: [
                    { id: 'map-nov', projectKey: 'NOV', month: 11, monthName: 'November', year: '2026', isActive: true },
                    { id: 'map-oct', projectKey: 'OCT', month: 10, monthName: 'October', year: '2026', isActive: false, forReportingOnly: true }
                ],
                JIRA: { projectKey: 'NOV', projectKeys: ['NOV', 'OCT'] },
                tasks: [],
                strategyEvents: {},
                dailyPlans: {},
                activeTaskId: null,
                currentUser: { email: 'nanjil@vilpower.com' },
                allUsersMap: new Map([
                    ['karthikavilpower@gmail.com', { email: 'karthikavilpower@gmail.com', name: 'Karthika K' }]
                ]),
                eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
                isDone: (s: string) => ['done', 'completed', 'posted'].includes(String(s || '').toLowerCase()),
                isInternalDone: (s: string) => ['done', 'completed'].includes(String(s || '').toLowerCase()),
                isInternalTask: (t: any) => !!(t?.manual || t?.taskType === 'internal'),
                isMorningLearningTask: () => false,
                isLearningTask: () => false,
                isActualThumbnailTask: (t: any) => String(t?.desc || '').toLowerCase().includes('thumbnail'),
                isDailyPlanCompletedTask: (s: string) => ['done', 'completed', 'posted', 'quality check'].includes(String(s || '').toLowerCase()),
                isDailyPlanBeforeQcStatus: (s: string) => !['done', 'completed', 'posted', 'quality check'].includes(String(s || '').toLowerCase()),
                DAILY_PLAN_AUTO_INCLUDE_STATUSES: ['Rework Designs', 'Rework', 'Thumbnail Waiting', 'Thumbnail'],
                INTERNAL_DAILY_PLAN_AUTO_INCLUDE_STATUSES: ['To do', 'In Progress', 'Hold', 'Rework'],
                taskEligibleForDailyPlanAllocation: (t: any) => {
                    if (!t) return false;
                    const s = String(t.status || '').trim().toLowerCase();
                    return !['cancelled', 'wont do', "won't do", 'closed', 'resolved', 'completed', 'done', 'posted'].includes(s);
                },
                assigneeMatches: (t: any, email: string) => {
                    const e = String(email || '').toLowerCase();
                    return [t?.assigneeEmail, t?.userId, t?.owner, t?.assignee].some(v => String(v || '').toLowerCase() === e)
                        || (e.includes('karthika') && String(t?.assignee || '').toLowerCase().includes('karthika'));
                },
                assigneeName: (t: any) => t?.assignee || t?.assigneeEmail || t?.owner || 'Unassigned',
                calculateDueDate4DaysBefore: (d: string) => {
                    const [y, m, day] = d.split('-').map(Number);
                    const dt = new Date(y, m - 1, day);
                    dt.setDate(dt.getDate() - 4);
                    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
                },
                escapeHtml: (s: any) => String(s ?? ''),
                renderTaskNameHtml: (t: any) => `<p>${t.desc}</p>`,
                formatTaskDueDate: (d: string) => d || '',
                Date,
                Set,
                Map,
                Array,
                Object,
                String,
                Number,
                parseInt
            };
            context.window = context;

            vm.createContext(context);
            vm.runInContext(scriptCode, context);
        });

        it('blocks SEP, OCT, and NOV tasks in December while allowing DEC tasks even when only OCT/NOV are in Config', () => {
            expect(context.isCurrentMonthTask({ id: 'SEP-1188', duedate: '2026-09-17' }, '2026-12-02', true)).toBe(false);
            expect(context.isCurrentMonthTask({ id: 'OCT-101', duedate: '2026-10-15' }, '2026-12-02', true)).toBe(false);
            expect(context.isCurrentMonthTask({ id: 'NOV-500', duedate: '2026-11-25' }, '2026-12-02', true)).toBe(false);
            // DEC-1822 with 29 Nov due date (4 days before Dec 3 post date)
            expect(context.isCurrentMonthTask({ id: 'DEC-1822', duedate: '2026-11-29' }, '2026-12-02', true)).toBe(true);
            expect(context.isCurrentMonthTask({ id: 'DEC-1822', duedate: '2026-11-29' }, '2026-12-02', false)).toBe(true);
        });

        it('supports DEC mapping configured with year="all" ("Any Year") and unlinked Firebase push-ID strategy events', () => {
            context.jiraProjectMappings.push({
                id: 'map-DEC-12-all',
                projectKey: 'DEC',
                month: 12,
                monthName: 'December',
                year: 'all',
                isActive: true
            });
            expect(context.isCurrentMonthTask({ id: 'DEC-1822', duedate: '2026-11-29' }, '2026-12-02', false)).toBe(true);
            // Firebase push ID starting with '-' for a Dec post with Nov 29 due date
            expect(context.isCurrentMonthTask({
                id: '-OgX123abc',
                isStrategyEvent: true,
                postDate: '2026-12-03',
                duedate: '2026-11-29'
            }, '2026-12-02', true)).toBe(true);
            // Firebase push ID for a September strategy event must be rejected in December
            expect(context.isCurrentMonthTask({
                id: '-OsepOld123',
                isStrategyEvent: true,
                postDate: '2026-09-21',
                duedate: '2026-09-17'
            }, '2026-12-02', true)).toBe(false);
        });

        it('excludes SEP-1188 from strategyEvents in Assign Task modal and keeps December tasks even with duplicate titles or >200 older tasks', () => {
            // Simulate 210 old NOV/OCT tasks plus 2 DEC tasks
            const oldTasks = Array.from({ length: 210 }, (_, idx) => ({
                id: `NOV-${100 + idx}`,
                desc: `Nov Task ${idx}`,
                status: 'To Do',
                client: 'IVN',
                assignee: 'Karthika',
                assigneeEmail: 'karthikavilpower@gmail.com',
                duedate: '2026-11-15'
            }));
            oldTasks.push({
                id: 'NOV-999',
                desc: 'Rice Poster 1',
                status: 'To Do',
                client: 'IVN',
                assignee: 'Karthika',
                assigneeEmail: 'karthikavilpower@gmail.com',
                duedate: '2026-11-10'
            });
            oldTasks.push({
                id: 'DEC-1822',
                desc: 'Rice Poster 1',
                status: 'To Do',
                client: 'IVN',
                assignee: 'Karthika',
                assigneeEmail: 'karthikavilpower@gmail.com',
                duedate: '2026-11-29'
            });
            context.tasks = oldTasks;

            context.strategyEvents = {
                '-OsepEvt': {
                    jiraId: 'SEP-1188',
                    title: 'Chengalpattu Rice Poster 2',
                    status: 'To Do',
                    client: 'IVN',
                    owner: 'karthikavilpower@gmail.com',
                    date: '2026-09-21'
                },
                '-OdecEvtSameTitleDiffClient': {
                    title: 'Rice Poster 1',
                    status: 'To Do',
                    client: 'SKM',
                    owner: 'karthikavilpower@gmail.com',
                    date: '2026-12-10'
                },
                '-OdecEvtUnlinked': {
                    jiraId: 'DEC-1900',
                    title: 'December Special Poster',
                    status: 'To Do',
                    client: 'IVN',
                    owner: 'karthikavilpower@gmail.com',
                    date: '2026-12-20'
                }
            };

            context.filterAssignPlanTasks();
            const rendered = elements['ap-task-list'].innerHTML;

            expect(rendered).not.toContain('SEP-1188');
            expect(rendered).not.toContain('NOV-100');
            expect(rendered).toContain('DEC-1822');
            expect(rendered).toContain('DEC-1900');
            expect(rendered).toContain('-OdecEvtSameTitleDiffClient');
        });

        it('shows assigned and auto-included December tasks in collectDailyPlanTasksForUser and blocks September tasks', () => {
            context.tasks = [
                {
                    id: 'DEC-1822',
                    desc: 'Rice Poster 1',
                    status: 'To Do',
                    client: 'IVN',
                    assignee: 'Karthika',
                    assigneeEmail: 'karthikavilpower@gmail.com',
                    duedate: '2026-11-29'
                },
                {
                    id: 'DEC-1850',
                    desc: 'Thumbnail - Pongal Video',
                    status: 'Thumbnail Waiting',
                    client: 'IVN',
                    assignee: 'Karthika',
                    assigneeEmail: 'karthikavilpower@gmail.com',
                    duedate: '2026-12-05'
                },
                {
                    id: 'DEC-1851',
                    desc: 'Thumbnail - New Video To Do',
                    status: 'To Do',
                    client: 'IVN',
                    assignee: 'Karthika',
                    assigneeEmail: 'karthikavilpower@gmail.com',
                    duedate: '2026-12-05'
                },
                {
                    id: 'NOV-400',
                    desc: 'Old Nov Thumbnail',
                    status: 'Thumbnail Waiting',
                    client: 'IVN',
                    assignee: 'Karthika',
                    assigneeEmail: 'karthikavilpower@gmail.com',
                    duedate: '2026-11-20'
                }
            ];
            context.strategyEvents = {
                '-OsepEvt': {
                    jiraId: 'SEP-1188',
                    title: 'Chengalpattu Rice Poster 2',
                    status: 'To Do',
                    client: 'IVN',
                    owner: 'karthikavilpower@gmail.com',
                    date: '2026-09-21'
                }
            };
            context.dailyPlans = {
                karthikavilpower_gmail_com: {
                    'DEC-1822': { date: '2026-12-02', assignedBy: 'nanjil@vilpower.com', assignedAt: Date.now() },
                    'SEP-1188': { date: '2026-12-02', assignedBy: 'nanjil@vilpower.com', assignedAt: Date.now() }
                }
            };

            const rows = context.collectDailyPlanTasksForUser('karthikavilpower@gmail.com', '2026-12-02');
            const ids = rows.map((r: any) => r.id);

            expect(ids).toContain('DEC-1822');
            expect(ids).toContain('DEC-1850');
            expect(ids).not.toContain('DEC-1851');
            expect(ids).not.toContain('SEP-1188');
            expect(ids).not.toContain('NOV-400');
        });

        it('carries over DEC-1822 planned in late Nov into Dec Daily Plan while blocking old internal/Sep tasks', () => {
            context.tasks = [
                {
                    id: 'DEC-1822',
                    desc: 'Rice Poster 1',
                    status: 'To Do',
                    client: 'IVN',
                    assignee: 'Karthika',
                    assigneeEmail: 'karthikavilpower@gmail.com',
                    duedate: '2026-11-29'
                },
                {
                    id: 'SEP-26-001',
                    desc: 'Old Sep Internal Task',
                    status: 'To do',
                    client: 'Internal',
                    assigneeEmail: 'karthikavilpower@gmail.com',
                    manual: true,
                    taskType: 'internal'
                },
                {
                    id: 'DEC-26-001',
                    desc: 'New Dec Internal Task',
                    status: 'To do',
                    client: 'Internal',
                    assigneeEmail: 'karthikavilpower@gmail.com',
                    manual: true,
                    taskType: 'internal'
                }
            ];
            context.dailyPlans = {
                karthikavilpower_gmail_com: {
                    'DEC-1822': { date: '2026-11-29', assignedBy: 'nanjil@vilpower.com', assignedAt: Date.now() },
                    'SEP-1188': { date: '2026-09-17', assignedBy: 'nanjil@vilpower.com', assignedAt: Date.now() }
                }
            };

            const dpRows = context.collectDailyPlanTasksForUser('karthikavilpower@gmail.com', '2026-12-02');
            const dpIds = dpRows.map((r: any) => r.id);
            expect(dpIds).toContain('DEC-1822');
            expect(dpIds).toContain('DEC-26-001');
            expect(dpIds).not.toContain('SEP-26-001');
            expect(dpIds).not.toContain('SEP-1188');

            const todayRows = context.collectAllTodayTasksForUser('karthikavilpower@gmail.com', '2026-12-02');
            const todayIds = todayRows.map((r: any) => r.id);
            expect(todayIds).toContain('DEC-1822');
            expect(todayIds).toContain('DEC-26-001');
            expect(todayIds).not.toContain('SEP-26-001');
            expect(todayIds).not.toContain('SEP-1188');
        });
    });
});
