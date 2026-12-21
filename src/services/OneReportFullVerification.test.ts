import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const ROOT = path.resolve(__dirname, '../..');

function colLettersToNum(letters: string): number {
    let n = 0;
    for (let i = 0; i < letters.length; i++) {
        n = n * 26 + (letters.charCodeAt(i) - 64);
    }
    return n;
}

function parseRef(ref: string | number, col?: number): { r: number; c: number } {
    if (typeof ref === 'number' && typeof col === 'number') return { r: ref, c: col };
    const m = String(ref).match(/^([A-Z]+)(\d+)$/i);
    if (!m) throw new Error(`Invalid cell ref: ${ref}`);
    return { r: Number(m[2]), c: colLettersToNum(m[1].toUpperCase()) };
}

function createFakeExcelJS() {
    class FakeCell {
        value: any = undefined;
        numFmt: string = '';
        font: any = undefined;
        fill: any = undefined;
        border: any = undefined;
        alignment: any = undefined;
    }
    class FakeRow {
        private sheet: FakeWorksheet;
        private rowIdx: number;
        height: number = 18;
        constructor(sheet: FakeWorksheet, rowIdx: number) {
            this.sheet = sheet;
            this.rowIdx = rowIdx;
        }
        getCell(col: number) {
            return this.sheet.getCell(this.rowIdx, col);
        }
        set values(arr: any[]) {
            arr.forEach((v, idx) => {
                this.getCell(idx + 1).value = v;
            });
        }
    }
    class FakeWorksheet {
        name: string;
        properties: any;
        views: any[] = [];
        autoFilter: any = null;
        pageSetup: any = {};
        headerFooter: any = {};
        cells = new Map<string, FakeCell>();
        rows = new Map<number, FakeRow>();
        columns = new Map<number, { width?: number }>();
        merged: any[] = [];
        constructor(name: string, opts: any = {}) {
            this.name = name;
            this.properties = opts.properties || {};
        }
        getRow(r: number) {
            if (!this.rows.has(r)) this.rows.set(r, new FakeRow(this, r));
            return this.rows.get(r)!;
        }
        getColumn(c: number) {
            if (!this.columns.has(c)) this.columns.set(c, {});
            return this.columns.get(c)!;
        }
        getCell(rOrRef: number | string, c?: number) {
            const { r, c: col } = parseRef(rOrRef, c);
            const k = `${r}:${col}`;
            if (!this.cells.has(k)) this.cells.set(k, new FakeCell());
            return this.cells.get(k)!;
        }
        mergeCells(r1: number, c1: number, r2: number, c2: number) {
            this.merged.push([r1, c1, r2, c2]);
        }
        cellVal(ref: string) {
            const c = this.getCell(ref);
            return c.value && typeof c.value === 'object' && 'result' in c.value ? c.value.result : c.value;
        }
        cellFormula(ref: string) {
            const c = this.getCell(ref);
            return c.value && typeof c.value === 'object' && 'formula' in c.value ? c.value.formula : null;
        }
    }
    class FakeWorkbook {
        creator = '';
        created: Date | null = null;
        calcProperties: any = {};
        sheets: FakeWorksheet[] = [];
        addWorksheet(name: string, opts?: any) {
            const ws = new FakeWorksheet(name, opts);
            this.sheets.push(ws);
            return ws;
        }
        getWorksheet(name: string) {
            return this.sheets.find(s => s.name === name);
        }
        eachSheet(fn: (ws: FakeWorksheet) => void) {
            this.sheets.forEach(fn);
        }
        xlsx = {
            writeBuffer: async () => new Uint8Array([1, 2, 3]).buffer
        };
    }
    return { Workbook: FakeWorkbook };
}

