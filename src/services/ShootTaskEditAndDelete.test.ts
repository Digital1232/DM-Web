import { describe, it, expect, vi } from 'vitest';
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
            if (depth === 0) return html.slice(startIdx, i + 1);
        }
    }
    throw new Error(`Unclosed function body for ${fnSignature}`);
}

describe('Edit Shoot Task - Multi-Assignee Add/Remove & Group Delete', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

    it('renders shoot crew editor and delete button controls in editTaskModal', () => {
        expect(html).toContain('id="et-shoot-assignees-wrap"');
        expect(html).toContain('id="et-shoot-assigned-pills"');
        expect(html).toContain('id="et-shoot-assignees"');
        expect(html).toContain('id="et-delete-label"');
        expect(html).toContain('window.syncEditShootAssignedPills = syncEditShootAssignedPills');
        expect(html).toContain('window.removeShootAssigneeFromEdit = removeShootAssigneeFromEdit');
    });

    it('adds new users, removes unchecked users, and updates remaining users in submitTaskUpdate', async () => {
        const normFn = extractFunctionSource(html, 'function normalizeShootAssigneeEmail(');
        const submitFn = extractFunctionSource(html, 'async function submitTaskUpdate(');

        const removedPaths: string[] = [];
        const updatedWrites: Array<{ path: string; data: any }> = [];
        const setWrites: Array<{ path: string; data: any }> = [];
        const storage: Record<string, string> = {};
        const toast = vi.fn();

        // Simulate Ajith checked off, Barath kept, Sneha newly added
        const checkedBoxes = [
            { value: 'barathvilpower@gmail.com' },
            { value: 'snehavilpower@gmail.com' }
        ];

        const fieldValues: Record<string, string> = {
            'et-id': 'M-SHOOT-100-0',
            'et-title': 'December - Monthly Shoot',
            'et-client': 'Einstein',
            'et-status': 'Shoot Planned',
            'et-priority': 'High',
            'et-created-date': '2026-12-02',
            'et-duedate': '2026-12-03',
            'et-shoot-time': '09:30',
            'et-description': 'Outdoor shoot',
            'et-assignee': 'ajithvilpower@gmail.com'
        };

        const ctx: any = {
            Date,
            String,
            Number,
            Set,
            Map,
            Array,
            Object,
            Promise,
            Boolean,
            Math,
            currentUser: { email: 'nanjil@vilpower.com' },
            activeTaskId: null,
            activeView: 'shoots',
            isEndingTask: false,
            allUsersMap: new Map([
                ['ajithvilpower@gmail.com', { email: 'ajithvilpower@gmail.com', name: 'Ajith' }],
                ['barathvilpower@gmail.com', { email: 'barathvilpower@gmail.com', name: 'Barath Magesh M' }],
                ['snehavilpower@gmail.com', { email: 'snehavilpower@gmail.com', name: 'Sneha S' }]
            ]),
            knownUserByEmail: (e: string) => ({ email: e, name: e }),
            window: { currentTaskAttachments: [] },
            document: {
                getElementById: (id: string) => {
                    if (id === 'editTaskModal') return { open: true, close: vi.fn() };
                    return id in fieldValues ? { value: fieldValues[id] } : null;
                },
                querySelectorAll: (sel: string) => {
                    if (sel.includes('et_shoot_assignee')) return checkedBoxes;
                    return [];
                }
            },
            localStorage: {
                getItem: (k: string) => storage[k] ?? null,
                setItem: (k: string, v: string) => { storage[k] = v; }
            },
            db: {},
            ref: (_db: any, p: string) => p,
            remove: (p: string) => { removedPaths.push(p); return Promise.resolve(); },
            update: (p: string, data: any) => { updatedWrites.push({ path: p, data }); return Promise.resolve(); },
            set: (p: string, data: any) => { setWrites.push({ path: p, data }); return Promise.resolve(); },
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            isSameTaskId: (a: any, b: any) => String(a || '').toLowerCase() === String(b || '').toLowerCase(),
            isInternalTask: () => true,
            isMorningLearningTask: () => false,
            isDone: () => false,
            isInternalDone: () => false,
            todayIso: () => '2026-12-02',
            localTodayYmd: () => '2026-12-02',
            toLocalDateFromVal: (v: any) => (typeof v === 'string' ? v.slice(0, 10) : '2026-12-02'),
            mergeTasksById: (arr: any[]) => {
                const m = new Map<string, any>();
                arr.forEach(t => m.set(t.id, t));
                return Array.from(m.values());
            },
            PerfOptimizer: { invalidateCache: vi.fn(), queueRender: (fn: () => void) => fn() },
            renderTasks: vi.fn(),
            renderInternalTasks: vi.fn(),
            renderShootCalendar: vi.fn(),
            renderDailyPlan: vi.fn(),
            updateStats: vi.fn(),
            populateInternalAssigneeFilter: vi.fn(),
            populateAssigneeFilter: vi.fn(),
            populateClientFilter: vi.fn(),
            isInternalTabActive: () => false,
            isDailyPlanTabActive: () => false,
            dailyPlans: {
                ajithvilpower_gmail_com: { 'M-SHOOT-100-0': { date: '2026-12-03' } }
            },
            tasks: [
                {
                    id: 'M-SHOOT-100-0',
                    desc: 'December - Monthly Shoot',
                    client: 'Einstein',
                    status: 'Shoot Planned',
                    priority: 'High',
                    assignee: 'Ajith',
                    assigneeEmail: 'ajithvilpower@gmail.com',
                    userId: 'ajithvilpower@gmail.com',
                    _firebaseOwnerKey: 'ajithvilpower_gmail_com',
                    shootPlan: true,
                    shootGroupId: 'SHOOT-100',
                    manual: true,
                    createdAt: 1796194341950
                },
                {
                    id: 'M-SHOOT-100-1',
                    desc: 'December - Monthly Shoot',
                    client: 'Einstein',
                    status: 'Shoot Planned',
                    priority: 'High',
                    assignee: 'Barath Magesh M',
                    assigneeEmail: 'barathvilpower@gmail.com',
                    userId: 'barathvilpower@gmail.com',
                    _firebaseOwnerKey: 'barathvilpower_gmail_com',
                    shootPlan: true,
                    shootGroupId: 'SHOOT-100',
                    manual: true,
                    createdAt: 1796194341950
                }
            ],
            toast
        };

        vm.createContext(ctx);
        vm.runInContext(`${normFn}\n${submitFn}`, ctx);
        await ctx.submitTaskUpdate();

        // Ajith removed from manual_tasks and daily_plans
        expect(removedPaths).toContain('worksync/manual_tasks/ajithvilpower_gmail_com/M-SHOOT-100-0');
        expect(removedPaths).toContain('worksync/daily_plans/ajithvilpower_gmail_com/M-SHOOT-100-0');

        // Barath updated
        expect(updatedWrites.some(w => w.path === 'worksync/manual_tasks/barathvilpower_gmail_com/M-SHOOT-100-1')).toBe(true);

        // Sneha added as M-SHOOT-100-2
        expect(setWrites).toHaveLength(1);
        expect(setWrites[0].path).toBe('worksync/manual_tasks/snehavilpower_gmail_com/M-SHOOT-100-2');
        expect(setWrites[0].data.shootGroupId).toBe('SHOOT-100');

        const remainingIds = ctx.tasks.map((t: any) => t.id).sort();
        expect(remainingIds).toEqual(['M-SHOOT-100-1', 'M-SHOOT-100-2']);
        expect(toast).toHaveBeenCalledWith('Shoot updated successfully', 'success');
    });

    it('deletes the entire shoot group when Delete is clicked from Edit Shoot modal', async () => {
        const delFn = extractFunctionSource(html, 'async function deleteManualTask(');
        const removedPaths: string[] = [];
        const storage: Record<string, string> = {};

        const ctx: any = {
            Date, String, Set, Array, Object, Promise, Boolean,
            currentUser: { email: 'nanjil@vilpower.com' },
            activeTaskId: null,
            activeView: 'shoots',
            confirm: () => true,
            toast: vi.fn(),
            db: {},
            ref: (_db: any, p: string) => p,
            remove: (p: string) => { removedPaths.push(p); return Promise.resolve(); },
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            isSameTaskId: (a: any, b: any) => String(a || '').toLowerCase() === String(b || '').toLowerCase(),
            isInternalTask: () => true,
            isMorningLearningTask: () => false,
            isInternalTabActive: () => false,
            isDailyPlanTabActive: () => false,
            PerfOptimizer: { invalidateCache: vi.fn(), queueRender: (fn: () => void) => fn() },
            renderTasks: vi.fn(),
            renderInternalTasks: vi.fn(),
            renderShootCalendar: vi.fn(),
            renderDailyPlan: vi.fn(),
            updateStats: vi.fn(),
            populateClientFilter: vi.fn(),
            populateInternalClientFilter: vi.fn(),
            localStorage: {
                getItem: (k: string) => storage[k] ?? null,
                setItem: (k: string, v: string) => { storage[k] = v; }
            },
            document: {
                getElementById: (id: string) => {
                    if (id === 'et-id') return { value: 'M-SHOOT-100-0' };
                    if (id === 'editTaskModal') return { open: true, close: vi.fn() };
                    return null;
                }
            },
            dailyPlans: {
                ajithvilpower_gmail_com: { 'M-SHOOT-100-0': { date: '2026-12-03' } },
                barathvilpower_gmail_com: { 'M-SHOOT-100-1': { date: '2026-12-03' } }
            },
            tasks: [
                { id: 'M-SHOOT-100-0', desc: 'Monthly Shoot', manual: true, shootGroupId: 'SHOOT-100', userId: 'ajithvilpower@gmail.com', _firebaseOwnerKey: 'ajithvilpower_gmail_com' },
                { id: 'M-SHOOT-100-1', desc: 'Monthly Shoot', manual: true, shootGroupId: 'SHOOT-100', userId: 'barathvilpower@gmail.com', _firebaseOwnerKey: 'barathvilpower_gmail_com' },
                { id: 'DEC-26-001', desc: 'Other Task', manual: true, userId: 'ajithvilpower@gmail.com' }
            ]
        };

        vm.createContext(ctx);
        vm.runInContext(delFn, ctx);
        await ctx.deleteManualTask();

        expect(removedPaths).toContain('worksync/manual_tasks/ajithvilpower_gmail_com/M-SHOOT-100-0');
        expect(removedPaths).toContain('worksync/manual_tasks/barathvilpower_gmail_com/M-SHOOT-100-1');
        expect(removedPaths).toContain('worksync/daily_plans/ajithvilpower_gmail_com/M-SHOOT-100-0');
        expect(removedPaths).toContain('worksync/daily_plans/barathvilpower_gmail_com/M-SHOOT-100-1');
        expect(ctx.tasks.map((t: any) => t.id)).toEqual(['DEC-26-001']);
    });
});
