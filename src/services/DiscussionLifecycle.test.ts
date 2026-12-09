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
        const next = i + 1 < html.length ? html[i + 1] : '';
        const prev = i > 0 ? html[i - 1] : '';
        if (quote) {
            if (ch === quote && prev !== '\\') quote = null;
            continue;
        }
        if (ch === '/' && next === '/') {
            const nl = html.indexOf('\n', i);
            i = nl === -1 ? html.length : nl;
            continue;
        }
        if (ch === '/' && next === '*') {
            const endComment = html.indexOf('*/', i + 2);
            i = endComment === -1 ? html.length : endComment + 1;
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

describe('Discussion Lifecycle & Live Toggler', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

    const getParticipantsSrc = extractFunctionSource(html, 'function getDiscussionParticipants(disc)');
    const getJoinedBySrc = extractFunctionSource(html, 'function getDiscussionJoinedBy(disc)');
    const getEndedBySrc = extractFunctionSource(html, 'function getDiscussionEndedBy(disc)');
    const hasEndedSrc = extractFunctionSource(html, 'function hasUserEndedDiscussion(disc, userEmail)');
    const markEndedSrc = extractFunctionSource(html, 'async function markDiscussionEndedForUser(discId, userEmail)');
    const joinDiscSrc = extractFunctionSource(html, 'async function joinDiscussion(discOverride = null)');
    const joinByIdSrc = extractFunctionSource(html, 'async function joinDiscussionById(discId)');
    const endLiveSrc = extractFunctionSource(html, 'async function endCurrentDiscussionLive(discussionId)');
    const endAllSrc = extractFunctionSource(html, 'async function endDiscussionForAll(discussionId)');
    const endTaskSrc = extractFunctionSource(html, 'async function endTask()');
    const getActiveDiscSrc = extractFunctionSource(html, 'function getActiveDiscussionForUser()');
    const getElapsedSrc = extractFunctionSource(html, 'function getActiveDiscussionElapsedSeconds(disc)');
    const updateTogglerTimerSrc = extractFunctionSource(html, 'function updateDiscussionLiveTogglerTimer()');
    const updateTogglerSrc = extractFunctionSource(html, 'function updateDiscussionLiveToggler()');

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-09T10:30:00+05:30'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function createHarness(overrides: Record<string, any> = {}) {
        const fbWrites: Array<{ op: string; path: string; val: any }> = [];
        const domElements: Record<string, any> = {};

        const makeEl = (id: string) => {
            if (!domElements[id]) {
                const classes = new Set<string>(id === 'discussion-live-toggler' || id === 'disc-toggler-menu' ? ['hidden'] : []);
                domElements[id] = {
                    id,
                    textContent: '',
                    innerHTML: '',
                    className: '',
                    open: false,
                    close: vi.fn(),
                    classList: {
                        add: (c: string) => classes.add(c),
                        remove: (c: string) => classes.delete(c),
                        contains: (c: string) => classes.has(c),
                        toggle: (c: string, force?: boolean) => {
                            if (force === undefined) {
                                if (classes.has(c)) classes.delete(c);
                                else classes.add(c);
                            } else if (force) classes.add(c);
                            else classes.delete(c);
                        },
                    },
                };
            }
            return domElements[id];
        };

        const discussions: any[] = overrides.discussions || [
            {
                id: 'DISC-100',
                title: 'Sprint Sync',
                client: 'Internal',
                status: 'in-progress',
                participants: ['alice@vilpower.com', 'bob@vilpower.com', 'charlie@vilpower.com'],
                joinedBy: ['alice@vilpower.com', 'bob@vilpower.com'],
                joinedAt: Date.now() - 120_000,
                scheduledTime: Date.now() - 120_000,
            },
        ];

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
            db: {},
            discussions,
            tasks: overrides.tasks || [],
            currentUser: overrides.currentUser || { email: 'alice@vilpower.com', name: 'Alice' },
            currentDiscussion: null,
            activeTaskId: overrides.activeTaskId || null,
            taskSeconds: overrides.taskSeconds ?? 0,
            taskBaseSeconds: overrides.taskBaseSeconds ?? 0,
            taskStartTime: overrides.taskStartTime ?? null,
            taskOnHold: overrides.taskOnHold ?? false,
            activeTimerSessionId: overrides.activeTimerSessionId ?? 'sess-1',
            activeTaskSnapshot: null,
            isEndingTask: false,
            discussionPopupShown: false,
            discussionJoinCountdown: null,
            discussionTogglerInterval: null,
            activeView: 'dashboard',
            localStorage: {
                getItem: () => null,
                setItem: () => {},
                removeItem: () => {},
            },
            document: {
                getElementById: (id: string) => makeEl(id),
                querySelectorAll: () => [],
            },
            confirm: () => true,
            toast: vi.fn(),
            eKey: (e: string) => String(e || '').replace(/[.@]/g, '_'),
            ref: (_db: any, p: string) => p,
            get: async (p: string) => {
                const id = String(p).split('/').pop();
                const found = discussions.find(d => d.id === id);
                return { exists: () => !!found, val: () => found };
            },
            set: async (p: string, val: any) => {
                fbWrites.push({ op: 'set', path: p, val });
            },
            update: async (p: string, val: any) => {
                fbWrites.push({ op: 'update', path: p, val });
                if (String(p).startsWith('worksync/discussions/')) {
                    const id = String(p).split('/').pop();
                    const d = discussions.find(item => item.id === id);
                    if (d) Object.assign(d, val);
                }
            },
            push: async (p: string, val: any) => {
                fbWrites.push({ op: 'push', path: p, val });
            },
            isSameTaskId: (a: any, b: any) => String(a) === String(b),
            findRealTask: (id: string) => (ctx.tasks || []).find((t: any) => String(t.id) === String(id)),
            isInternalTask: (t: any) => !!t?.manual,
            isInternalDone: (s: string) => s === 'Completed',
            isDone: (s: string) => s === 'Done',
            isMorningLearningTask: () => false,
            isInternalTabActive: () => false,
            isStaleDiscussion: () => false,
            updateInternalTaskStatus: vi.fn(async () => {}),
            clearCurrentTask: vi.fn(async () => {}),
            holdTask: vi.fn(async () => { ctx.taskOnHold = true; }),
            resumeTaskTimer: vi.fn(() => { ctx.taskOnHold = false; }),
            startTaskTimer: vi.fn(),
            stopTaskTimer: vi.fn(),
            saveCurrentTaskState: vi.fn(),
            updateSessionStatus: vi.fn(),
            mergeTasksById: (arr: any[]) => arr,
            renderTasks: vi.fn(),
            renderInternalTasks: vi.fn(),
            renderActiveTaskCard: vi.fn(),
            renderDailyPlan: vi.fn(),
            renderDiscussionsView: vi.fn(),
            updateStats: vi.fn(),
            updateDiscussionsBadge: vi.fn(),
            activeTaskDetails: () => ({ desc: 'Sprint Sync', client: 'Internal' }),
            formatTime: (sec: number) => {
                const s = Math.max(0, Math.floor(sec));
                const h = String(Math.floor(s / 3600)).padStart(2, '0');
                const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
                const r = String(s % 60).padStart(2, '0');
                return `${h}:${m}:${r}`;
            },
            PerfOptimizer: { queueRender: (fn: Function) => fn() },
        };

        vm.createContext(ctx);
        vm.runInContext(
            [
                getParticipantsSrc,
                getJoinedBySrc,
                getEndedBySrc,
                hasEndedSrc,
                markEndedSrc,
                joinDiscSrc,
                joinByIdSrc,
                endLiveSrc,
                endAllSrc,
                endTaskSrc,
                getActiveDiscSrc,
                getElapsedSrc,
                updateTogglerTimerSrc,
                updateTogglerSrc,
            ].join('\n\n'),
            ctx
        );

        return { ctx, fbWrites, domElements, discussions };
    }

    it('keeps discussion in-progress for other participants when one user ends their discussion task via endTask()', async () => {
        const discTask = {
            id: 'DISC-1001',
            desc: 'Sprint Sync',
            client: 'Internal',
            status: 'Discussion',
            manual: true,
            taskType: 'internal',
            userId: 'alice@vilpower.com',
            assigneeEmail: 'alice@vilpower.com',
            discussionId: 'DISC-100',
            isDiscussionTask: true,
        };
        const { ctx, fbWrites, discussions } = createHarness({
            tasks: [discTask],
            activeTaskId: 'DISC-1001',
            taskStartTime: Date.now() - 60_000,
            taskSeconds: 60,
        });

        await ctx.endTask();

        // Discussion must remain in-progress for Bob & Charlie, with Alice recorded in endedBy
        const discUpdate = fbWrites.find(w => w.op === 'update' && w.path === 'worksync/discussions/DISC-100');
        expect(discUpdate).toBeTruthy();
        expect(discUpdate!.val.status).toBeUndefined();
        expect(discUpdate!.val.endedBy).toEqual(['alice@vilpower.com']);
        expect(discussions[0].status).toBe('in-progress');
    });

    it('keeps discussion in-progress when one user clicks End My Discussion in Discussion Room, and completes only when all participants end', async () => {
        const { ctx, discussions } = createHarness({
            discussions: [
                {
                    id: 'DISC-200',
                    title: 'Design Review',
                    client: 'Internal',
                    status: 'in-progress',
                    participants: ['alice@vilpower.com', 'bob@vilpower.com'],
                    joinedBy: ['alice@vilpower.com', 'bob@vilpower.com'],
                    joinedAt: Date.now() - 180_000,
                },
            ],
        });

        // Alice ends her discussion
        await ctx.endCurrentDiscussionLive('DISC-200');
        expect(discussions[0].status).toBe('in-progress');
        expect(discussions[0].endedBy).toEqual(['alice@vilpower.com']);

        // Now Bob ends his discussion -> all participants have ended -> completed
        ctx.currentUser = { email: 'bob@vilpower.com', name: 'Bob' };
        await ctx.endCurrentDiscussionLive('DISC-200');
        expect(discussions[0].status).toBe('completed');
        expect(discussions[0].endedBy).toEqual(['alice@vilpower.com', 'bob@vilpower.com']);
    });

    it('allows creator/admin to explicitly end discussion for all participants via endDiscussionForAll()', async () => {
        const { ctx, discussions } = createHarness();
        await ctx.endDiscussionForAll('DISC-100');
        expect(discussions[0].status).toBe('completed');
    });

    it('resets taskBaseSeconds and preserves joinedAt when joining a discussion after holding a previous task', async () => {
        const prevTask = {
            id: 'TASK-1',
            desc: 'Previous work',
            client: 'ClientA',
            status: 'In Progress',
            manual: true,
        };
        const { ctx, discussions } = createHarness({
            tasks: [prevTask],
            activeTaskId: 'TASK-1',
            taskBaseSeconds: 1800, // 30 minutes accumulated on previous task
            taskSeconds: 1850,
            taskStartTime: Date.now() - 50_000,
        });

        const originalJoinedAt = discussions[0].joinedAt;
        await ctx.joinDiscussionById('DISC-100');

        // Must reset base seconds to 0 (not inherit 1800 from previous task)
        expect(ctx.taskBaseSeconds).toBe(0);
        expect(ctx.taskSeconds).toBe(0);
        expect(ctx.activeTimerSessionId).toBeNull();
        // Must preserve original meeting joinedAt timestamp
        expect(discussions[0].joinedAt).toBe(originalJoinedAt);
        expect(ctx.holdTask).toHaveBeenCalledTimes(1);
    });

    it('shows live discussion toggler with formatted meeting timing while discussion is started and hides it after user ends', async () => {
        const discTask = {
            id: 'DISC-1001',
            desc: 'Sprint Sync',
            client: 'Internal',
            status: 'Discussion',
            manual: true,
            taskType: 'internal',
            userId: 'alice@vilpower.com',
            assigneeEmail: 'alice@vilpower.com',
            discussionId: 'DISC-100',
            isDiscussionTask: true,
        };
        const { ctx, domElements } = createHarness({
            tasks: [discTask],
            activeTaskId: 'DISC-1001',
            taskSeconds: 125, // 00:02:05
            taskStartTime: Date.now() - 125_000,
        });

        ctx.updateDiscussionLiveToggler();
        expect(domElements['discussion-live-toggler'].classList.contains('hidden')).toBe(false);
        expect(domElements['disc-toggler-timer'].textContent).toBe('00:02:05');
        expect(domElements['disc-menu-timer'].textContent).toBe('00:02:05');
        expect(domElements['disc-toggler-label'].textContent).toBe('Sprint Sync');

        // After Alice ends her session, toggler hides for Alice while DISC-100 stays in-progress for Bob
        await ctx.endCurrentDiscussionLive('DISC-100');
        expect(domElements['discussion-live-toggler'].classList.contains('hidden')).toBe(true);
    });

    it('allows a user who ended their session to rejoin while the discussion is still in-progress', async () => {
        const { ctx, discussions } = createHarness({
            discussions: [
                {
                    id: 'DISC-300',
                    title: 'Architecture Sync',
                    client: 'Internal',
                    status: 'in-progress',
                    participants: ['alice@vilpower.com', 'bob@vilpower.com'],
                    joinedBy: ['alice@vilpower.com', 'bob@vilpower.com'],
                    endedBy: ['alice@vilpower.com'],
                    joinedAt: Date.now() - 60_000,
                },
            ],
        });

        await ctx.joinDiscussionById('DISC-300');
        expect(discussions[0].endedBy).toEqual([]);
        expect(ctx.activeTaskId).toMatch(/^DISC-/);
    });
});
