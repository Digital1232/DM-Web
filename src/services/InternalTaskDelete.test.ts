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

describe('Internal Task Delete Option', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

    it('renders delete buttons in Internal Tasks views and deletes internal tasks cleanly', async () => {
        expect(html).toContain('deleteInternalTask(');
        expect(html).toContain('window.deleteInternalTask = deleteInternalTask');

        const delManualFn = extractFunctionSource(html, 'async function deleteManualTask(');
        const delInternalFn = extractFunctionSource(html, 'async function deleteInternalTask(');

        const removedPaths: string[] = [];
        const storage: Record<string, string> = {};
        const editClose = vi.fn();
        const toast = vi.fn();

        const ctx: any = {
            window: {} as any,
            document: {
                getElementById: (id: string) => {
                    if (id === 'et-id') return { value: '' };
                    if (id === 'editTaskModal') return { open: false, close: editClose };
                    return null;
                }
            },
            localStorage: {
                setItem: (k: string, v: string) => { storage[k] = v; },
                getItem: (k: string) => storage[k] ?? null
            },
            tasks: [
                {
                    id: 'DEC-26-001',
                    desc: 'Internal Review Meeting',
                    taskType: 'internal',
                    manual: false,
                    userId: 'karthikavilpower@gmail.com',
                    assigneeEmail: 'karthikavilpower@gmail.com',
                    _firebaseOwnerKey: 'karthikavilpower_gmail_com'
                },
                {
                    id: 'DEC-1822',
                    desc: 'Jira Task',
                    taskType: 'jira',
                    manual: false
                },
                {
                    id: 'LEARN-karthikavilpower_gmail_com',
                    desc: 'Morning Learning',
                    taskType: 'internal',
                    manual: true,
                    learningSession: true
                }
            ],
            dailyPlans: {
                karthikavilpower_gmail_com: {
                    'DEC-26-001': { date: '2026-12-02' }
                }
            },
            activeTaskId: null,
            activeView: 'tasks',
            currentUser: { email: 'nanjil@vilpower.com' },
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            isSameTaskId: (a: any, b: any) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(),
            isInternalTask: (t: any) => !!(t?.manual || t?.taskType === 'internal'),
            isMorningLearningTask: (t: any) => !!(t?.learningSession || String(t?.id || '').startsWith('LEARN-')),
            isInternalTabActive: () => true,
            isDailyPlanTabActive: () => false,
            PerfOptimizer: {
                invalidateCache: vi.fn(),
                queueRender: (fn: () => void) => fn()
            },
            renderTasks: vi.fn(),
            renderInternalTasks: vi.fn(),
            renderDailyPlan: vi.fn(),
            updateStats: vi.fn(),
            populateClientFilter: vi.fn(),
            populateInternalClientFilter: vi.fn(),
            confirm: () => true,
            toast,
            db: {},
            ref: (_db: any, p: string) => p,
            remove: async (p: string) => { removedPaths.push(p); },
            Set,
            Object,
            Array,
            String,
            JSON,
            Promise,
            console
        };
        ctx.window = ctx;

        vm.createContext(ctx);
        vm.runInContext(`${delManualFn}\n${delInternalFn}\nthis.deleteManualTask=deleteManualTask;\nthis.deleteInternalTask=deleteInternalTask;`, ctx);

        // Jira tasks cannot be deleted
        await ctx.deleteInternalTask('DEC-1822');
        expect(toast).toHaveBeenCalledWith('Cannot delete a Jira task from here.', 'error');
        expect(ctx.tasks.some((t: any) => t.id === 'DEC-1822')).toBe(true);

        // Morning learning tasks cannot be deleted
        await ctx.deleteInternalTask('LEARN-karthikavilpower_gmail_com');
        expect(toast).toHaveBeenCalledWith('Recurring morning learning tasks cannot be deleted.', 'error');

        // Internal task (even when manual === false and taskType === 'internal') deletes cleanly
        await ctx.deleteInternalTask('DEC-26-001');
        expect(ctx.tasks.some((t: any) => t.id === 'DEC-26-001')).toBe(false);
        expect(removedPaths).toContain('worksync/manual_tasks/karthikavilpower_gmail_com/DEC-26-001');
        expect(removedPaths).toContain('worksync/daily_plans/karthikavilpower_gmail_com/DEC-26-001');
        expect(ctx.dailyPlans.karthikavilpower_gmail_com['DEC-26-001']).toBeUndefined();
        expect(ctx.renderInternalTasks).toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith('Internal task deleted successfully', 'success');
    });
});