function buildNov2026Fixture() {
    const tAt = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).getTime();
    const USERS = [
        { email: 'nanjil@vilpower.com', name: 'Nanjil Manohar S', role: 'Head of Operations' },
        { email: 'digitalmarketing@vilpower.com', name: 'Palanirajan R', role: 'Senior Manager - Digital Executions & Delivery' },
        { email: 'murugeshvilpower@gmail.com', name: 'Murugesh Kumar A', role: 'Manager - Social Media & Client Accounts' },
        { email: 'barathvilpower@gmail.com', name: 'Barath Magesh M', role: 'Manager - Creative Content & Visual' },
        { email: 'muthuvilpower@gmail.com', name: 'Muthu', role: 'Junior Video Editor' },
        { email: 'snehavilpower@gmail.com', name: 'Sneha S', role: 'Team Member' },
        { email: 'karthikavilpower@gmail.com', name: 'Karthika K', role: 'Graphic Designer Associate' },
        { email: 'immanuelvilpower@gmail.com', name: 'Immanuel Raja S', role: 'Video Producer Associate' },
        { email: 'ajithvilpower@gmail.com', name: 'Ajith', role: 'Social Media Executive' },
        { email: 'alexvilpower@gmail.com', name: 'Alex', role: 'Team Member' },
        { email: 'princevilpower@gmail.com', name: 'Prince', role: 'Business Development Executive' }
    ];

    const officialLeaves = [
        { key: 'ol-deepavali', title: 'Deepavali Holiday', date: '2026-11-09', endDate: '2026-11-09', notes: 'Festival' }
    ];

    // Matches the November 2026 HR Leave Calendar + Attendance sheet scenario
    const requests = [
        { key: 'r1', type: 'leave', userId: 'digitalmarketing@vilpower.com', status: 'approved', fromDate: '2026-11-02', toDate: '2026-11-02', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r2', type: 'saturday', userId: 'digitalmarketing@vilpower.com', status: 'approved', date: '2026-11-07' },
        { key: 'r3', type: 'leave', userId: 'snehavilpower@gmail.com', status: 'approved', fromDate: '2026-11-10', toDate: '2026-11-10', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r4', type: 'leave', userId: 'alexvilpower@gmail.com', status: 'approved', fromDate: '2026-11-10', toDate: '2026-11-10', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r5', type: 'leave', userId: 'ajithvilpower@gmail.com', status: 'approved', fromDate: '2026-11-11', toDate: '2026-11-11', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r6', type: 'saturday', userId: 'barathvilpower@gmail.com', status: 'approved', date: '2026-11-14' },
        { key: 'r7', type: 'saturday', userId: 'nanjil@vilpower.com', status: 'approved', date: '2026-11-14' },
        // Same-day leave on Nanjil's Saturday off should NOT double-count
        { key: 'r8', type: 'leave', userId: 'nanjil@vilpower.com', status: 'approved', fromDate: '2026-11-14', toDate: '2026-11-14', leaveType: 'Casual Leave', leaveDuration: 'full' },
        // Pending leave should NOT count in Leave Days
        { key: 'r9', type: 'leave', userId: 'immanuelvilpower@gmail.com', status: 'pending', fromDate: '2026-11-17', toDate: '2026-11-17', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r10', type: 'leave', userId: 'digitalmarketing@vilpower.com', status: 'approved', fromDate: '2026-11-17', toDate: '2026-11-17', leaveType: 'Casual Leave', leaveDuration: 'first_half', leaveDurationLabel: '1st Half', leaveDays: 0.5 },
        { key: 'r11', type: 'leave', userId: 'ajithvilpower@gmail.com', status: 'approved', fromDate: '2026-11-17', toDate: '2026-11-17', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r12', type: 'leave', userId: 'karthikavilpower@gmail.com', status: 'approved', fromDate: '2026-11-20', toDate: '2026-11-20', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r13', type: 'saturday', userId: 'ajithvilpower@gmail.com', status: 'approved', date: '2026-11-21' },
        { key: 'r14', type: 'saturday', userId: 'karthikavilpower@gmail.com', status: 'approved', date: '2026-11-21' },
        { key: 'r15', type: 'leave', userId: 'muthuvilpower@gmail.com', status: 'approved', fromDate: '2026-11-27', toDate: '2026-11-27', leaveType: 'Casual Leave', leaveDuration: 'first_half', leaveDays: 0.5 },
        { key: 'r16', type: 'leave', userId: 'nanjil@vilpower.com', status: 'approved', fromDate: '2026-11-27', toDate: '2026-11-27', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r17', type: 'leave', userId: 'nanjil@vilpower.com', status: 'approved', fromDate: '2026-11-28', toDate: '2026-11-28', leaveType: 'Casual Leave', leaveDuration: 'second_half', leaveDays: 0.5 },
        { key: 'r18', type: 'saturday', userId: 'snehavilpower@gmail.com', status: 'approved', date: '2026-11-28' },
        { key: 'r19', type: 'leave', userId: 'snehavilpower@gmail.com', status: 'approved', fromDate: '2026-11-28', toDate: '2026-11-28', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r20', type: 'saturday', userId: 'alexvilpower@gmail.com', status: 'approved', date: '2026-11-28' },
        { key: 'r21', type: 'leave', userId: 'karthikavilpower@gmail.com', status: 'approved', fromDate: '2026-11-30', toDate: '2026-11-30', leaveType: 'Casual Leave', leaveDuration: 'full' },
        { key: 'r22', type: 'leave', userId: 'muthuvilpower@gmail.com', status: 'approved', fromDate: '2026-11-30', toDate: '2026-11-30', leaveType: 'Casual Leave', leaveDuration: 'second_half', leaveDays: 0.5 },
        { key: 'r23', type: 'leave', userId: 'nanjil@vilpower.com', status: 'approved', fromDate: '2026-11-30', toDate: '2026-11-30', leaveType: 'Casual Leave', leaveDuration: 'full' }
    ];

    const tasks = [
        { id: 'NOV-101', desc: 'Diwali Poster Design', client: 'Sri Lakshmi', assigneeEmail: 'karthikavilpower@gmail.com', status: 'Done', createdAt: tAt(2, 9), completedAt: tAt(5, 18), taskType: 'jira' },
        { id: 'NOV-102', desc: 'Product Reel Video Edit', client: 'SKM', assigneeEmail: 'muthuvilpower@gmail.com', status: 'In Progress', createdAt: tAt(3, 9), duedate: '2026-11-20', taskType: 'jira' },
        { id: 'M-100', desc: 'Sales proposal for new lead', client: 'Internal', assigneeEmail: 'princevilpower@gmail.com', status: 'In Progress', createdAt: tAt(4, 10), duedate: '2026-11-25', manual: true },
        { id: 'M-SHOOT-1-0', desc: 'Factory Shoot', client: 'Sri Lakshmi', assigneeEmail: 'immanuelvilpower@gmail.com', status: 'Shoot Completed', duedate: '2026-11-18', shootPlan: true, shootGroupId: 'SHOOT-1', manual: true },
        { id: 'M-SHOOT-1-1', desc: 'Factory Shoot', client: 'Sri Lakshmi', assigneeEmail: 'barathvilpower@gmail.com', status: 'Shoot Completed', duedate: '2026-11-18', shootPlan: true, shootGroupId: 'SHOOT-1', manual: true }
    ];

    const timeLogs = [
        { id: 'tl1', taskId: 'NOV-101', taskDesc: 'Diwali Poster Design', client: 'Sri Lakshmi', userId: 'karthikavilpower@gmail.com', startTime: tAt(5, 10, 0), endTime: tAt(5, 14, 0), durationSeconds: 14400 },
        { id: 'tl2', taskId: 'NOV-102', taskDesc: 'Product Reel Video Edit', client: 'SKM', userId: 'muthuvilpower@gmail.com', startTime: tAt(6, 10, 0), endTime: tAt(6, 13, 0), durationSeconds: 10800 },
        { id: 'tl3', taskId: 'M-100', taskDesc: 'Sales proposal for new lead', client: 'General', userId: 'princevilpower@gmail.com', startTime: tAt(4, 11, 0), endTime: tAt(4, 12, 0), durationSeconds: 3600 },
        { id: 'tl4', taskId: 'M-SHOOT-1-0', taskDesc: 'Factory Shoot', client: 'Sri Lakshmi', userId: 'immanuelvilpower@gmail.com', startTime: tAt(18, 10, 0), endTime: tAt(18, 13, 0), durationSeconds: 10800 },
        { id: 'tl5', taskId: 'M-SHOOT-1-1', taskDesc: 'Factory Shoot', client: 'Sri Lakshmi', userId: 'barathvilpower@gmail.com', startTime: tAt(18, 10, 0), endTime: tAt(18, 13, 0), durationSeconds: 10800 },
        // Formula-injection safety check client name
        { id: 'tl6', taskId: 'NOV-103', taskDesc: '=SUM(A1)', client: '=Acme*', userId: 'alexvilpower@gmail.com', startTime: tAt(12, 10, 0), endTime: tAt(12, 12, 0), durationSeconds: 7200 },
        // Break log must be excluded
        { id: 'tl7', taskId: 'BREAK', taskDesc: 'Lunch Break', client: 'General', userId: 'karthikavilpower@gmail.com', startTime: tAt(5, 13, 0), endTime: tAt(5, 13, 30), durationSeconds: 1800 }
    ];

    const attendanceEvents = [
        { userId: 'karthikavilpower@gmail.com', type: 'check_in', timestamp: tAt(5, 9, 30), date: '2026-11-05' },
        { userId: 'karthikavilpower@gmail.com', type: 'break_end', duration: 1800000, timestamp: tAt(5, 13, 30), date: '2026-11-05' },
        // Duplicate break_end at exact same interval should NOT double-count!
        { userId: 'karthikavilpower@gmail.com', type: 'break_end', duration: 1800000, timestamp: tAt(5, 13, 30), date: '2026-11-05' },
        { userId: 'karthikavilpower@gmail.com', type: 'check_out', timestamp: tAt(5, 18, 30), date: '2026-11-05' },
        // Late check-in (> 9:45 AM) with missing check-out
        { userId: 'muthuvilpower@gmail.com', type: 'check_in', timestamp: tAt(6, 9, 46), date: '2026-11-06' },
        // Check-ins for remaining staff so all 11 appear in the November 2026 report
        { userId: 'ajithvilpower@gmail.com', type: 'check_in', timestamp: tAt(2, 9, 30), date: '2026-11-02' },
        { userId: 'ajithvilpower@gmail.com', type: 'check_out', timestamp: tAt(2, 18, 30), date: '2026-11-02' },
        { userId: 'murugeshvilpower@gmail.com', type: 'check_in', timestamp: tAt(2, 9, 40), date: '2026-11-02' },
        { userId: 'murugeshvilpower@gmail.com', type: 'check_out', timestamp: tAt(2, 18, 30), date: '2026-11-02' },
        { userId: 'nanjil@vilpower.com', type: 'check_in', timestamp: tAt(2, 9, 45), date: '2026-11-02' },
        { userId: 'nanjil@vilpower.com', type: 'check_out', timestamp: tAt(2, 18, 30), date: '2026-11-02' },
        { userId: 'digitalmarketing@vilpower.com', type: 'check_in', timestamp: tAt(3, 9, 20), date: '2026-11-03' },
        { userId: 'digitalmarketing@vilpower.com', type: 'check_out', timestamp: tAt(3, 18, 30), date: '2026-11-03' },
        { userId: 'snehavilpower@gmail.com', type: 'check_in', timestamp: tAt(3, 9, 35), date: '2026-11-03' },
        { userId: 'snehavilpower@gmail.com', type: 'check_out', timestamp: tAt(3, 18, 30), date: '2026-11-03' }
    ];

    const qcReports = [
        { id: 'qc1', taskId: 'NOV-101', assigneeEmail: 'karthikavilpower@gmail.com', qcEmail: 'snehavilpower@gmail.com', status: 'Rework', mistakeItems: ['Design|Spacing'], durationSeconds: 300, timestamp: tAt(4, 15, 0) },
        { id: 'qc2', taskId: 'NOV-101', assigneeEmail: 'karthikavilpower@gmail.com', qcEmail: 'snehavilpower@gmail.com', status: 'Approved', durationSeconds: 200, timestamp: tAt(5, 16, 0) }
    ];

    return {
        staff: USERS,
        users: USERS,
        adminEmails: ['nanjil@vilpower.com', 'digitalmarketing@vilpower.com'],
        managerEmails: ['murugeshvilpower@gmail.com'],
        approvalChains: {},
        tasks,
        timeLogs,
        attendanceEvents,
        qcReports,
        requests,
        officialLeaves
    };
}

describe('One Report – Full End-to-End Accuracy & Export Verification', () => {
    let dom: JSDOM;
    let win: any;

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date(2026, 11, 2, 16, 5, 0)); // 02 Dec 2026, 16:05

        dom = new JSDOM('<!doctype html><html><body><div id="view-one-report-panel"></div></body></html>', {
            url: 'http://localhost/',
            runScripts: 'dangerously'
        });
        win = dom.window;
        win.URL.createObjectURL = vi.fn(() => 'blob:mock');
        win.URL.revokeObjectURL = vi.fn();

        const fixture = buildNov2026Fixture();
        win.USERS = fixture.staff;
        win.ADMIN_EMAILS = fixture.adminEmails;
        win.MANAGER_EMAILS = fixture.managerEmails;
        win.LEAVE_APPROVAL_CHAINS = fixture.approvalChains;
        win.tasks = fixture.tasks;
        win.allTimeLogs = fixture.timeLogs;
        win.attendanceEvents = fixture.attendanceEvents;
        win.allQcReports = fixture.qcReports;
        win.currentUser = { email: 'nanjil@vilpower.com', name: 'Nanjil Manohar S', role: 'Head of Operations' };
        win.isAdmin = () => true;
        win.isManager = () => false;
        win.isLeaveOrganiser = () => false;
        win.toast = vi.fn();

        // Mock RTDB that holds requests & official_leaves
        win.db = {};
        win.rtdb = {
            ref: (_db: any, p: string) => p,
            get: async (p: string) => ({
                val: () => p === 'worksync/requests'
                    ? Object.fromEntries(fixture.requests.map(r => [r.key, r]))
                    : Object.fromEntries(fixture.officialLeaves.map(h => [h.key, h]))
            })
        };

        win.eval(fs.readFileSync(path.join(ROOT, 'js/reportingEngine.js'), 'utf8'));
        win.eval(fs.readFileSync(path.join(ROOT, 'js/oneReportEngine.js'), 'utf8'));
        win.eval(fs.readFileSync(path.join(ROOT, 'js/oneReport.js'), 'utf8'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('reproduces November 2026 Leave Calendar & Attendance working/leave days accurately across all 11 staff', async () => {
        await win.OneReport.reloadLeaves();
        win.OneReport.setPeriodMode('month');
        win.OneReport.setPeriodValue('month', '2026-11');

        const m = win.OneReport.getModel();
        expect(m).toBeTruthy();
        expect(m.leavesSummary.sundays).toEqual([
            '2026-11-01', '2026-11-08', '2026-11-15', '2026-11-22', '2026-11-29'
        ]);
        expect(m.leavesSummary.capOfficialHolidayDays).toBe(1); // Deepavali Nov 9

        const expectedByName: Record<string, { workingDays: number; leaveDays: number; satOff: number }> = {
            'Ajith': { workingDays: 23, leaveDays: 2, satOff: 1 },
            'Alex': { workingDays: 23, leaveDays: 1, satOff: 1 },
            'Barath Magesh M': { workingDays: 23, leaveDays: 0, satOff: 1 },
            'Immanuel Raja S': { workingDays: 24, leaveDays: 0, satOff: 0 }, // pending ignored
            'Karthika K': { workingDays: 23, leaveDays: 2, satOff: 1 },
            'Murugesh Kumar A': { workingDays: 24, leaveDays: 0, satOff: 0 },
            'Muthu': { workingDays: 24, leaveDays: 1, satOff: 0 }, // 0.5 + 0.5
            'Nanjil Manohar S': { workingDays: 23, leaveDays: 2.5, satOff: 1 }, // Nov 14 Sat off + leave deduplicated; Nov 27,28(0.5),30 = 2.5
            'Palanirajan R': { workingDays: 23, leaveDays: 1.5, satOff: 1 }, // Nov 2 (1) + Nov 17 (0.5)
            'Prince': { workingDays: 24, leaveDays: 0, satOff: 0 },
            'Sneha S': { workingDays: 23, leaveDays: 1, satOff: 1 } // Nov 10 (1), Nov 28 Sat off + leave deduplicated
        };

        expect(m.team).toHaveLength(11);
        m.team.forEach((r: any) => {
            const exp = expectedByName[r.employee];
            expect(exp, `Unexpected employee ${r.employee}`).toBeDefined();
            expect(r.workingDays).toBe(exp.workingDays);
            expect(r.leaveDays).toBe(exp.leaveDays);
            expect(r.saturdayOffDays).toBe(exp.satOff);
            expect(r.availableSec).toBe((exp.workingDays - exp.leaveDays) * 8 * 3600);
        });

        // Duplicate break_end at exact same interval is merged (30m, NOT 60m)
        const karthikaAtt = m.attendance.rows.find((r: any) => r.employee === 'Karthika K');
        expect(karthikaAtt.presentDays).toBe(1);
        expect(karthikaAtt.lateArrivals).toBe(0); // 9:30 <= 9:45
        expect(karthikaAtt.breakSec).toBe(1800);
        expect(karthikaAtt.workSec).toBe(9 * 3600 - 1800);

        const muthuAtt = m.attendance.rows.find((r: any) => r.employee === 'Muthu');
        expect(muthuAtt.presentDays).toBe(1);
        expect(muthuAtt.lateArrivals).toBe(1); // 9:46 > 9:45
        expect(muthuAtt.missingCheckout).toBe(1);
        expect(muthuAtt.workSec).toBe(0);
    });

    it('renders all 12 UI tabs cleanly with matching totals and zero errors', async () => {
        await win.OneReport.reloadLeaves();
        win.OneReport.setPeriodMode('month');
        win.OneReport.setPeriodValue('month', '2026-11');

        const tabs = ['overview', 'scorecard', 'team', 'leaves', 'clients', 'matrix', 'breakdown', 'timelog', 'performance', 'qc', 'shoots', 'attendance', 'decisions', 'development'];
        tabs.forEach(tab => {
            win.OneReport.switchTab(tab);
            const body = win.document.getElementById('or-tab-body')!.innerHTML;
            expect(body.length).toBeGreaterThan(50);
        });

        // Verify Employee Scorecard tab renders the 12 KPI cards, reporting period banner, and per-employee breakdown
        win.OneReport.switchTab('scorecard');
        const scorecardHtml = win.document.getElementById('or-tab-body')!.textContent!;
        expect(scorecardHtml).toContain('Reporting Period:');
        expect(scorecardHtml).toContain('Total Assigned Tasks');
        expect(scorecardHtml).toContain('Jira Assigned Tasks');
        expect(scorecardHtml).toContain('Internal Assigned Tasks');
        expect(scorecardHtml).toContain('Delivery Score');
        expect(scorecardHtml).toContain('Total Break Time');

        // Verify KPI cards reflect engine totals (15.50 h total = 55800s; 30m break deducted from Karthika's overlapping session)
        const kpisText = win.document.getElementById('or-kpis')!.textContent!;
        expect(kpisText).toContain('15.50 h');

        // Verify Detailed Time Log includes Check-In and Check-Out columns
        win.OneReport.switchTab('timelog');
        const timelogHtml = win.document.getElementById('or-tab-body')!.textContent!;
        expect(timelogHtml).toContain('Check-In');
        expect(timelogHtml).toContain('Check-Out');
    });

    it('builds all 14 Excel sheets with reconciled formulas, cached totals, and exact figures', async () => {
        await win.OneReport.reloadLeaves();
        win.OneReport.setPeriodMode('month');
        win.OneReport.setPeriodValue('month', '2026-11');

        const m = win.OneReport.getModel();
        const FakeExcelJS = createFakeExcelJS();
        const wb = win.OneReport._buildWorkbook(m, FakeExcelJS);

        expect(wb.sheets.map((s: any) => s.name)).toEqual([
            'Report Overview', 'How to Use', 'Setup', 'Time Log', 'Team Summary',
            'Client Summary', 'Member x Client', 'Task Breakdown', 'Attendance',
            'Leave Summary', 'Task Performance', 'QC Report', 'Shoot Report',
            'Employee Scorecard'
        ]);

        const totalHrs = m.kpis.totalSec / 3600; // 15.5h (3.5 + 3 + 1 + 3 + 3 + 2)
        expect(totalHrs).toBe(15.5);

        // 1. Time Log sheet total
        const wsLog = wb.getWorksheet('Time Log')!;
        const logTotalRow = 4 + m.entries.length + 1;
        expect(wsLog.cellFormula(`L${logTotalRow}`)).toBe(`SUBTOTAL(9,L5:L${4 + m.entries.length})`);
        expect(wsLog.cellVal(`L${logTotalRow}`)).toBeCloseTo(totalHrs, 6);

        // 2. Team Summary sheet totals & formulas
        const wsTeam = wb.getWorksheet('Team Summary')!;
        const tTotRow = 4 + m.team.length + 1;
        expect(wsTeam.cellVal(`D${tTotRow}`)).toBeCloseTo(totalHrs, 6);
        expect(wsTeam.cellVal(`H${tTotRow}`)).toBeCloseTo(11, 6); // 2+1+0+0+2+0+1+2.5+1.5+0+1 = 11

        // 3. Report Overview links directly to Team Summary total row
        const wsOverview = wb.getWorksheet('Report Overview')!;
        let foundOverviewTotal = false;
        wsOverview.cells.forEach((cell: any) => {
            if (cell.value && cell.value.formula === `'Team Summary'!D${tTotRow}`) {
                foundOverviewTotal = true;
                expect(cell.value.result).toBeCloseTo(totalHrs, 6);
            }
        });
        expect(foundOverviewTotal).toBe(true);

        // 4. Client Summary, Member x Client, Task Breakdown reconcile to totalHrs
        const wsClient = wb.getWorksheet('Client Summary')!;
        const cTotRow = 4 + m.clients.length + 1;
        expect(wsClient.cellVal(`B${cTotRow}`)).toBeCloseTo(totalHrs, 6);
        expect(wsClient.cellVal(`C${cTotRow}`)).toBe(1);

        const wsMatrix = wb.getWorksheet('Member x Client')!;
        const mTotRow = 4 + m.matrix.rows.length + 1;
        const mTotalColIdx = 3 + m.matrix.clients.length;
        expect(wsMatrix.getCell(mTotRow, mTotalColIdx).value.result).toBeCloseTo(totalHrs, 6);

        const wsBreak = wb.getWorksheet('Task Breakdown')!;
        const bTotRow = 4 + m.taskBreakdown.length + 1;
        expect(wsBreak.cellVal(`E${bTotRow}`)).toBeCloseTo(totalHrs, 6);
        expect(wsBreak.cellVal(`F${bTotRow}`)).toBe(1);

        // 5. Attendance sheet TOTAL row has cached results matching model
        const wsAtt = wb.getWorksheet('Attendance')!;
        const aTotRow = 4 + m.attendance.rows.length + 1;
        expect(wsAtt.cellVal(`C${aTotRow}`)).toBe(7); // 7 present days across staff
        expect(wsAtt.cellVal(`D${aTotRow}`)).toBe(11); // 11 leave days
        expect(wsAtt.cellVal(`E${aTotRow}`)).toBe(1); // 1 late arrival (9:46 > 9:45; 9:45 is on time)
        expect(wsAtt.cellVal(`F${aTotRow}`)).toBeCloseTo(0.5, 6); // 1800s = 0.5h
        expect(wsAtt.cellVal(`G${aTotRow}`)).toBeCloseTo(53 + 1 / 6, 6); // 8.5 + 9 + (8+50/60) + (8+45/60) + (9+10/60) + (8+55/60)
        expect(wsAtt.cellVal(`H${aTotRow}`)).toBe(1); // 1 missing checkout

        // 6. Leave Summary, Task Performance, QC, Shoot
        const wsLeaves = wb.getWorksheet('Leave Summary')!;
        const lTotRow = 4 + m.leavesSummary.perEmployee.length + 1;
        expect(wsLeaves.cellVal(`E${lTotRow}`)).toBeCloseTo(11, 6);

        const wsPerf = wb.getWorksheet('Task Performance')!;
        const pTotRow = 4 + m.performance.length + 1;
        expect(wsPerf.cellVal(`B${pTotRow}`)).toBe(m.performanceTotals.assigned);
        expect(wsPerf.cellVal(`C${pTotRow}`)).toBe(m.performanceTotals.completed);

        const wsQc = wb.getWorksheet('QC Report')!;
        expect(wsQc.cellVal('B8')).toBe(2); // Reviews

        const wsShoot = wb.getWorksheet('Shoot Report')!;
        expect(wsShoot.cellVal('F5')).toBeCloseTo(3, 6); // wall duration 3h (not 6h)
        expect(wsShoot.cellVal('G5')).toBeCloseTo(6, 6); // person-hours 6h

        // 7. Employee Scorecard sheet totals & formulas reconcile
        const wsScorecard = wb.getWorksheet('Employee Scorecard')!;
        const scTotRow = 4 + m.scorecard.rows.length + 1;
        expect(wsScorecard.cellVal(`D${scTotRow}`)).toBe(m.scorecard.summary.totalAssigned);
        expect(wsScorecard.cellVal(`E${scTotRow}`)).toBe(m.scorecard.summary.jiraAssigned);
        expect(wsScorecard.cellVal(`F${scTotRow}`)).toBe(m.scorecard.summary.internalAssigned);
        expect(wsScorecard.cellVal(`L${scTotRow}`)).toBeCloseTo(totalHrs, 6);
    });

    it('exports CSV with exact totals and formula-injection protection', async () => {
        await win.OneReport.reloadLeaves();
        win.OneReport.setPeriodMode('month');
        win.OneReport.setPeriodValue('month', '2026-11');

        let capturedBlob: any = null;
        const origBlob = win.Blob;
        win.Blob = class extends origBlob {
            parts: any[];
            constructor(parts: any[], opts: any) {
                super(parts, opts);
                this.parts = parts;
                capturedBlob = parts.join('');
            }
        };

        await win.OneReport.exportCsv();
        expect(capturedBlob).toBeTruthy();
        const lines = capturedBlob.replace(/^\uFEFF/, '').split('\r\n');
        // Header + 6 non-break logs + TOTAL = 8 lines
        expect(lines).toHaveLength(8);
        expect(lines[lines.length - 1]).toContain('TOTAL');
        expect(lines[lines.length - 1]).toContain('15.50');
        expect(lines[lines.length - 1]).toContain('15:30');
        // Leading '=' in client/description must be neutralized with leading single quote
        expect(capturedBlob).toContain("'=Acme*");
        expect(capturedBlob).toContain("'=SUM(A1)");
    });

    it('exports PDF with all summary figures and detail sections cleanly', async () => {
        await win.OneReport.reloadLeaves();
        win.OneReport.setPeriodMode('month');
        win.OneReport.setPeriodValue('month', '2026-11');

        // Pretend CDN scripts already loaded and stub jsPDF + autoTable + fetch
        win.fetch = vi.fn(async () => ({ ok: false }));
        const autoTableCalls: any[] = [];
        const savedFiles: string[] = [];
        function FakeJsPDF(this: any) {
            this.internal = {
                pageSize: { getWidth: () => 595, getHeight: () => 842 },
                getNumberOfPages: () => 2
            };
            this.lastAutoTable = { finalY: 200 };
            this.text = vi.fn();
            this.setFont = vi.fn();
            this.setFontSize = vi.fn();
            this.setTextColor = vi.fn();
            this.setDrawColor = vi.fn();
            this.setFillColor = vi.fn();
            this.setLineWidth = vi.fn();
            this.line = vi.fn();
            this.rect = vi.fn();
            this.roundedRect = vi.fn();
            this.getTextWidth = (s: string) => String(s).length * 5;
            this.splitTextToSize = (s: string) => [String(s)];
            this.addPage = vi.fn();
            this.setPage = vi.fn();
            this.addImage = vi.fn();
            this.save = (name: string) => savedFiles.push(name);
            this.autoTable = (cfg: any) => {
                autoTableCalls.push(cfg);
                this.lastAutoTable = { finalY: (cfg.startY || 100) + 60 };
            };
        }
        win.jspdf = { jsPDF: FakeJsPDF };
        // Pre-mark CDN script tags so loadScript resolves without network
        const origCreate = win.document.createElement.bind(win.document);
        win.document.createElement = (tag: string) => {
            const el = origCreate(tag);
            if (tag === 'script') {
                Promise.resolve().then(() => el.onload && el.onload());
            }
            return el;
        };

        await win.OneReport.exportPdf();
        expect(savedFiles).toEqual(['VilPower_One_Report_November_2026.pdf']);
        // 9 detail tables: Team, Client, Task categories, Task perf, QC, Shoots, Attendance, Leave summary, Employee scorecard
        expect(autoTableCalls).toHaveLength(9);
        // Team summary foot includes total leave days '11'
        expect(autoTableCalls[0].foot[0]).toContain('11');
    });

    it('computes individual Employee Scorecard metrics (Jira/Internal split, rework loops, QC & delivery score, prev month delta)', async () => {
        await win.OneReport.reloadLeaves();
        win.OneReport.setPeriodMode('month');
        win.OneReport.setPeriodValue('month', '2026-11');
        win.OneReport.setFilter('employee', 'karthikavilpower@gmail.com');
        win.OneReport.switchTab('scorecard');

        const m = win.OneReport.getModel();
        expect(m.scorecard.periodStatus).toBe('Completed Period');
        expect(m.scorecard.rows).toHaveLength(1);
        const s = m.scorecard.summary;
        expect(s.totalAssigned).toBe(1);
        expect(s.jiraAssigned).toBe(1);
        expect(s.internalAssigned).toBe(0);
        expect(s.completed).toBe(1);
        expect(s.deliveryScore).toBeNull(); // No verifiable deadline and completion timestamp.
        expect(s.presentDays).toBe(1);
        expect(s.workingDays).toBe(23);
        expect(s.absentDays).toBe(20); // Remaining unverified days exclude approved leave.
        expect(s.breakSec).toBe(1800);
        expect(s.avgDailyBreakMins).toBe(30);
        expect(s.qcReviews).toBe(2);
        expect(s.qcScore).toBeNull(); // Outcome pass rate is not a recorded numeric QC score.
        expect(m.kpis.qcPassRate).toBe(0.5);
        expect(s.rework).toBe(1);
        expect(s.reworkLoops).toBe(1);

        const bodyText = win.document.getElementById('or-tab-body')!.textContent!;
        expect(bodyText).toContain('Karthika K');
        expect(bodyText).toContain('Completed Period');
        expect(bodyText).toContain('Show All Employees');
    });

    it('counts subtasks, Jira resolutiondate/Approved/Analytics statuses, logged tasks, and prevents cross-month leakage in Task Performance', async () => {
        const extraTasks = [
            // Subtask (has parentId) assigned to Karthika
            { id: 'NOV-104', parentId: 'NOV-102', desc: 'Thumbnail – Product Reel', client: 'SKM', assigneeEmail: 'karthikavilpower@gmail.com', status: 'Approved', resolutiondate: '2026-11-12T10:00:00.000Z', taskType: 'jira' },
            // Jira task with Analytics status & resolutiondate (no completedAt, no duedate)
            { id: 'NOV-105', desc: 'Campaign Analytics Review', client: 'SKM', assigneeEmail: 'barathvilpower@gmail.com', status: 'Analytics', resolutiondate: '2026-11-18T14:00:00.000Z', taskType: 'jira' },
            // Open DEC task created late Nov — must NOT leak into November 2026
            { id: 'DEC-201', desc: 'December Reel', client: 'SKM', assigneeEmail: 'barathvilpower@gmail.com', status: 'To Do', createdAt: new Date(2026, 10, 29, 10, 0).getTime(), taskType: 'jira' }
        ];
        win.tasks = [...win.tasks, ...extraTasks];
        win.jiraProjectMappings = [
            { projectKey: 'NOV', month: 11, year: 2026 },
            { projectKey: 'DEC', month: 12, year: 2026, isActive: true }
        ];

        await win.OneReport.reloadLeaves();
        win.OneReport.setPeriodMode('month');
        win.OneReport.setPeriodValue('month', '2026-11');

        const mNov = win.OneReport.getModel();
        const karthikaNov = mNov.performance.find((r: any) => r.email === 'karthikavilpower@gmail.com');
        expect(karthikaNov.assigned).toBe(2); // NOV-101 + subtask NOV-104
        expect(karthikaNov.completed).toBe(2);
        expect(karthikaNov.pending).toBe(0);

        const barathNov = mNov.performance.find((r: any) => r.email === 'barathvilpower@gmail.com');
        // M-SHOOT-1-1 (Shoot Completed) + NOV-105 (Analytics); DEC-201 excluded from Nov!
        expect(barathNov.assigned).toBe(2);
        expect(barathNov.completed).toBe(2);

        const alexNov = mNov.performance.find((r: any) => r.email === 'alexvilpower@gmail.com');
        // NOV-103 from timeLogs even though not in win.tasks
        expect(alexNov.assigned).toBe(1);
        expect(alexNov.completed).toBe(0); // Logging time doesn't establish completion.

        // Switching to December 2026: NOV-102 (open NOV task) must NOT leak into Dec; DEC-201 belongs to Dec!
        win.OneReport.setPeriodValue('month', '2026-12');
        const mDec = win.OneReport.getModel();
        const barathDec = mDec.performance.find((r: any) => r.email === 'barathvilpower@gmail.com');
        expect(barathDec.assigned).toBe(1); // DEC-201 only
        expect(barathDec.pending).toBe(1);
        const muthuDec = mDec.performance.find((r: any) => r.email === 'muthuvilpower@gmail.com');
        expect(muthuDec.assigned).toBe(0); // NOV-102 does NOT leak into Dec
    });

    it('maps half-day leaveDurationLabel ("1st Half" / "2nd Half") properly in openEditLeaveOrgModal', () => {
        const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
        const idx = html.indexOf('async function openEditLeaveOrgModal(');
        expect(idx).toBeGreaterThan(-1);
        const snippet = html.slice(idx, idx + 2800);
        expect(snippet).toContain("includes('first')");
        expect(snippet).toContain("includes('1st')");
        expect(snippet).toContain("includes('second')");
        expect(snippet).toContain("includes('2nd')");
    });

    it('computes Management Decision Support and Employee Development metrics and reconciles ECTT', async () => {
        await win.OneReport.reloadLeaves();
        win.OneReport.setPeriodMode('month');
        win.OneReport.setPeriodValue('month', '2026-11');

        const m = win.OneReport.getModel();
        expect(m.decisionSupport).toBeDefined();
        expect(m.decisionSupport.topQcMistakes[0]).toEqual(expect.objectContaining({ mistake: 'Design: Spacing', count: 1 }));
        expect(m.decisionSupport.alerts.length).toBeGreaterThan(0);

        expect(m.development).toBeDefined();
        const karthikaDev = m.development.rows.find((r: any) => r.email === 'karthikavilpower@gmail.com');
        expect(karthikaDev).toBeDefined();
        expect(karthikaDev.primarySkill).toBe('Design');
        expect(karthikaDev.topMistakes[0].mistake).toBe('Design: Spacing');
        expect(karthikaDev.coachingTips.some((t: string) => t.includes('Design: Spacing'))).toBe(true);

        // Verify employee-client-timing-report.js reconciles with OneReportEngine (excludes break log tl7)
        const ecttSrc = fs.readFileSync(path.join(ROOT, 'employee-client-timing-report.js'), 'utf8');
        win.eval(ecttSrc);
        win.reportDateFrom = '2026-11-01';
        win.reportDateTo = '2026-11-30';
        const reconciled = win.getEcttReconciledLogs({ employee: 'all', client: 'all', taskType: 'all', status: 'all' });
        const ecttTotalSec = reconciled.reduce((s: number, l: any) => s + (l.durationSeconds || 0), 0);
        expect(ecttTotalSec).toBe(m.kpis.totalSec);
    });
});
