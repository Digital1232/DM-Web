import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function extractFunctionSource(html: string, fnSignature: string): string {
    const startIdx = html.indexOf(fnSignature);
    if (startIdx === -1) throw new Error(`Could not find ${fnSignature}`);
    const braceStart = html.indexOf('{', startIdx + fnSignature.length);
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

describe('Daily Plan Video Task Thumbnail Auto-Assign for Karthika', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    const fnSrc = extractFunctionSource(
        html,
        'async function checkAndCreateThumbnailSubTask(task, newAssigneeEmail, skipRender = false, options = {})'
    );

    function createHarness(thumbStatus: string) {
        const fbWrites: Array<{ path: string; val: any }> = [];
        const videoTask = {
            id: 'DM-101',
            desc: 'Product Launch Reel',
            format: 'Video',
            status: 'In Progress',
            assigneeEmail: 'barathvilpower@gmail.com',
            client: 'ClientA',
        };
        const thumbTask = {
            id: 'DM-102',
            parentId: 'DM-101',
            desc: 'Thumbnail – Product Launch Reel',
            status: thumbStatus,
            assigneeEmail: '',
            assignee: '',
            manual: false,
            taskType: 'jira',
        };
        const ctx: any = {
            Date,
            String,
            Array,
            Object,
            console,
            Promise,
            tasks: [videoTask, thumbTask],
            dailyPlans: {},
            currentUser: { email: 'lead@vilpower.com' },
            activeView: 'tasks',
            db: {},
            allUsersMap: new Map([['karthikavilpower@gmail.com', { email: 'karthikavilpower@gmail.com', name: 'Karthika K' }]]),
            eKey: (e: string) => String(e).replace(/[.@]/g, '_'),
            ref: (_db: any, p: string) => p,
            set: vi.fn(async (p: string, val: any) => {
                fbWrites.push({ path: p, val });
            }),
            toast: vi.fn(),
            isInternalTask: (t: any) => !!t?.manual,
            isJiraCloudTask: (t: any) => !t?.manual,
            assignJiraIssueToUser: vi.fn(async () => {}),
            getTaskDeliverableType: (t: any) => (String(t?.format || '').toLowerCase().includes('video') ? 'video' : ''),
            isCompletedTask: (s: string) => ['done', 'completed', 'design completed', 'client approved', 'posted', 'analytics'].includes(String(s || '').toLowerCase().trim()),
            isDone: (s: string) => ['done', 'completed', 'design completed', 'client approved', 'posted', 'analytics'].includes(String(s || '').toLowerCase().trim()),
            findExistingThumbnailSubtask: (parentKey: string) =>
                ctx.tasks.find((t: any) => String(t.parentId || '').toLowerCase() === String(parentKey).toLowerCase() && t.desc.toLowerCase().includes('thumbnail')),
        };
        vm.createContext(ctx);
        vm.runInContext(fnSrc, ctx);
        return { ctx, fbWrites, videoTask, thumbTask };
    }

    it('assigns thumbnail task to Karthika Daily Plan when thumbnail is not done', async () => {
        const { ctx, fbWrites, videoTask, thumbTask } = createHarness('To Do');
        await ctx.checkAndCreateThumbnailSubTask(videoTask, 'barathvilpower@gmail.com', true, {
            assignToDailyPlan: true,
            planDate: '2026-12-09',
            requireVideoEditor: true,
        });

        expect(fbWrites).toHaveLength(1);
        expect(fbWrites[0].path).toBe('worksync/daily_plans/karthikavilpower_gmail_com/DM-102');
        expect(fbWrites[0].val.date).toBe('2026-12-09');
        expect(thumbTask.assigneeEmail).toBe('karthikavilpower@gmail.com');
        expect(ctx.assignJiraIssueToUser).toHaveBeenCalledWith('DM-102', 'karthikavilpower@gmail.com');
    });

    it('leaves thumbnail task alone when thumbnail is already done', async () => {
        for (const doneStatus of ['Done', 'Design Completed', 'Posted', 'Completed']) {
            const { ctx, fbWrites, videoTask } = createHarness(doneStatus);
            await ctx.checkAndCreateThumbnailSubTask(videoTask, 'barathvilpower@gmail.com', true, {
                assignToDailyPlan: true,
                planDate: '2026-12-09',
                requireVideoEditor: true,
            });

            expect(fbWrites).toHaveLength(0);
            expect(ctx.assignJiraIssueToUser).not.toHaveBeenCalled();
        }
    });
});
