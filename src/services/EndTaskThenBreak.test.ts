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

function createDeferred() {
    let resolve!: (v?: any) => void;
    let reject!: (e?: any) => void;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

describe('End Task followed by Break/Resume in Internal Tasks', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

    const doBreakSrc = extractFunctionSource(html, 'function doBreak()');
    const doResumeSrc = extractFunctionSource(html, 'async function doResume()');
    const initLiveAttendanceSyncSrc = extractFunctionSource(html, 'function initLiveAttendanceSync()');
    const logHeldSegmentSrc = extractFunctionSource(html, 'function logHeldSegment(customEndTime = null)');
    const holdTaskSrc = extractFunctionSource(html, 'function holdTask(customEndTime = null)');
    const resumeTaskTimerSrc = extractFunctionSource(html, 'function resumeTaskTimer()');
    const endTaskSrc = extractFunctionSource(html, 'async function endTask()');
    const updateInternalTaskStatusSrc = extractFunctionSource(html, 'async function updateInternalTaskStatus(taskId, newStatus)');

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-03T11:30:00+05:30'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function createHarness(overrides: Record<string, any> = {}) {
        const storage: Record<string, string> = { ...(overrides.storage || {}) };
        const fbWrites: Array<{ op: string; path: string; val: any }> = [];
        const activeSessionCallbacks: Array<(snap: any) => void> = [];
        const updateResolvers: Array<{ path: string; val: any; deferred: ReturnType<typeof createDeferred> }> = [];
        const pushResolvers: Array<{ path: string; val: any; deferred: ReturnType<typeof createDeferred> }> = [];
        const setResolvers: Array<{ path: string; val: any; deferred: ReturnType<typeof createDeferred> }> = [];

        const deferWrites = !!overrides.deferWrites;

        const defaultTask = {
            id: 'DEC-26-010',
            desc: 'Internal design review',
            client: 'Internal',
            status: 'In Progress',
            manual: true,
            taskType: 'internal',
            userId: 'palani@vilpower.com',
            assigneeEmail: 'palani@vilpower.com',
            _firebaseOwnerKey: 'palani_vilpower_com',
            isOnHold: false,
        };

        const ctx: any = {
            Date,
            Math,
            Set,
            Array,
            Number,
            String,
            JSON,
            Object,
            Promise,
            console,
            setTimeout,
            clearTimeout,
            setInterval,
            clearInterval,
            window: {},
            document: {
                getElementById: () => null,
            },
            localStorage: {
                getItem: (k: string) => (k in storage ? storage[k] : null),
                setItem: (k: string, v: string) => { storage[k] = String(v); },
                removeItem: (k: string) => { delete storage[k]; },
            },
            db: {},
            ref: (_db: any, p: string) => p,
            update: (p: string, val: any) => {
                fbWrites.push({ op: 'update', path: p, val });
                if (deferWrites) {
                    const d = createDeferred();
                    updateResolvers.push({ path: p, val, deferred: d });
                    return d.promise;
                }
                return Promise.resolve();
            },
            set: (p: string, val: any) => {
                fbWrites.push({ op: 'set', path: p, val });
                if (deferWrites) {
                    const d = createDeferred();
                    setResolvers.push({ path: p, val, deferred: d });
                    return d.promise;
                }
                return Promise.resolve();
            },
            push: (p: string, val: any) => {
                fbWrites.push({ op: 'push', path: p, val });
                if (deferWrites) {
                    const d = createDeferred();
                    pushResolvers.push({ path: p, val, deferred: d });
                    return d.promise;
                }
                return Promise.resolve();
            },
            onValue: (p: string, cb: (snap: any) => void) => {
                if (String(p).includes('active_sessions')) {
                    activeSessionCallbacks.push(cb);
                }
                return () => {};
            },
            currentUser: { email: 'palani@vilpower.com', name: 'Palanirajan R' },
            tasks: overrides.tasks || [defaultTask],
            currentWorkUsers: [
                {
                    email: 'palani@vilpower.com',
                    name: 'Palanirajan R',
                    currentTask: { taskId: 'DEC-26-010', state: 'working', status: 'In Progress' },
                },
            ],
            isCheckedIn: true,
            checkInTime: Date.now() - 3600_000,
            breakStartTime: null,
            totalBreakDuration: 0,
            seconds: 3600,
            timerRef: null,
            activeTaskId: 'DEC-26-010',
            taskOnHold: false,
            taskStartTime: Date.now() - 600_000,
            taskBaseSeconds: 0,
            taskSeconds: 600,
            activeTimerSessionId: 'sess-1',
            activeTaskSnapshot: { id: 'DEC-26-010', desc: 'Internal design review', status: 'In Progress' },
            lastTaskEndTime: null,
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            todayIso: () => '2026-12-03',
            formatTime: (s: number) => `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`,
            isSameTaskId: (a: any, b: any) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(),
            isInternalTask: (t: any) => !!(t?.manual || t?.taskType === 'internal'),
            isInternalTaskId: (id: string) => /^[A-Z]{3,4}-\d{2}-\d+$/i.test(String(id || '')),
            isMorningLearningTask: () => false,
            isShootTask: () => false,
            isDone: (s: string) => ['completed', 'done'].includes(String(s || '').trim().toLowerCase()),
            isInternalDone: (s: string) => ['completed', 'done'].includes(String(s || '').trim().toLowerCase()),
            findRealTask: (id: string) => (ctx.tasks || []).find((t: any) => ctx.isSameTaskId(t.id, id) && !t.isLiveStandIn) || null,
            activeTaskDetails: () => ({ desc: 'Internal design review', client: 'Internal', status: 'In Progress', priority: 'Medium' }),
            getTodayTaskSeconds: () => 0,
            startTaskTimer: vi.fn(),
            stopTaskTimer: vi.fn(),
            startBreakTimer: vi.fn(),
            stopBreakTimer: vi.fn(),
            tickTimer: vi.fn(),
            setTimerState: vi.fn(),
            logAttendanceEvent: vi.fn(),
            syncActiveSessionToFirebase: vi.fn(),
            openBreakPopup: vi.fn(),
            recordLastBreakEndTime: vi.fn(),
            recordLastTaskActivityTime: vi.fn(),
            clearIdleTaskNudgeCooldown: vi.fn(),
            updateSessionStatus: vi.fn(),
            renderTasks: vi.fn(),
            renderInternalTasks: vi.fn(),
            renderActiveTaskCard: vi.fn(),
            renderDailyPlan: vi.fn(),
            updateStats: vi.fn(),
            isInternalTabActive: () => true,
            toast: vi.fn(),
            PerfOptimizer: {
                queueRender: (fn: () => void) => fn(),
            },
            saveCurrentTaskState: vi.fn(async (state: string) => {
                if (!ctx.activeTaskId) return;
                storage['worksync_active_task'] = JSON.stringify({
                    taskId: ctx.activeTaskId,
                    state,
                    updatedAt: Date.now(),
                });
            }),
            clearCurrentTask: vi.fn(async (extraEmail?: string) => {
                delete storage['worksync_active_task'];
                const p = `worksync/users/${ctx.eKey(ctx.currentUser.email)}/currentTask`;
                await ctx.set(p, null);
                if (extraEmail && extraEmail !== ctx.currentUser.email) {
                    await ctx.set(`worksync/users/${ctx.eKey(extraEmail)}/currentTask`, null);
                }
            }),
            ...overrides,
        };

        const script = `
            let isEndingTask = false;
            ${logHeldSegmentSrc}
            ${holdTaskSrc}
            ${resumeTaskTimerSrc}
            ${endTaskSrc}
            ${updateInternalTaskStatusSrc}
            ${doBreakSrc}
            ${doResumeSrc}
            let activeSessionUnsub = null;
            ${initLiveAttendanceSyncSrc}
        `;
        vm.createContext(ctx);
        vm.runInContext(script, ctx);

        return {
            ctx,
            storage,
            fbWrites,
            activeSessionCallbacks,
            updateResolvers,
            pushResolvers,
            setResolvers,
        };
    }

    it('keeps an ended internal task Completed when Break is clicked immediately while endTask Firebase writes are still in-flight, and after Resume', async () => {
        const { ctx, storage, fbWrites, updateResolvers, pushResolvers, setResolvers } = createHarness({
            deferWrites: true,
            storage: {
                worksync_active_task: JSON.stringify({ taskId: 'DEC-26-010', state: 'working', updatedAt: Date.now() }),
            },
        });

        // 1. User clicks End on an In Progress internal task
        const endPromise = ctx.endTask();

        // Active task state must already be cleared synchronously
        expect(ctx.activeTaskId).toBeNull();
        expect(storage['worksync_active_task']).toBeUndefined();
        expect(storage['worksync_paused_by_break']).toBeUndefined();
        expect(ctx.tasks[0].status).toBe('Completed');

        // 2. User immediately clicks Break BEFORE endTask's Firebase awaits resolve
        ctx.doBreak();

        expect(storage['worksync_paused_by_break']).toBeUndefined();
        expect(ctx.tasks[0].status).toBe('Completed');
        expect(ctx.saveCurrentTaskState).not.toHaveBeenCalled();

        // Resolve all pending Firebase writes from endTask in sequence
        const flushAll = async () => {
            for (let i = 0; i < 20; i++) {
                updateResolvers.splice(0).forEach(r => r.deferred.resolve());
                pushResolvers.splice(0).forEach(r => r.deferred.resolve());
                setResolvers.splice(0).forEach(r => r.deferred.resolve());
                await Promise.resolve();
                await Promise.resolve();
            }
        };
        await flushAll();
        await endPromise;

        expect(ctx.tasks[0].status).toBe('Completed');
        expect(fbWrites.some(w => w.op === 'update' && w.val?.status === 'Hold')).toBe(false);
        expect(fbWrites.some(w => w.op === 'update' && w.val?.status === 'In Progress')).toBe(false);

        // 3. User ends break and resumes work
        await ctx.doResume();

        expect(ctx.tasks[0].status).toBe('Completed');
        expect(ctx.activeTaskId).toBeNull();
        expect(ctx.startTaskTimer).not.toHaveBeenCalled();
    });

    it('does not revive a Completed internal task to In Progress on doResume even if stale worksync_paused_by_break or taskOnHold exists', async () => {
        const completedTask = {
            id: 'DEC-26-011',
            desc: 'Already finished task',
            client: 'Internal',
            status: 'Completed',
            manual: true,
            taskType: 'internal',
            userId: 'palani@vilpower.com',
            assigneeEmail: 'palani@vilpower.com',
            _firebaseOwnerKey: 'palani_vilpower_com',
            isOnHold: false,
        };
        const { ctx, storage } = createHarness({
            tasks: [completedTask],
            activeTaskId: 'DEC-26-011',
            taskOnHold: true,
            breakStartTime: Date.now() - 60_000,
            storage: {
                worksync_paused_by_break: 'DEC-26-011',
                worksync_active_task: JSON.stringify({ taskId: 'DEC-26-011', state: 'on_hold' }),
            },
        });

        await ctx.doResume();

        expect(completedTask.status).toBe('Completed');
        expect(ctx.activeTaskId).toBeNull();
        expect(storage['worksync_paused_by_break']).toBeUndefined();
        expect(storage['worksync_active_task']).toBeUndefined();
        expect(ctx.startTaskTimer).not.toHaveBeenCalled();
    });

    it('does not put an already-ended task on Hold when remote paused session sync arrives in another tab', () => {
        // Tab 2 still has stale activeTaskId in memory, while Tab 1 already cleared localStorage & marked task Completed
        const { ctx, storage, activeSessionCallbacks } = createHarness({
            tasks: [
                {
                    id: 'DEC-26-012',
                    desc: 'Ended in another tab',
                    client: 'Internal',
                    status: 'Completed',
                    manual: true,
                    taskType: 'internal',
                    userId: 'palani@vilpower.com',
                    assigneeEmail: 'palani@vilpower.com',
                },
            ],
            activeTaskId: 'DEC-26-012',
            taskOnHold: false,
            storage: {},
        });

        ctx.initLiveAttendanceSync();
        expect(activeSessionCallbacks).toHaveLength(1);

        activeSessionCallbacks[0]({
            exists: () => true,
            val: () => ({
                state: 'paused',
                checkInTime: ctx.checkInTime,
                breakStartTime: Date.now(),
                totalBreakDuration: 0,
                date: '2026-12-03',
            }),
        });

        expect(ctx.tasks[0].status).toBe('Completed');
        expect(ctx.activeTaskId).toBeNull();
        expect(storage['worksync_paused_by_break']).toBeUndefined();
        expect(ctx.saveCurrentTaskState).not.toHaveBeenCalled();
    });

    it('still pauses an actively running (non-ended) internal task on Break and resumes it to In Progress on Resume', async () => {
        const { ctx, storage } = createHarness({
            storage: {
                worksync_active_task: JSON.stringify({ taskId: 'DEC-26-010', state: 'working', updatedAt: Date.now() }),
            },
        });

        ctx.doBreak();
        expect(ctx.tasks[0].status).toBe('Hold');
        expect(ctx.taskOnHold).toBe(true);
        expect(storage['worksync_paused_by_break']).toBe('DEC-26-010');

        await ctx.doResume();
        expect(ctx.tasks[0].status).toBe('In Progress');
        expect(ctx.taskOnHold).toBe(false);
        expect(ctx.activeTaskId).toBe('DEC-26-010');
        expect(ctx.startTaskTimer).toHaveBeenCalled();
    });
});
