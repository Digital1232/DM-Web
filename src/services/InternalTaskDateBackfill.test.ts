import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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

describe('Internal Task Creation Date & Missing Dates Backfill', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-02T13:23:00+05:30'));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('renders Creation Date and Due Date in Add Manual Task modal outside mt-internal-fields', () => {
        expect(html).toContain('id="mt-created-date"');
        expect(html).toContain('id="mt-internal-duedate"');
        expect(html).toContain('id="et-created-date"');
        const modalStart = html.indexOf('id="addTaskModal"');
        const internalStart = html.indexOf('id="mt-internal-fields"', modalStart);
        const createdDateIdx = html.indexOf('id="mt-created-date"', modalStart);
        const dueDateIdx = html.indexOf('id="mt-internal-duedate"', modalStart);
        expect(createdDateIdx).toBeGreaterThan(modalStart);
        expect(createdDateIdx).toBeLessThan(internalStart);
        expect(dueDateIdx).toBeGreaterThan(modalStart);
        expect(dueDateIdx).toBeLessThan(internalStart);
    });

    it('derives creation dates from createdAt, timelogs, or ID prefix and backfills missing task dates once', () => {
        const toLocalFn = extractFunctionSource(html, 'function toLocalDateFromVal(');
        const deriveFn = extractFunctionSource(html, 'function deriveTaskCreationYmd(');
        const backfillFn = extractFunctionSource(html, 'function backfillMissingManualTaskDates(');
        const taskDueFn = extractFunctionSource(html, 'function taskDueYmd(');
        const localYmdFn = extractFunctionSource(html, 'function localYmd(');
        const localTodayFn = extractFunctionSource(html, 'function localTodayYmd(');

        const updates: Array<{ path: string; patch: any }> = [];
        const ctx: any = {
            Date,
            String,
            Number,
            Set,
            Array,
            Infinity,
            isNaN,
            db: {},
            currentUser: { email: 'palani@vilpower.com' },
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            ref: (_db: any, p: string) => p,
            update: (p: string, patch: any) => {
                updates.push({ path: p, patch });
                return Promise.resolve();
            },
            allTimeLogs: [
                { taskId: 'NOV-26-005', startTime: new Date('2026-11-24T11:00:00+05:30').getTime() }
            ]
        };

        vm.createContext(ctx);
        vm.runInContext(
            `${localYmdFn}\n${localTodayFn}\n${taskDueFn}\n${toLocalFn}\n${deriveFn}\nconst _backfilledTaskDateKeys = new Set();\n${backfillFn}`,
            ctx
        );

        const list = [
            {
                id: 'DEC-26-015',
                desc: 'VilPower Website - Hero Section UI Design',
                manual: true,
                userId: 'digitalmarketing@vilpower.com',
                createdAt: new Date('2026-12-01T10:30:00+05:30').getTime(),
                duedate: null
            },
            {
                id: 'NOV-26-005',
                desc: 'Brochure Design',
                manual: true,
                userId: 'digitalmarketing@vilpower.com'
            },
            {
                id: 'DEC-26-020',
                desc: 'Already dated task',
                manual: true,
                userId: 'digitalmarketing@vilpower.com',
                createdDate: '2026-12-02',
                duedate: '2026-12-05'
            }
        ];

        ctx.backfillMissingManualTaskDates(list);
        expect(list[0].duedate).toBe('2026-12-01');
        expect(list[0].createdDate).toBe('2026-12-01');
        expect(list[1].duedate).toBe('2026-11-24');
        expect(list[1].createdDate).toBe('2026-11-24');
        expect(list[2].duedate).toBe('2026-12-05');

        expect(updates).toHaveLength(2);
        expect(updates[0]).toEqual({
            path: 'worksync/manual_tasks/digitalmarketing_vilpower_com/DEC-26-015',
            patch: { duedate: '2026-12-01', createdDate: '2026-12-01' }
        });
        expect(updates[1]).toEqual({
            path: 'worksync/manual_tasks/digitalmarketing_vilpower_com/NOV-26-005',
            patch: { duedate: '2026-11-24', createdDate: '2026-11-24' }
        });

        // Second pass must not duplicate writes
        ctx.backfillMissingManualTaskDates(list);
        expect(updates).toHaveLength(2);
    });

    it('batches deferred backfill writes per owner and uses _firebaseKey when deferWrites is true', async () => {
        const toLocalFn = extractFunctionSource(html, 'function toLocalDateFromVal(');
        const deriveFn = extractFunctionSource(html, 'function deriveTaskCreationYmd(');
        const backfillFn = extractFunctionSource(html, 'function backfillMissingManualTaskDates(');
        const taskDueFn = extractFunctionSource(html, 'function taskDueYmd(');
        const localYmdFn = extractFunctionSource(html, 'function localYmd(');
        const localTodayFn = extractFunctionSource(html, 'function localTodayYmd(');

        const updates: Array<{ path: string; patch: any }> = [];
        const ctx: any = {
            Date,
            String,
            Number,
            Object,
            Set,
            Map,
            Array,
            Infinity,
            isNaN,
            setTimeout,
            db: {},
            currentUser: { email: 'palani@vilpower.com' },
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            ref: (_db: any, p: string) => p,
            update: (p: string, patch: any) => {
                updates.push({ path: p, patch });
                return Promise.resolve();
            },
            allTimeLogs: [
                { taskId: 'DEC-26-101', startTime: new Date('2026-12-01T10:00:00+05:30').getTime() }
            ]
        };

        vm.createContext(ctx);
        vm.runInContext(
            `${localYmdFn}\n${localTodayFn}\n${taskDueFn}\n${toLocalFn}\n${deriveFn}\nconst _backfilledTaskDateKeys = new Set();\n${backfillFn}`,
            ctx
        );

        const list = [
            {
                id: 'DEC-26-101',
                _firebaseOwnerKey: 'ajith_vilpower_com',
                _firebaseKey: '-Key101',
                desc: 'Task 1',
                manual: true
            },
            {
                id: 'DEC-26-102',
                _firebaseOwnerKey: 'ajith_vilpower_com',
                _firebaseKey: 'DEC-26-102',
                desc: 'Task 2',
                manual: true,
                createdAt: new Date('2026-12-02T09:00:00+05:30').getTime()
            }
        ];

        ctx.backfillMissingManualTaskDates(list, { deferWrites: true });
        // Deferred: no synchronous Firebase writes inside onValue
        expect(updates).toHaveLength(0);
        expect(list[0].createdDate).toBe('2026-12-01');
        expect(list[1].createdDate).toBe('2026-12-02');

        vi.advanceTimersByTime(60);
        // Batched into a single multi-path update for the owner
        expect(updates).toHaveLength(1);
        expect(updates[0]).toEqual({
            path: 'worksync/manual_tasks/ajith_vilpower_com',
            patch: {
                '-Key101/duedate': '2026-12-01',
                '-Key101/createdDate': '2026-12-01',
                'DEC-26-102/duedate': '2026-12-02',
                'DEC-26-102/createdDate': '2026-12-02'
            }
        });
    });
});
