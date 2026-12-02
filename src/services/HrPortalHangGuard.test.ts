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

describe('HR Portal Hang & Listener Leak Guards', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

    it('rejects malformed or extreme leave date ranges without hanging', () => {
        const buildLeaveFn = extractFunctionSource(html, 'function buildLeaveCalendarDateMap(');
        const buildOfficialFn = extractFunctionSource(html, 'function buildOfficialLeaveDateMap(');

        const ctx: any = { Date, String, Number, Object, Array, isNaN };
        vm.createContext(ctx);
        vm.runInContext(`${buildLeaveFn}\n${buildOfficialFn}`, ctx);

        const leaveMap = ctx.buildLeaveCalendarDateMap([
            { key: 'ok', type: 'leave', status: 'approved', userName: 'Ajith', userId: 'ajith@vilpower.com', fromDate: '2026-12-02', toDate: '2026-12-03' },
            { key: 'bad_dmy', type: 'leave', status: 'approved', userName: 'Bad1', userId: 'b1@vilpower.com', fromDate: '02-12-2026', toDate: '2026-12-03' },
            { key: 'bad_huge', type: 'leave', status: 'approved', userName: 'Bad2', userId: 'b2@vilpower.com', fromDate: '2026-01-01', toDate: '20260-12-02' },
            { key: 'bad_span', type: 'leave', status: 'approved', userName: 'Bad3', userId: 'b3@vilpower.com', fromDate: '2001-01-01', toDate: '2099-12-31' }
        ]);

        expect(leaveMap['2026-12-02']?.map((e: any) => e.key)).toEqual(['ok']);
        expect(leaveMap['2026-12-03']?.map((e: any) => e.key)).toEqual(['ok']);
        expect(Object.keys(leaveMap).length).toBeLessThanOrEqual(405);

        const officialMap = ctx.buildOfficialLeaveDateMap({
            good: { title: 'Pongal', date: '2026-01-14', endDate: '2026-01-15' },
            bad: { title: 'Broken', date: '2026-01-01', endDate: '9999-12-31' }
        });
        expect(officialMap['2026-01-14']?.[0]?.title).toBe('Pongal');
        expect(officialMap['2026-01-15']?.[0]?.title).toBe('Pongal');
        expect(Object.keys(officialMap).length).toBeLessThanOrEqual(405);
    });

    it('unsubscribes previous Firebase listeners when loadMyRequests, loadApprovals, and loadHrBadge are called repeatedly', () => {
        const myFn = extractFunctionSource(html, 'function loadMyRequests(');
        const appFn = extractFunctionSource(html, 'function loadApprovals(');
        const badgeFn = extractFunctionSource(html, 'function loadHrBadge(');

        const unsubs: Array<ReturnType<typeof vi.fn>> = [];
        const ctx: any = {
            Date, String, Object, Array,
            currentUser: { email: 'nanjil@vilpower.com' },
            db: {},
            ref: (_db: any, p: string) => p,
            query: (r: any) => r,
            orderByChild: () => null,
            equalTo: () => null,
            onValue: (_q: any, _cb: any) => {
                const unsub = vi.fn();
                unsubs.push(unsub);
                return unsub;
            },
            canApproveLeaves: () => true,
            document: {
                getElementById: () => ({
                    classList: { add: vi.fn(), toggle: vi.fn() },
                    innerHTML: '',
                    textContent: ''
                })
            }
        };

        vm.createContext(ctx);
        vm.runInContext(
            `let myRequestsUnsub = null;\n${myFn}\nlet approvalsUnsub = null;\n${appFn}\nlet hrBadgeUnsub = null;\n${badgeFn}`,
            ctx
        );

        ctx.loadMyRequests();
        ctx.loadMyRequests();
        ctx.loadMyRequests();

        ctx.loadApprovals();
        ctx.loadApprovals();

        ctx.loadHrBadge();
        ctx.loadHrBadge();

        // 7 subscriptions total; first two myRequests, first approvals, and first hrBadge unsubscribed = 4 unsubscribes
        expect(unsubs).toHaveLength(7);
        expect(unsubs[0]).toHaveBeenCalledTimes(1);
        expect(unsubs[1]).toHaveBeenCalledTimes(1);
        expect(unsubs[2]).not.toHaveBeenCalled();
        expect(unsubs[3]).toHaveBeenCalledTimes(1);
        expect(unsubs[4]).not.toHaveBeenCalled();
        expect(unsubs[5]).toHaveBeenCalledTimes(1);
        expect(unsubs[6]).not.toHaveBeenCalled();
    });
});
