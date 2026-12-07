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
            if (depth === 0) {
                return html.slice(startIdx, i + 1);
            }
        }
    }
    throw new Error(`Unclosed function body for ${fnSignature}`);
}

describe('Internal Recurring Tasks (Create, Edit, Delete)', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

    it('renders Recurring Tasks manager button, modal, and schedule fields in Add/Edit modals', () => {
        expect(html).toContain('onclick="openRecurringTasksModal()"');
        expect(html).toContain('id="recurringTasksModal"');
        expect(html).toContain('id="mt-internal-recurring"');
        expect(html).toContain('id="et-recurring"');
    });

    it('evaluates recurring schedules accurately with shouldRecurringTaskRunToday and formatRecurringFrequencyLabel', () => {
        const shouldRunFn = extractFunctionSource(html, 'function shouldRecurringTaskRunToday(');
        const formatLabelFn = extractFunctionSource(html, 'function formatRecurringFrequencyLabel(');

        const ctx: any = {
            window: {},
            todayIso: () => '2026-12-07', // Monday
            Date,
            Number,
            String,
            Math
        };
        ctx.window = ctx;
        vm.createContext(ctx);
        vm.runInContext(`${shouldRunFn}\n${formatLabelFn}`, ctx);

        // Daily
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'daily', active: true }, '2026-12-07')).toBe(true);
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'daily', active: true }, '2026-12-06')).toBe(true);
        expect(ctx.formatRecurringFrequencyLabel({ frequency: 'daily' })).toBe('Daily');

        // Weekdays: 2026-12-07 is Monday (1), 2026-12-06 is Sunday (0), 2026-12-05 is Saturday (6)
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'weekdays', active: true }, '2026-12-07')).toBe(true);
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'weekdays', active: true }, '2026-12-06')).toBe(false);
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'weekdays', active: true }, '2026-12-05')).toBe(false);
        expect(ctx.formatRecurringFrequencyLabel({ frequency: 'weekdays' })).toBe('Weekdays');

        // Weekly: Monday = 1
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'weekly', dayOfWeek: 1, active: true }, '2026-12-07')).toBe(true);
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'weekly', dayOfWeek: 3, active: true }, '2026-12-07')).toBe(false);
        expect(ctx.formatRecurringFrequencyLabel({ frequency: 'weekly', dayOfWeek: 3 })).toBe('Weekly (Wed)');

        // Monthly: 31st clamps to 30 in April and 28 in Feb
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'monthly', dayOfMonth: 7, active: true }, '2026-12-07')).toBe(true);
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'monthly', dayOfMonth: 31, active: true }, '2026-04-30')).toBe(true);
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'monthly', dayOfMonth: 31, active: true }, '2026-02-28')).toBe(true);
        expect(ctx.formatRecurringFrequencyLabel({ frequency: 'monthly', dayOfMonth: 15 })).toBe('Monthly (Day 15)');

        // Inactive or deleted
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'daily', active: false }, '2026-12-07')).toBe(false);
        expect(ctx.shouldRecurringTaskRunToday({ frequency: 'daily', deleted: true }, '2026-12-07')).toBe(false);
    });

    it('creates, edits, and deletes both custom and built-in recurring tasks cleanly', async () => {
        const shouldRunFn = extractFunctionSource(html, 'function shouldRecurringTaskRunToday(');
        const getAllFn = extractFunctionSource(html, 'function getAllManagedRecurringItems(');
        const saveFormFn = extractFunctionSource(html, 'async function saveRecurringTaskForm(');
        const delModalFn = extractFunctionSource(html, 'async function deleteRecurringTaskFromModal(');
        const delManualFn = extractFunctionSource(html, 'async function deleteManualTask(');
        const delInternalFn = extractFunctionSource(html, 'async function deleteInternalTask(');

        const dbStore: Record<string, any> = {};
        const removedPaths: string[] = [];
        const storage: Record<string, string> = {};
        const toast = vi.fn();

        const formValues: Record<string, string> = {
            'rec-edit-id': '',
            'rec-edit-source': 'custom',
            'rec-title': 'Weekly SEO Audit',
            'rec-client': 'Vilpower',
            'rec-assignee': 'ajith@vilpower.com',
            'rec-priority': 'High',
            'rec-frequency': 'weekly',
            'rec-recurring-dow': '1',
            'rec-recurring-dom': '7',
            'rec-description': 'Check rankings and broken links'
        };

        const ctx: any = {
            window: {} as any,
            document: {
                getElementById: (id: string) => {
                    if (id in formValues) {
                        return {
                            get value() { return formValues[id]; },
                            set value(v: string) { formValues[id] = v; }
                        };
                    }
                    if (id === 'rec-form-panel') return { classList: { add: vi.fn(), remove: vi.fn() } };
                    if (id === 'et-id') return { value: '' };
                    if (id === 'editTaskModal') return { open: false, close: vi.fn() };
                    return null;
                }
            },
            localStorage: {
                setItem: (k: string, v: string) => { storage[k] = v; },
                getItem: (k: string) => storage[k] ?? null
            },
            customRecurringTasks: {},
            recurringOverrides: {},
            tasks: [
                {
                    id: 'A-CLIENTME-0',
                    desc: 'Client Message',
                    client: 'Internal',
                    priority: 'Medium',
                    status: 'To do',
                    assignee: 'Ajith',
                    assigneeEmail: 'ajith@vilpower.com',
                    userId: 'ajith@vilpower.com',
                    manual: true,
                    taskType: 'internal',
                    ajithTask: true,
                    duedate: '2026-12-07'
                }
            ],
            dailyPlans: {},
            activeTaskId: null,
            activeView: 'tasks',
            currentUser: { email: 'nanjil@vilpower.com', name: 'Nanjil' },
            allUsersMap: new Map([
                ['ajith@vilpower.com', { email: 'ajith@vilpower.com', name: 'Ajith' }]
            ]),
            todayIso: () => '2026-12-07',
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            isSameTaskId: (a: any, b: any) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(),
            isInternalTask: (t: any) => !!(t?.manual || t?.taskType === 'internal'),
            isMorningLearningTask: (t: any) => !!(t?.learningSession || String(t?.id || '').startsWith('LEARN-')),
            isDailyRecurringTask: (t: any) => !!(t?.recurring || t?.ajithTask || t?.murugeshTask || t?.palaniTask),
            assigneeName: (t: any) => t?.assignee || 'Unassigned',
            isInternalTabActive: () => true,
            mergeTasksById: (list: any[]) => {
                const map = new Map();
                for (const item of list) {
                    if (item && item.id && !map.has(item.id)) map.set(item.id, item);
                }
                return Array.from(map.values());
            },
            PerfOptimizer: { invalidateCache: vi.fn(), queueRender: (fn: () => void) => fn() },
            renderTasks: vi.fn(),
            renderInternalTasks: vi.fn(),
            renderRecurringTasksModalList: vi.fn(),
            closeRecurringTaskForm: vi.fn(),
            updateStats: vi.fn(),
            populateClientFilter: vi.fn(),
            populateInternalClientFilter: vi.fn(),
            populateInternalAssigneeFilter: vi.fn(),
            confirm: () => true,
            toast,
            db: {},
            ref: (_db: any, p: string) => p,
            set: async (p: string, val: any) => { dbStore[p] = val; },
            update: async (p: string, val: any) => { dbStore[p] = { ...(dbStore[p] || {}), ...val }; },
            remove: async (p: string) => { removedPaths.push(p); delete dbStore[p]; },
            Set, Map, Object, Array, String, Number, Date, Math, JSON, Promise, Boolean, console
        };
        ctx.window = ctx;

        vm.createContext(ctx);
        vm.runInContext(
            `${shouldRunFn}\n${getAllFn}\n${saveFormFn}\n${delModalFn}\n${delManualFn}\n${delInternalFn}\nthis.deleteManualTask=deleteManualTask;\nthis.deleteInternalTask=deleteInternalTask;`,
            ctx
        );

        // 1. Create a new custom recurring task
        await ctx.saveRecurringTaskForm();
        const createdIds = Object.keys(ctx.customRecurringTasks);
        expect(createdIds.length).toBe(1);
        const recId = createdIds[0];
        expect(recId.startsWith('REC-')).toBe(true);
        expect(dbStore[`worksync/recurring_tasks/${recId}`].desc).toBe('Weekly SEO Audit');
        expect(dbStore[`worksync/recurring_tasks/${recId}`].frequency).toBe('weekly');
        expect(dbStore[`worksync/manual_tasks/ajith_vilpower_com/${recId}`].recurring).toBe(true);
        expect(ctx.tasks.some((t: any) => t.id === recId && t.desc === 'Weekly SEO Audit')).toBe(true);

        // 2. Edit an existing built-in recurring task (A-CLIENTME-0)
        formValues['rec-edit-id'] = 'A-CLIENTME-0';
        formValues['rec-edit-source'] = 'builtin';
        formValues['rec-title'] = 'Client Message Updated';
        formValues['rec-client'] = 'NTT';
        formValues['rec-frequency'] = 'weekdays';
        await ctx.saveRecurringTaskForm();

        expect(ctx.recurringOverrides['A-CLIENTME-0'].customEdited).toBe(true);
        expect(ctx.recurringOverrides['A-CLIENTME-0'].desc).toBe('Client Message Updated');
        expect(dbStore['worksync/recurring_overrides/A-CLIENTME-0'].customEdited).toBe(true);
        const updatedBuiltin = ctx.tasks.find((t: any) => t.id === 'A-CLIENTME-0');
        expect(updatedBuiltin.desc).toBe('Client Message Updated');
        expect(updatedBuiltin.client).toBe('NTT');
        expect(updatedBuiltin.recurringFreq).toBe('weekdays');

        // 3. Delete the built-in recurring task via deleteInternalTask
        await ctx.deleteInternalTask('A-CLIENTME-0');
        expect(ctx.tasks.some((t: any) => t.id === 'A-CLIENTME-0')).toBe(false);
        expect(ctx.recurringOverrides['A-CLIENTME-0'].deleted).toBe(true);
        expect(dbStore['worksync/recurring_overrides/A-CLIENTME-0'].deleted).toBe(true);

        // 4. Delete the custom recurring task via deleteRecurringTaskFromModal
        await ctx.deleteRecurringTaskFromModal(recId, 'custom');
        expect(ctx.customRecurringTasks[recId]).toBeUndefined();
        expect(ctx.tasks.some((t: any) => t.id === recId)).toBe(false);
        expect(removedPaths).toContain(`worksync/recurring_tasks/${recId}`);
        expect(removedPaths).toContain(`worksync/manual_tasks/ajith_vilpower_com/${recId}`);
    });
});
