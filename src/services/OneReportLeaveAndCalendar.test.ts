import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const ROOT = path.resolve(__dirname, '../..');

function loadEngines() {
    const win: any = {};
    new Function('window', fs.readFileSync(path.join(ROOT, 'js/reportingEngine.js'), 'utf8'))(win);
    new Function('window', fs.readFileSync(path.join(ROOT, 'js/oneReportEngine.js'), 'utf8'))(win);
    return win.OneReportEngine;
}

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

describe('One Report Leave Summary, Sundays & Official Leaves', () => {
    const E = loadEngines();
    const NOW_DEC = new Date(2026, 11, 2, 12, 0).getTime();

    const baseCtx = (extra: any = {}) => ({
        staff: [
            { email: 'ajithvilpower@gmail.com', name: 'Ajith', role: 'Social Media Executive' },
            { email: 'digitalmarketing@vilpower.com', name: 'Palanirajan R', role: 'Senior Manager' },
            { email: 'nanjil@vilpower.com', name: 'Nanjil Manohar S', role: 'Head of Operations' }
        ],
        users: [],
        adminEmails: ['nanjil@vilpower.com'],
        managerEmails: ['digitalmarketing@vilpower.com'],
        approvalChains: {},
        tasks: [],
        timeLogs: [
            { taskId: 'J-1', taskDesc: 'Poster', client: 'Acme', userId: 'ajithvilpower@gmail.com', startTime: new Date(2026, 10, 2, 10, 0).getTime(), endTime: new Date(2026, 10, 2, 18, 0).getTime(), durationSeconds: 28800 },
            { taskId: 'J-2', taskDesc: 'Plan', client: 'Acme', userId: 'digitalmarketing@vilpower.com', startTime: new Date(2026, 10, 3, 10, 0).getTime(), endTime: new Date(2026, 10, 3, 18, 0).getTime(), durationSeconds: 28800 }
        ],
        attendanceEvents: [],
        qcReports: [],
        requests: [],
        officialLeaves: [],
        ...extra
    });

    it('marks all 5 Sundays in November 2026 as complete office leave (25 working days = 200h)', () => {
        const m = E.build(baseCtx(), {
            viewer: { email: 'nanjil@vilpower.com', role: 'Administrator' },
            period: { mode: 'month', month: '2026-11' },
            now: NOW_DEC
        });

        expect(m.leavesSummary.sundays).toEqual([
            '2026-11-01',
            '2026-11-08',
            '2026-11-15',
            '2026-11-22',
            '2026-11-29'
        ]);
        const ajith = m.team.find((r: any) => r.email === 'ajithvilpower@gmail.com');
        expect(ajith.workingDays).toBe(25);
        expect(ajith.availableSec).toBe(200 * 3600);
    });

    it('deducts Official Leaves from working days and avoids double-counting personal leaves on Sundays or Official Leaves', () => {
        const m = E.build(baseCtx({
            officialLeaves: [
                { key: 'h1', title: 'Diwali', date: '2026-11-09', endDate: '2026-11-09' }, // Monday
                { key: 'h2', title: 'Sunday Festival', date: '2026-11-15', endDate: '2026-11-15' } // Sunday (already off)
            ],
            requests: [
                // Spans Sat Nov 7, Sun Nov 8 (office off), Mon Nov 9 (official holiday), Tue Nov 10 => only 2 personal leave days!
                { key: 'r1', type: 'leave', userId: 'ajith@vilpower.com', status: 'approved', fromDate: '2026-11-07', toDate: '2026-11-10', leaveType: 'Casual Leave', leaveDuration: 'full' },
                // Half day saved via leaveDurationLabel (as in editLeaveOrgModal)
                { key: 'r2', type: 'leave', userId: 'palani@vilpower.com', status: 'approved', fromDate: '2026-11-12', toDate: '2026-11-12', leaveType: 'Sick Leave', leaveDurationLabel: 'First Half' }
            ]
        }), {
            viewer: { email: 'nanjil@vilpower.com', role: 'Administrator' },
            period: { mode: 'month', month: '2026-11' },
            now: NOW_DEC
        });

        expect(m.leavesSummary.capOfficialHolidayDays).toBe(1);
        expect(m.leavesSummary.officialLeaves).toHaveLength(2);

        const ajith = m.team.find((r: any) => r.email === 'ajithvilpower@gmail.com');
        expect(ajith.workingDays).toBe(24);
        expect(ajith.leaveDays).toBe(2);
        expect(ajith.availableSec).toBe((24 - 2) * 8 * 3600);

        const palani = m.team.find((r: any) => r.email === 'digitalmarketing@vilpower.com');
        expect(palani.workingDays).toBe(24);
        expect(palani.leaveDays).toBe(0.5);
        expect(palani.availableSec).toBe((24 - 0.5) * 8 * 3600);
    });

    it('expands official leaves and team leaves in calendar date map helpers', () => {
        const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
        const leaveMapFn = extractFunctionSource(html, 'function buildLeaveCalendarDateMap(');
        const officialMapFn = extractFunctionSource(html, 'function buildOfficialLeaveDateMap(');

        const ctx: any = { Date, String, Number, Object, Array };
        vm.createContext(ctx);
        vm.runInContext(`${leaveMapFn}\n${officialMapFn}`, ctx);

        const officialMap = ctx.buildOfficialLeaveDateMap({
            ol1: { title: 'Pongal Break', date: '2026-01-14', endDate: '2026-01-15', notes: 'Office holiday' }
        });
        expect(officialMap['2026-01-14'][0].title).toBe('Pongal Break');
        expect(officialMap['2026-01-15'][0].title).toBe('Pongal Break');

        const leaveMap = ctx.buildLeaveCalendarDateMap([
            { key: 'k1', type: 'leave', userId: 'ajithvilpower@gmail.com', userName: 'Ajith', fromDate: '2026-11-10', toDate: '2026-11-11', leaveType: 'Casual Leave', status: 'approved' }
        ]);
        expect(leaveMap['2026-11-10']).toHaveLength(1);
        expect(leaveMap['2026-11-11']).toHaveLength(1);
    });

    it('wires Leave Summary tab and modals across OneReport and Leave Calendars', () => {
        const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
        const oneReportJs = fs.readFileSync(path.join(ROOT, 'js/oneReport.js'), 'utf8');

        expect(oneReportJs).toContain("['leaves', 'Leave Summary']");
        expect(oneReportJs).toContain('renderLeaveSummary');
        expect(oneReportJs).toContain("wb.addWorksheet('Leave Summary')");
        expect(oneReportJs).toContain('worksync/official_leaves');

        expect(html).toContain('id="teamLeaveModal"');
        expect(html).toContain('id="officialLeaveModal"');
        expect(html).toContain('Sunday · Office Off');
        expect(html).toContain('Official Leave');
    });

    it('normalizes QC mistakeItems (array/object/pipe-format), reads fallback notes, and resolves task client case-insensitively', () => {
        const m = E.build(baseCtx({
            tasks: [
                { id: 'NOV-1509', desc: 'Diwali Rice Poster 1', client: 'Sri Lakshmi', assigneeEmail: 'ajithvilpower@gmail.com', status: 'Rework', taskType: 'jira' }
            ],
            qcReports: [
                { id: 'q1', taskId: 'NOV-1509', assigneeEmail: 'ajithvilpower@gmail.com', qcEmail: 'digitalmarketing@vilpower.com', status: 'Rework', mistakeItems: { 0: 'Design|Alignment Issue' }, timestamp: new Date(2026, 10, 3, 12, 0).getTime() },
                { id: 'q2', taskId: 'NOV-1509', assigneeEmail: 'ajithvilpower@gmail.com', qcEmail: 'digitalmarketing@vilpower.com', status: 'Rework', mistakeItems: [], notes: '', reworkReason: 'Font mismatch on title', timestamp: new Date(2026, 10, 4, 12, 0).getTime() },
                { id: 'q3', taskId: 'NOV-1509', assigneeEmail: 'ajithvilpower@gmail.com', qcEmail: 'digitalmarketing@vilpower.com', status: 'Rework', mistakeItems: [], notes: '', timestamp: new Date(2026, 10, 5, 12, 0).getTime() }
            ]
        }), {
            viewer: { email: 'nanjil@vilpower.com', role: 'Administrator' },
            period: { mode: 'month', month: '2026-11' },
            now: NOW_DEC
        });

        expect(m.qc.rows[0].id).toBe('q1');
        expect(m.qc.rows[0].client).toBe('Sri Lakshmi');
        expect(m.qc.rows[0].failureReason).toBe('Design: Alignment Issue');
        expect(m.qc.rows[1].failureReason).toBe('Font mismatch on title');
        expect(m.qc.rows[2].failureReason).toBe('Not recorded');
    });
});
