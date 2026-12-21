import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const A = 'worker@example.test';
const B = 'other@example.test';
const L = 'lead@example.test';
const M = 'manager@example.test';
const at = (m: number, d: number, h = 0, min = 0) => new Date(2026, m - 1, d, h, min).getTime();
const users = [
    { email: A, name: 'Worker', role: 'Designer', uid: 'uid-worker' },
    { email: B, name: 'Other', role: 'Designer', uid: 'uid-other' },
    { email: L, name: 'Lead', role: 'Creative Lead', uid: 'uid-lead' },
    { email: M, name: 'Manager', role: 'Manager', uid: 'uid-manager' }
];
let win: any;
let ctx: any;
const month = { mode: 'month', month: '2026-11' };

beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(at(12, 18, 12));
    const tasks = [
        { id: 'NOV-1', desc: 'Poster', client: 'One', assigneeEmail: A, status: 'Done', completedAt: at(11, 3), dueDate: '2026-11-04' },
        { id: 'NOV-2', desc: 'Reel', client: 'One', assigneeEmail: A, status: 'Done', completedAt: at(11, 3) },
        { id: 'NOV-3', desc: 'Poster', client: 'Two', assigneeEmail: B, status: 'In Progress', createdAt: at(11, 1) }
    ];
    const timeLogs = [
        { id: 'cross', taskId: 'NOV-1', userId: A, startTime: at(10, 31, 23), endTime: at(11, 1, 1), durationSeconds: 7200 },
        { id: 'first', taskId: 'NOV-1', userId: A, startTime: at(11, 3, 10), endTime: at(11, 3, 12), durationSeconds: 7200 },
        { id: 'overlap', taskId: 'NOV-2', userId: A, startTime: at(11, 3, 11), endTime: at(11, 3, 13), durationSeconds: 7200 },
        { id: 'other', taskId: 'NOV-3', userId: B, startTime: at(11, 3, 10), endTime: at(11, 3, 11), durationSeconds: 3600 }
    ];
    const attendanceEvents = [
        { userId: A, timestamp: at(11, 3, 9, 40), type: 'check_in' },
        { userId: A, timestamp: at(11, 3, 12, 30), type: 'break_end', duration: 1800000 },
        { userId: A, timestamp: at(11, 3, 12, 30), type: 'break_end', duration: 1800000 },
        { userId: A, timestamp: at(11, 3, 18, 30), type: 'check_out' }
    ];
    const requests = [
        { userId: A, type: 'leave', status: 'approved', fromDate: '2026-11-04', toDate: '2026-11-04' },
        { userId: A, type: 'leave', status: 'approved', fromDate: '2026-11-06', toDate: '2026-11-06', leaveDays: 0.5 },
        { userId: A, type: 'saturday', status: 'approved', date: '2026-11-07' }
    ];
    const officialLeaves = [{ date: '2026-11-05', title: 'Holiday' }];
    const approvalChains = { [A]: [L] };
    ctx = { users, staff: users, tasks, timeLogs, attendanceEvents, requests, officialLeaves, approvalChains, qcReports: [], managerEmails: [M] };
    win = { currentUser: users[0], USERS: users, allUsersMap: new Map(users.map(u => [u.email, u])), tasks, allTimeLogs: timeLogs, attendanceEvents, allQcReports: [], LEAVE_APPROVAL_CHAINS: approvalChains, MANAGER_EMAILS: [M], reportCalendarData: { requests, officialLeaves } };
    for (const file of ['reportingEngine.js', 'oneReportEngine.js', 'myMonthlyReport.js']) new Function('window', fs.readFileSync(path.join(root, 'js', file), 'utf8'))(win);
    Object.assign(win.MyMonthlyReportState, { dateMode: 'custom_month', selectedYear: 2026, selectedMonth: 11 });
});

afterEach(() => vi.useRealTimers());

