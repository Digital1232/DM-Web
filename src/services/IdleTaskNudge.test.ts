import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function extractIdleNudgeBlock(html: string): string {
    const startMarker = 'let lastIdleTaskNudgeTime = 0;';
    const endMarker = 'function checkBreakLimit()';
    const startIdx = html.indexOf(startMarker);
    const endIdx = html.indexOf(endMarker, startIdx);
    if (startIdx === -1 || endIdx === -1) {
        throw new Error('Could not locate idle task nudge block in index.html');
    }
    return html.slice(startIdx, endIdx);
}

describe('Idle Task Nudge Logic', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    const blockSrc = extractIdleNudgeBlock(html);

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-02T12:01:00+05:30'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    function createHarness(overrides: Record<string, any> = {}) {
        const storage: Record<string, string> = { ...(overrides.storage || {}) };
        const toasts: Array<{ msg: string; type: string }> = [];
        const notifications: Array<{ title: string; body: string }> = [];

        class MockNotification {
            static permission = overrides.notifPermission ?? 'granted';
            constructor(title: string, opts: { body: string }) {
                notifications.push({ title, body: opts.body });
            }
        }

        const ctx: any = {
            Date,
            Math,
            Set,
            Array,
            Number,
            String,
            JSON,
            Object,
            console,
            Notification: MockNotification,
            window: { Notification: MockNotification },
            document: {
                getElementById: () => null
            },
            localStorage: {
                getItem: (k: string) => (k in storage ? storage[k] : null),
                setItem: (k: string, v: string) => { storage[k] = v; },
                removeItem: (k: string) => { delete storage[k]; }
            },
            isCheckedIn: true,
            checkInTime: new Date('2026-12-02T09:00:00+05:30').getTime(),
            breakStartTime: null,
            totalBreakDuration: 0,
            activeTaskId: null,
            qcTimerRunning: false,
            qcStartTime: null,
            myApprovedLeaves: [],
            allTimeLogs: [],
            qcReports: [],
            allQcReports: [],
            currentUser: { email: 'palani@vilpower.com', name: 'Palanirajan R' },
            todayIso: () => '2026-12-02',
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            toast: (msg: string, type: string) => toasts.push({ msg, type }),
            ...overrides
        };

        vm.createContext(ctx);
        vm.runInContext(blockSrc, ctx);
        return { ctx, storage, toasts, notifications };
    }

    it('does not falsely report 181 minutes without starting a task when user logged work today in allTimeLogs (even across alias emails after reload)', () => {
        const fiveMinsAgo = new Date('2026-12-02T11:56:00+05:30').getTime();
        const { ctx, toasts, notifications } = createHarness({
            allTimeLogs: [
                {
                    taskId: 'DEC-26-015',
                    userId: 'palanivilpower@gmail.com',
                    startTime: new Date('2026-12-02T09:10:00+05:30').getTime(),
                    endTime: fiveMinsAgo,
                    durationSeconds: 9960
                }
            ]
        });

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(0);
        expect(notifications).toHaveLength(0);
    });

    it('nudges with idle time since last task (not check-in time) when more than 10 mins passed since last logged task', () => {
        const twelveMinsAgo = new Date('2026-12-02T11:49:00+05:30').getTime();
        const { ctx, toasts, notifications } = createHarness({
            allTimeLogs: [
                {
                    taskId: 'DEC-26-015',
                    userId: 'palanivilpower@gmail.com',
                    startTime: new Date('2026-12-02T09:10:00+05:30').getTime(),
                    endTime: twelveMinsAgo,
                    durationSeconds: 9540
                }
            ]
        });

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(1);
        expect(toasts[0].msg).toContain('12 mins since your last task');
        expect(notifications).toHaveLength(1);
        expect(notifications[0].body).toContain('12 minutes since your last task');
        expect(notifications[0].body).not.toContain('without starting a task');
    });

    it('persists lastTaskEndTime and nudge cooldown across reloads in localStorage', () => {
        const first = createHarness();
        const twelveMinsAgo = new Date('2026-12-02T11:49:00+05:30').getTime();
        first.ctx.recordLastTaskActivityTime(twelveMinsAgo);
        first.ctx.checkIdleTaskNudge();
        expect(first.notifications).toHaveLength(1);
        expect(first.notifications[0].body).toContain('12 minutes since your last task');

        // Simulate page reload with same localStorage 2 minutes later (still within 15m cooldown)
        vi.setSystemTime(new Date('2026-12-02T12:03:00+05:30'));
        const reloaded = createHarness({ storage: { ...first.storage } });
        reloaded.ctx.checkIdleTaskNudge();
        expect(reloaded.notifications).toHaveLength(0);
    });

    it('subtracts break duration when user has not started any task since check-in', () => {
        // Checked in 181 mins ago, but had 175 mins of break => only 6 mins working time without a task
        const { ctx, toasts, notifications } = createHarness({
            totalBreakDuration: 175 * 60 * 1000
        });

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(0);
        expect(notifications).toHaveLength(0);

        // With 15 mins of break out of 181 mins => 166 mins without starting a task
        const second = createHarness({
            totalBreakDuration: 15 * 60 * 1000
        });
        second.ctx.checkIdleTaskNudge();
        expect(second.notifications).toHaveLength(1);
        expect(second.notifications[0].body).toContain('166 minutes without starting a task');
    });

    it('ignores break logs when computing latest task activity from allTimeLogs', () => {
        const fiveMinsAgo = new Date('2026-12-02T11:56:00+05:30').getTime();
        const { ctx, notifications } = createHarness({
            allTimeLogs: [
                {
                    taskId: 'BREAK-123',
                    isBreakLog: true,
                    userId: 'palani@vilpower.com',
                    endTime: fiveMinsAgo
                }
            ]
        });

        ctx.checkIdleTaskNudge();
        expect(notifications).toHaveLength(1);
        expect(notifications[0].body).toContain('181 minutes without starting a task');
    });

    it('does not nudge when user has an in-progress learning task even if activeTaskId is null', () => {
        const fortySixMinsAgo = new Date('2026-12-02T11:15:00+05:30').getTime();
        const { ctx, toasts, notifications } = createHarness({
            allTimeLogs: [
                {
                    taskId: 'DEC-26-015',
                    userId: 'palani@vilpower.com',
                    startTime: new Date('2026-12-02T09:10:00+05:30').getTime(),
                    endTime: fortySixMinsAgo,
                    durationSeconds: 7500
                }
            ],
            tasks: [
                {
                    id: 'LEARN-palanivilpower_gmail_com',
                    desc: 'Morning Learning (9:00 AM – 10:00 AM)',
                    assigneeEmail: 'palanivilpower@gmail.com',
                    status: 'In Progress',
                    learningSession: true,
                    startedToday: '2026-12-02'
                }
            ]
        });

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(0);
        expect(notifications).toHaveLength(0);
    });

    it('does not nudge when worksync_learning_started_today is set and learning task is not yet completed, and resumes nudging once completed', () => {
        const storage: Record<string, string> = {
            'worksync_learning_started_2026-12-02': 'true'
        };
        const learningTask = {
            id: 'LEARN-palani_vilpower_com',
            desc: 'Morning Learning',
            userId: 'palani@vilpower.com',
            status: 'To do',
            learningSession: true
        };
        const { ctx, toasts, notifications } = createHarness({
            storage,
            tasks: [learningTask]
        });

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(0);
        expect(notifications).toHaveLength(0);

        learningTask.status = 'Completed';
        (learningTask as any).lastCompletedDate = '2026-12-02';

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(1);
        expect(notifications).toHaveLength(1);
    });

    it('does not nudge when user has a task in Learnings status', () => {
        const { ctx, toasts, notifications } = createHarness({
            tasks: [
                {
                    id: 'M-501',
                    desc: 'UI Motion Study',
                    assigneeEmail: 'palani@vilpower.com',
                    status: 'Learnings'
                }
            ]
        });

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(0);
        expect(notifications).toHaveLength(0);
    });

    it('does not nudge when another tab has an active task in localStorage worksync_active_task for today', () => {
        const { ctx, toasts, notifications } = createHarness({
            currentUser: { email: 'karthikavilpower@gmail.com', name: 'Karthika K' },
            storage: {
                worksync_active_task: JSON.stringify({
                    taskId: 'DEC-2081',
                    state: 'working',
                    updatedAt: new Date('2026-12-02T11:55:00+05:30').getTime()
                })
            }
        });

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(0);
        expect(notifications).toHaveLength(0);
    });

    it('does not nudge when currentWorkUsers shows the user has a working task today (including alias emails)', () => {
        const { ctx, toasts, notifications } = createHarness({
            currentUser: { email: 'immanuelvilpower@gmail.com', name: 'Immanuel Raja S' },
            currentWorkUsers: [
                {
                    email: 'immanuel@vilpower.com',
                    currentTask: {
                        taskId: 'DEC-2100',
                        state: 'working',
                        updatedAt: new Date('2026-12-02T11:50:00+05:30').getTime()
                    }
                }
            ]
        });

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(0);
        expect(notifications).toHaveLength(0);
    });

    it('still nudges when worksync_active_task in localStorage is stale from a previous day', () => {
        const { ctx, toasts, notifications } = createHarness({
            storage: {
                worksync_active_task: JSON.stringify({
                    taskId: 'DEC-2081',
                    state: 'working',
                    updatedAt: new Date('2026-12-01T17:00:00+05:30').getTime()
                })
            }
        });

        ctx.checkIdleTaskNudge();
        expect(toasts).toHaveLength(1);
        expect(notifications).toHaveLength(1);
    });
});