describe('shared One Desk report calculations and access', () => {
    it('reconciles employee hours, delivery, attendance, calendar, and breaks across both views', () => {
        const report = win.OneReportEngine.build(ctx, { viewer: users[0], period: month });
        win.MyMonthlyReport.refresh();
        const personal = win.MyMonthlyReportState.cachedReportData;
        const k = personal.kpis;
        const s = report.scorecard.summary;
        expect(k.totalWorkedSeconds).toBe(12600);
        expect(k.totalWorkedSeconds).toBe(s.loggedSec);
        expect(k.attendanceDays).toBe(s.presentDays);
        expect(k.attendanceDays).toBe(1);
        expect(k.totalBreakSeconds).toBe(1800);
        expect(k.totalBreakSeconds).toBe(s.breakSec);
        expect(k.leaveDays).toBe(1.5);
        expect(k.saturdayOffDays).toBe(1);
        expect(k.officialHolidayDays).toBe(1);
        expect(k.absentDays).toBe(20.5);
        expect(k.absentDays).toBe(s.absentDays);
        expect(k.completed).toBe(s.completed);
        expect(s.deliveryEligible).toBe(1);
        expect(k.deliveryScore).toBe(100);
        expect(personal.dailyAttendanceMap['2026-11-04'].status).toBe('Approved leave');
        expect(personal.dailyAttendanceMap['2026-11-05'].status).toBe('Official holiday');
        expect(personal.dailyAttendanceMap['2026-11-07'].status).toBe('Saturday off');
    });

    it('uses comparable month-to-date dates and conserves hours across month boundaries', () => {
        const E = win.OneReportEngine;
        const current = E.resolvePeriod({ mode: 'current_month' }, at(12, 18, 12));
        expect(E.resolvePrevPeriod(current).toStr).toBe('2026-11-18');
        const oct = E.build(ctx, { viewer: users[0], period: { mode: 'month', month: '2026-10' } });
        const nov = E.build(ctx, { viewer: users[0], period: month });
        expect(oct.entries.find((l: any) => l.id === 'cross').seconds).toBe(3600);
        expect(nov.entries.find((l: any) => l.id === 'cross').seconds).toBe(3600);
    });

    it('allows a team lead to see their direct reports only, including tampered selection state', () => {
        win.currentUser = users[2];
        win.MyMonthlyReport.handleUserChange(A);
        expect(win.MyMonthlyReportState.cachedReportData.employee.email).toBe(A);
        win.MyMonthlyReport.handleUserChange(B);
        expect(win.MyMonthlyReportState.cachedReportData.employee.email).toBe(A);
        win.MyMonthlyReportState.selectedUserEmail = B;
        win.MyMonthlyReport.refresh();
        expect(win.MyMonthlyReportState.cachedReportData.employee.email).toBe(L);
        const report = win.OneReportEngine.build(ctx, { viewer: users[2], period: month, filters: { employee: B } });
        expect(report.options.employees.map((e: any) => e.email)).not.toContain(B);
        expect(report.options.clients).not.toContain('Two');
    });

    it('does not elevate a forged role or fabricate delivery results from missing deadlines', () => {
        const report = win.OneReportEngine.build({ ...ctx, tasks: [ctx.tasks[1]] }, { viewer: { email: A, role: 'Administrator' }, period: month });
        expect(report.scope.level).toBe('employee');
        expect(report.scorecard.summary.deliveryEligible).toBe(0);
        expect(report.scorecard.summary.deliveryScore).toBeNull();
    });

    it('reconciles shared tasks, cross-client work, orphan time, historical aggregates and daily slices in both reports', () => {
        const tasks = [
            { id: 'NOV-SHARED', desc: 'Poster', client: 'One', assigneeEmail: A, status: 'Done', completedAt: at(11, 3), dueDate: '2026-11-04' },
            { id: 'NOV-ASSIGNED', desc: 'Poster', client: 'Three', assigneeEmail: L, status: 'In Progress', createdAt: at(11, 1) }
        ];
        const logs = [
            { id: 'midnight', taskId: 'NOV-SHARED', userId: A, client: 'Two', startTime: at(11, 4, 23), endTime: at(11, 5, 1), durationSeconds: 7200 },
            { id: 'shared', taskId: 'NOV-SHARED', userId: B, client: 'One', startTime: at(11, 4, 10), endTime: at(11, 4, 11), durationSeconds: 3600 },
            { id: 'orphan', userId: B, client: 'Two', startTime: at(11, 4, 11), endTime: at(11, 4, 12), durationSeconds: 3600 },
            { id: 'aggregate', userId: A, date: '2026-11-06', durationSeconds: 123, isAggregate: true, client: 'One' }
        ];
        const input = { ...ctx, tasks, timeLogs: logs, attendanceEvents: [], requests: [] };
        Object.assign(win, { currentUser: users[3], tasks, allTimeLogs: logs, attendanceEvents: [], reportCalendarData: { requests: [], officialLeaves: ctx.officialLeaves } });
        const E = win.OneReportEngine;
        const report = E.build(input, { viewer: users[3], period: month });
        expect(report.reconciliation).toEqual({ ok: true, issues: [] });
        expect(report.kpis.totalSec).toBe(14523);
        expect(report.kpis.assigned).toBe(3);
        expect(report.taskDetails.filter((r: any) => r.reportCounted && r.id === 'NOV-SHARED')).toHaveLength(2);
        expect(report.clientDetails.find((c: any) => c.name === 'One').assignedCount).toBe(2);
        expect(report.clientDetails.find((c: any) => c.name === 'Two').assignedCount).toBe(0);
        expect(report.clientDetails.find((c: any) => c.name === 'Two').totalSeconds).toBe(10800);
        expect(report.dailyRollups.find((r: any) => r.date === '2026-11-05' && r.email === A).workSec).toBe(3600);
        const oneDay = E.build(input, { viewer: users[3], period: { mode: 'custom', from: '2026-11-05', to: '2026-11-05' } });
        expect(oneDay.kpis.totalSec).toBe(3600);
        const individuals = users.map(u => E.build(input, { viewer: users[3], period: month, filters: { employee: u.email } }));
        for (const key of ['totalSec','capacitySec','assigned','completed','pending','timeEntries','aggregateEntries']) {
            expect(individuals.reduce((total: number, r: any) => total + r.kpis[key], 0)).toBe(report.kpis[key]);
        }
        win.MyMonthlyReport.handleUserChange('all');
        const monthly = win.MyMonthlyReportState.cachedReportData;
        expect(monthly.employee.email).toBe('all');
        expect(monthly.allTasks).toHaveLength(report.kpis.assigned);
        expect(monthly.timingTasks.reduce((total: number, r: any) => total + r.workingTimeSec, 0)).toBe(report.kpis.totalSec);
        expect(Object.values(monthly.dailyAttendanceMap).reduce((total: number, r: any) => total + r.totalWorkSec, 0)).toBe(report.kpis.totalSec);
        expect(monthly.dailyAttendanceMap['2026-11-06'].aggregateSec).toBe(123);
        expect(monthly.clientTiming.reduce((total: number, r: any) => total + r.totalSeconds, 0)).toBe(report.kpis.totalSec);
        expect(monthly.activeClients).toBe(report.kpis.activeClients);
    });

    it('does not double-deduct breaks already excluded from saved duration; deduplication is order-independent and in-place corrections refresh', () => {
        const old = { id: 'revised', taskId: 'NOV-1', userId: A, startTime: at(11, 3, 10), endTime: at(11, 3, 12), durationSeconds: 3000, updatedAt: at(11, 3, 12) };
        const corrected = { ...old, durationSeconds: 5400, updatedAt: at(11, 3, 13) };
        const events = [{ userId: A, timestamp: at(11, 3, 11), type: 'break_end', duration: 1800000 }];
        const input = { ...ctx, timeLogs: [old, corrected], attendanceEvents: events };
        const build = () => win.OneReportEngine.build(input, { viewer: users[0], period: month });
        expect(build().kpis.totalSec).toBe(5400);
        input.timeLogs.reverse();
        expect(build().kpis.totalSec).toBe(5400);
        corrected.durationSeconds = 4800;
        expect(build().kpis.totalSec).toBe(4800);
        expect(build().reconciliation.ok).toBe(true);
    });

    it('separates creator quality, reviewer workload, missing scores, and duplicate reviews', () => {
        const qc = { id: 'qc1', taskId: 'NOV-1', assigneeEmail: A, qcEmail: B, status: 'Rework', timestamp: at(11, 3, 14) };
        const input = { ...ctx, qcReports: [qc, { ...qc }, { ...qc, id: 'qc2', status: 'Approved', timestamp: at(11, 3, 15) }] };
        const build = (employee: string) => win.OneReportEngine.build(input, { viewer: users[3], period: month, filters: { employee } });
        const creator = build(A), reviewer = build(B);
        expect(creator.kpis.qcPassed).toBe(1);
        expect(creator.kpis.qcFailed).toBe(1);
        expect(creator.kpis.qcPassRate).toBe(.5);
        expect(creator.scorecard.summary.qcScore).toBeNull();
        expect(reviewer.qc.rows).toHaveLength(2);
        expect(reviewer.kpis.qcPassRate).toBeNull();
        expect(reviewer.scorecard.summary.qcReviews).toBe(0);
        expect(creator.reconciliation.ok).toBe(true);
        expect(reviewer.reconciliation.ok).toBe(true);
    });

    it('writes only the employee assessment to the UID-scoped Firebase review path', async () => {
        const els = new Map<string, any>(['mmr-goals-text','mmr-self-assessment-text','mmr-manager-feedback-text','mmr-goals-sync-status','mmr-goals-save'].map(id => [id, { value: '', disabled: false, textContent: '' }]));
        win.document = { getElementById: (id: string) => els.get(id) || null };
        win.db = {};
        const set = vi.fn().mockResolvedValue(undefined);
        win.rtdb = { ref: (_db: any, p: string) => p, get: vi.fn().mockResolvedValue({ val: () => ({ manager: { feedback: 'Manager only' } }) }), set };
        win.MyMonthlyReport.refresh();
        win.MyMonthlyReport.switchSubTab('goals');
        await Promise.resolve();
        els.get('mmr-goals-text').value = 'Improve QC';
        els.get('mmr-self-assessment-text').value = 'Review brand guidelines';
        els.get('mmr-manager-feedback-text').value = 'Tampered';
        await win.saveMonthlyGoalsAndFeedback();
        expect(set).toHaveBeenCalledWith('report_reviews/uid-worker/2026-11/employee', expect.objectContaining({ goals: 'Improve QC', selfAssessment: 'Review brand guidelines', updatedBy: 'uid-worker' }));
        expect(set.mock.calls[0][1]).not.toHaveProperty('feedback');
    });

    it('writes only manager feedback when an authorised manager reviews another employee', async () => {
        const els = new Map<string, any>(['mmr-goals-text','mmr-self-assessment-text','mmr-manager-feedback-text','mmr-goals-sync-status','mmr-goals-save'].map(id => [id, { value: '', disabled: false, textContent: '' }]));
        win.document = { getElementById: (id: string) => els.get(id) || null };
        win.currentUser = users[3];
        win.db = {};
        const set = vi.fn().mockResolvedValue(undefined);
        win.rtdb = { ref: (_db: any, p: string) => p, get: vi.fn().mockResolvedValue({ val: () => ({ employee: { goals: 'Original' } }) }), set };
        win.MyMonthlyReport.handleUserChange(A);
        win.MyMonthlyReport.switchSubTab('goals');
        await Promise.resolve();
        expect(els.get('mmr-goals-text').disabled).toBe(true);
        expect(els.get('mmr-manager-feedback-text').disabled).toBe(false);
        els.get('mmr-goals-text').value = 'Tampered goals';
        els.get('mmr-manager-feedback-text').value = 'Review progress next month';
        await win.saveMonthlyGoalsAndFeedback();
        expect(set).toHaveBeenCalledWith('report_reviews/uid-worker/2026-11/manager', expect.objectContaining({ feedback: 'Review progress next month', updatedBy: 'uid-manager' }));
        expect(set.mock.calls[0][1]).not.toHaveProperty('goals');
    });
});
