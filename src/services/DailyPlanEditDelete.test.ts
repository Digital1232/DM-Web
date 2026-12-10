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

describe('Daily Plan Edit & Delete for All Users', () => {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

    function createDailyPlanHarness(opts: { isAdmin?: boolean; userEmail?: string; activeTaskId?: string | null } = {}) {
        const isAdminFlag = opts.isAdmin ?? false;
        const userEmail = opts.userEmail ?? 'karthikavilpower@gmail.com';
        const storage: Record<string, string> = {};
        const dbStore: Record<string, any> = {};
        const toast = vi.fn();
        const modalClose = vi.fn();
        const modalShow = vi.fn();
        const batchModalClose = vi.fn();
        const batchModalShow = vi.fn();

        const domInputs: Record<string, any> = {
            'dp-edit-task-id': { textContent: '' },
            'dp-edit-task-desc': { textContent: '' },
            'dp-edit-assignee': { innerHTML: '', value: userEmail },
            'dp-edit-jira-picker': { hidden: true },
            'dp-edit-jira-query': { value: '', focus: vi.fn() },
            'dp-edit-jira-account': { value: '', disabled: true, replaceChildren: vi.fn(), append: vi.fn() },
            'dp-edit-jira-status': { textContent: '' },
            'dp-edit-date': { value: '2026-12-02' },
            'dp-batch-edit-summary': { textContent: '' },
            'dp-batch-assignee': { innerHTML: '', value: '' },
            'dp-batch-status': { innerHTML: '', value: '' },
            'dp-batch-date': { value: '' },
            'dpEditModal': { showModal: modalShow, close: modalClose },
            'dpBatchEditModal': { showModal: batchModalShow, close: batchModalClose }
        };

        const collectTodaySrc = extractFunctionSource(html, 'function collectAllTodayTasksForUser(');
        const collectDpSrc = extractFunctionSource(html, 'function collectDailyPlanTasksForUser(');
        const taskMapSrc = extractFunctionSource(html, 'function dailyPlanTaskMap(');
        const removeDpSrc = extractFunctionSource(html, 'async function removeFromDailyPlan(');
        const openDpEditSrc = extractFunctionSource(html, 'function openDpEditModal(');
        const saveDpEditSrc = extractFunctionSource(html, 'async function saveDpEdit(');
        const searchDpJiraSrc = extractFunctionSource(html, 'async function searchDpJiraAssignee(');
        const openBatchSrc = extractFunctionSource(html, 'function openDpBatchEditModal(');
        const saveBatchSrc = extractFunctionSource(html, 'async function saveDpBatchEdit(');
        const batchDelSrc = extractFunctionSource(html, 'async function batchDeleteFromDailyPlan(');
        const transfersSrc = extractFunctionSource(html, 'async function saveDailyPlanTransfers(');
        const calendarMoveSrc = extractFunctionSource(html, 'async function dpCalMoveTask(');
        const calendarUndoSrc = extractFunctionSource(html, 'async function undoDpCalMove(');
        const jiraAssignees = new Map<string, string | null>([['DEC-101', 'old-jira-account']]);

        const ctx: any = {
            window: {} as any,
            document: {
                getElementById: (id: string) => domInputs[id] || null,
                querySelector: () => null
            },
            localStorage: {
                setItem: (k: string, v: string) => { storage[k] = v; },
                getItem: (k: string) => storage[k] ?? null
            },
            USERS: [
                { email: 'karthikavilpower@gmail.com', name: 'Karthika K', role: 'Graphic Designer Associate' },
                { email: 'barathvilpower@gmail.com', name: 'Barath Magesh M', role: 'Manager' }
            ],
            allUsersMap: new Map([
                ['karthikavilpower@gmail.com', { email: 'karthikavilpower@gmail.com', name: 'Karthika K', role: 'Graphic Designer Associate' }],
                ['barathvilpower@gmail.com', { email: 'barathvilpower@gmail.com', name: 'Barath Magesh M', role: 'Manager' }]
            ]),
            MANUAL_TASK_STATUSES: ['To Do', 'In Progress', 'Done'],
            INTERNAL_TASK_STATUSES: ['To do', 'In Progress', 'Completed'],
            DAILY_PLAN_AUTO_INCLUDE_STATUSES: ['In Progress', 'Rework', 'Thumbnail Waiting'],
            INTERNAL_DAILY_PLAN_AUTO_INCLUDE_STATUSES: ['To do', 'In Progress', 'Rework'],
            currentUser: { email: userEmail, name: 'Karthika K', role: isAdminFlag ? 'Administrator' : 'Graphic Designer Associate' },
            isAdmin: () => isAdminFlag,
            tasks: [
                {
                    id: 'DEC-101',
                    desc: 'Auto-included Jira Task',
                    client: 'SKM',
                    status: 'In Progress',
                    assigneeEmail: userEmail,
                    duedate: '2026-12-02',
                    taskType: 'jira',
                    manual: false
                },
                {
                    id: 'M-200',
                    desc: 'Explicitly Planned Internal Task',
                    client: 'Internal',
                    status: 'To do',
                    assigneeEmail: userEmail,
                    userId: userEmail,
                    duedate: '2026-12-02',
                    taskType: 'internal',
                    manual: true,
                    _firebaseOwnerKey: 'karthikavilpower_gmail_com'
                }
            ],
            dailyPlans: {
                karthikavilpower_gmail_com: {
                    'M-200': { date: '2026-12-02', assignedBy: userEmail, assignedAt: 1000 }
                }
            },
            activeTaskId: opts.activeTaskId ?? null,
            selectedDpTasks: new Map(),
            _dpEditCtx: {},
            todayIso: () => '2026-12-02',
            eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
            escapeHtml: (s: string) => String(s || ''),
            knownUserByEmail: (em: string) => ({ email: em, name: em.split('@')[0] }),
            isSameTaskId: (a: any, b: any) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(),
            isInternalTask: (t: any) => !!(t?.manual || t?.taskType === 'internal'),
            isJiraCloudTask: (t: any) => /^DEC-\d+$/.test(t.id),
            JIRA: { domain: 'example.atlassian.net' },
            URLSearchParams,
            Option: function (this: any, label: string, value: string) { this.label = label; this.value = value; },
            jiraRequest: vi.fn(async () => ({ success: true, data: [{ accountId: 'selected-jira-account', displayName: 'Jira name' }] })),
            findJiraAccountId: vi.fn(async (user: any) => user.email.startsWith('barath') ? 'new-jira-account' : 'old-jira-account'),
            getJiraIssueAssignee: vi.fn(async (id: string) => jiraAssignees.get(id) ?? null),
            setJiraIssueAssignee: vi.fn(async (id: string, accountId: string | null) => { jiraAssignees.set(id, accountId); }),
            assignJiraIssueToUser: vi.fn(async (id: string, _email: string, accountId: string) => { jiraAssignees.set(id, accountId); }),
            applyLocalTaskAssignee: (id: string, email: string, accountId: string) => {
                Object.assign(ctx.tasks.find((task: any) => task.id === id), { assigneeEmail: email, assigneeAccountId: accountId });
            },
            dailyPlanJiraMovesInProgress: new Set(),
            dpCalLastMove: null,
            showDpCalUndoToast: vi.fn(),
            isMorningLearningTask: () => false,
            isLearningTask: () => false,
            isActualThumbnailTask: () => false,
            isCurrentMonthTask: () => true,
            isDailyPlanCompletedTask: (s: string) => ['done', 'completed'].includes(String(s || '').toLowerCase()),
            isDailyPlanBeforeQcStatus: (s: string) => !['done', 'completed'].includes(String(s || '').toLowerCase()),
            assigneeMatches: (t: any, em: string) => String(t?.assigneeEmail || '').toLowerCase() === String(em || '').toLowerCase(),
            isInternalTabActive: () => false,
            updateDpSelectionState: vi.fn(),
            clearDpSelection: () => { ctx.selectedDpTasks.clear(); },
            renderTasks: vi.fn(),
            renderDailyPlan: vi.fn(),
            renderInternalTasks: vi.fn(),
            updateStats: vi.fn(),
            updateTaskStatus: vi.fn(async () => {}),
            confirm: () => true,
            toast,
            db: {},
            ref: (_db: any, p: string) => p,
            set: async (p: string, val: any) => { dbStore[p] = val; },
            update: async (_r: any, updates: Record<string, any>) => {
                Object.entries(updates).forEach(([k, v]) => { dbStore[k] = v; });
            },
            remove: async (p: string) => { delete dbStore[p]; },
            Date,
            Set,
            Map,
            Object,
            Array,
            String,
            JSON,
            Promise,
            console
        };
        ctx.window = ctx;
        ctx.allTasks = ctx.tasks;

        vm.createContext(ctx);
        vm.runInContext(
            `${collectTodaySrc}\n${collectDpSrc}\n${taskMapSrc}\n${removeDpSrc}\n${openDpEditSrc}\n${saveDpEditSrc}\n${openBatchSrc}\n${saveBatchSrc}\n${batchDelSrc}\n` +
            `${transfersSrc}\n${searchDpJiraSrc}\n${calendarMoveSrc}\n${calendarUndoSrc}\n` +
            `this.collectAllTodayTasksForUser = collectAllTodayTasksForUser;` +
            `this.collectDailyPlanTasksForUser = collectDailyPlanTasksForUser;` +
            `this.removeFromDailyPlan = removeFromDailyPlan;` +
            `this.openDpEditModal = openDpEditModal;` +
            `this.saveDpEdit = saveDpEdit;` +
            `this.openDpBatchEditModal = openDpBatchEditModal;` +
            `this.saveDpBatchEdit = saveDpBatchEdit;` +
            `this.batchDeleteFromDailyPlan = batchDeleteFromDailyPlan;`,
            ctx
        );

        return { ctx, dbStore, storage, domInputs, toast, modalShow, modalClose, jiraAssignees };
    }

    it('removes both explicit and auto-included tasks from Daily Plan for non-admin users and prevents resurrection', async () => {
        const { ctx, dbStore, storage, toast } = createDailyPlanHarness({ isAdmin: false });

        // Before deletion, both DEC-101 (auto-included) and M-200 (explicit) appear
        const before = ctx.collectDailyPlanTasksForUser('karthikavilpower@gmail.com', '2026-12-02');
        expect(before.map((t: any) => t.id).sort()).toEqual(['DEC-101', 'M-200']);

        // Non-admin deletes auto-included Jira task DEC-101
        await ctx.removeFromDailyPlan('DEC-101', 'karthikavilpower@gmail.com');
        expect(toast).toHaveBeenCalledWith('Task removed from plan', 'success');
        expect(dbStore['worksync/daily_plans/karthikavilpower_gmail_com/DEC-101']).toMatchObject({
            removed: true,
            removedBy: 'karthikavilpower@gmail.com'
        });

        // Verify DEC-101 does NOT come back via auto-include in Daily Plan or Today collector
        const afterFirstDelete = ctx.collectDailyPlanTasksForUser('karthikavilpower@gmail.com', '2026-12-02');
        expect(afterFirstDelete.map((t: any) => t.id)).toEqual(['M-200']);
        const afterToday = ctx.collectAllTodayTasksForUser('karthikavilpower@gmail.com', '2026-12-02');
        expect(afterToday.map((t: any) => t.id)).toEqual(['M-200']);

        // Non-admin deletes explicit internal task M-200
        await ctx.removeFromDailyPlan('M-200', 'karthikavilpower@gmail.com');
        const afterSecondDelete = ctx.collectDailyPlanTasksForUser('karthikavilpower@gmail.com', '2026-12-02');
        expect(afterSecondDelete).toEqual([]);
        expect(JSON.parse(storage['worksync_daily_plans']).karthikavilpower_gmail_com['M-200'].removed).toBe(true);
    });

    it('blocks deleting a task while its active timer is running for that user', async () => {
        const { ctx, toast } = createDailyPlanHarness({ isAdmin: false, activeTaskId: 'DEC-101' });

        await ctx.removeFromDailyPlan('DEC-101', 'karthikavilpower@gmail.com');
        expect(toast).toHaveBeenCalledWith(
            'Please stop or hold the active timer before removing this task from your plan.',
            'warning'
        );
        const stillThere = ctx.collectDailyPlanTasksForUser('karthikavilpower@gmail.com', '2026-12-02');
        expect(stillThere.some((t: any) => t.id === 'DEC-101')).toBe(true);
    });

    it('allows non-admin users to open Edit modal and reschedule/reassign a task in Daily Plan', async () => {
        const { ctx, dbStore, domInputs, modalShow, modalClose, toast } = createDailyPlanHarness({ isAdmin: false });

        // Reschedule auto-included task DEC-101 to 2026-12-05
        ctx.openDpEditModal('DEC-101', 'karthikavilpower@gmail.com', '2026-12-02');
        expect(modalShow).toHaveBeenCalledTimes(1);
        domInputs['dp-edit-date'].value = '2026-12-05';
        domInputs['dp-edit-assignee'].value = 'karthikavilpower@gmail.com';

        await ctx.saveDpEdit();
        expect(modalClose).toHaveBeenCalledTimes(1);
        expect(ctx.assignJiraIssueToUser).not.toHaveBeenCalled();
        expect(dbStore['worksync/daily_plans/karthikavilpower_gmail_com/DEC-101'].date).toBe('2026-12-05');

        // Should no longer appear on 2026-12-02 (even via auto-include), and SHOULD appear on 2026-12-05
        const dec2 = ctx.collectDailyPlanTasksForUser('karthikavilpower@gmail.com', '2026-12-02');
        expect(dec2.map((t: any) => t.id)).toEqual(['M-200']);
        const dec5 = ctx.collectDailyPlanTasksForUser('karthikavilpower@gmail.com', '2026-12-05');
        expect(dec5.some((t: any) => t.id === 'DEC-101')).toBe(true);

        // Reassign M-200 from Karthika to Barath
        ctx.openDpEditModal('M-200', 'karthikavilpower@gmail.com', '2026-12-02');
        domInputs['dp-edit-assignee'].value = 'barathvilpower@gmail.com';
        domInputs['dp-edit-date'].value = '2026-12-02';
        await ctx.saveDpEdit();

        expect(dbStore['worksync/daily_plans/barathvilpower_gmail_com/M-200'].date).toBe('2026-12-02');
        expect(dbStore['worksync/manual_tasks/barathvilpower_gmail_com/M-200'].assigneeEmail).toBe('barathvilpower@gmail.com');
        expect(dbStore['worksync/manual_tasks/karthikavilpower_gmail_com/M-200']).toBeNull();
        expect(ctx.assignJiraIssueToUser).not.toHaveBeenCalled();
        expect(toast).toHaveBeenCalledWith(expect.stringContaining('Plan updated'), 'success');
    });

    it('allows non-admin users to batch edit and batch delete in Daily Plan', async () => {
        const { ctx, dbStore, domInputs, toast } = createDailyPlanHarness({ isAdmin: false });
        ctx.selectedDpTasks.set('DEC-101', { taskId: 'DEC-101', userEmail: 'karthikavilpower@gmail.com', date: '2026-12-02', status: 'In Progress' });
        ctx.selectedDpTasks.set('M-200', { taskId: 'M-200', userEmail: 'karthikavilpower@gmail.com', date: '2026-12-02', status: 'To do' });

        ctx.openDpBatchEditModal();
        domInputs['dp-batch-date'].value = '2026-12-04';
        await ctx.saveDpBatchEdit();
        expect(dbStore['worksync/daily_plans/karthikavilpower_gmail_com/DEC-101'].date).toBe('2026-12-04');
        expect(toast).toHaveBeenCalledWith('✓ Successfully updated 2 tasks', 'success');

        ctx.selectedDpTasks.set('DEC-101', { taskId: 'DEC-101', userEmail: 'karthikavilpower@gmail.com', date: '2026-12-04', status: 'In Progress' });
        await ctx.batchDeleteFromDailyPlan();
        expect(dbStore['worksync/daily_plans/karthikavilpower_gmail_com/DEC-101'].removed).toBe(true);
        const remaining = ctx.collectDailyPlanTasksForUser('karthikavilpower@gmail.com', '2026-12-04');
        expect(remaining.some((t: any) => t.id === 'DEC-101')).toBe(false);
    });

    it('syncs a Jira issue when its Daily Plan owner changes', async () => {
        const { ctx, dbStore, domInputs, jiraAssignees } = createDailyPlanHarness();
        ctx.openDpEditModal('DEC-101', 'karthikavilpower@gmail.com', '2026-12-02');
        domInputs['dp-edit-assignee'].value = 'barathvilpower@gmail.com';

        await ctx.saveDpEdit();

        expect(ctx.findJiraAccountId).toHaveBeenCalledWith(expect.objectContaining({ email: 'barathvilpower@gmail.com' }), true, 'DEC-101');
        expect(jiraAssignees.get('DEC-101')).toBe('new-jira-account');
        expect(dbStore['worksync/daily_plans/barathvilpower_gmail_com/DEC-101'].date).toBe('2026-12-02');
        expect(dbStore['worksync/daily_plans/karthikavilpower_gmail_com/DEC-101'].removed).toBe(true);
        expect(ctx.tasks[0].assigneeEmail).toBe('barathvilpower@gmail.com');
    });

    it('lets the editor choose the Jira account when automatic matching fails', async () => {
        const { ctx, dbStore, domInputs, jiraAssignees } = createDailyPlanHarness();
        ctx.openDpEditModal('DEC-101', 'karthikavilpower@gmail.com', '2026-12-02');
        domInputs['dp-edit-assignee'].value = 'barathvilpower@gmail.com';
        ctx.findJiraAccountId.mockResolvedValue('');

        await ctx.saveDpEdit();
        await ctx.searchDpJiraAssignee();
        expect(domInputs['dp-edit-jira-picker'].hidden).toBe(false);
        expect(dbStore).toEqual({});
        expect(ctx.jiraRequest).toHaveBeenCalledWith(expect.stringContaining('issueKey=DEC-101'));

        domInputs['dp-edit-jira-account'].value = 'unlisted-account';
        await ctx.saveDpEdit();
        expect(jiraAssignees.get('DEC-101')).toBe('old-jira-account');

        domInputs['dp-edit-jira-account'].value = 'selected-jira-account';
        await ctx.saveDpEdit();
        expect(jiraAssignees.get('DEC-101')).toBe('selected-jira-account');
        expect(dbStore['worksync/daily_plans/barathvilpower_gmail_com/DEC-101'].date).toBe('2026-12-02');
    });

    it('matches the configured Jira display name when the account email is hidden', async () => {
        const email = 'barathvilpower@gmail.com';
        expect(html).toContain("email: 'barathvilpower@gmail.com', name: 'Barath Magesh M', jiraDisplayName: 'Barath'");
        const jiraRequest = vi.fn(async () => ({
            success: true,
            data: [
                { accountId: 'other-account', displayName: 'Barath Other', active: true },
                { accountId: 'verified-account', displayName: 'Barath', active: true }
            ]
        }));
        const ctx = vm.createContext({
            JIRA: { domain: 'example.atlassian.net' },
            URLSearchParams,
            knownUserByEmail: (value: string) => value === email
                ? { email, name: 'Barath Magesh M', jiraDisplayName: 'Barath' }
                : null,
            jiraRequest
        });
        for (const signature of ['function jiraIdentityTerms(', 'function normalizeAssigneeValue(', 'async function findVerifiedJiraAccountId(']) {
            vm.runInContext(extractFunctionSource(html, signature), ctx);
        }

        await expect(ctx.findVerifiedJiraAccountId({ email, name: 'Barath Magesh' }, 'DEC-2004')).resolves.toBe('verified-account');
        expect(jiraRequest).toHaveBeenCalledWith(expect.stringContaining('query=Barath&maxResults=50&issueKey=DEC-2004'));
        jiraRequest.mockResolvedValueOnce({
            success: true,
            data: [{ accountId: 'duplicate-account', displayName: 'Barath', active: true }]
        });
        await expect(ctx.findVerifiedJiraAccountId({ email, name: 'Barath Magesh' }, 'DEC-2004')).resolves.toBe('');
    });

    it('restores previously reassigned Jira issues when a later batch transfer fails', async () => {
        const { ctx, dbStore, domInputs, jiraAssignees, toast } = createDailyPlanHarness();
        ctx.tasks.push({ ...ctx.tasks[0], id: 'DEC-102' });
        jiraAssignees.set('DEC-102', 'old-jira-account');
        ctx.selectedDpTasks.set('DEC-101', { taskId: 'DEC-101', userEmail: 'karthikavilpower@gmail.com', date: '2026-12-02' });
        ctx.selectedDpTasks.set('DEC-102', { taskId: 'DEC-102', userEmail: 'karthikavilpower@gmail.com', date: '2026-12-02' });
        domInputs['dp-batch-assignee'].value = 'barathvilpower@gmail.com';
        ctx.assignJiraIssueToUser
            .mockImplementationOnce(async () => { jiraAssignees.set('DEC-101', 'new-jira-account'); })
            .mockRejectedValueOnce(new Error('Assignee cannot be assigned'));

        await ctx.saveDpBatchEdit();

        expect(dbStore).toEqual({});
        expect(ctx.dailyPlans.barathvilpower_gmail_com).toBeUndefined();
        expect(ctx.tasks[0].assigneeEmail).toBe('karthikavilpower@gmail.com');
        expect(ctx.findJiraAccountId).toHaveBeenCalledTimes(1);
        expect(jiraAssignees.get('DEC-101')).toBe('old-jira-account');
        expect(jiraAssignees.get('DEC-102')).toBe('old-jira-account');
        expect(toast).toHaveBeenCalledWith(expect.stringContaining('Jira DEC-102: Assignee cannot be assigned'), 'error');
    });

    it('restores the previous Jira assignee if saving the plan fails', async () => {
        const { ctx, domInputs, jiraAssignees, toast } = createDailyPlanHarness();
        jiraAssignees.set('DEC-101', null);
        ctx.openDpEditModal('DEC-101', 'karthikavilpower@gmail.com', '2026-12-02');
        domInputs['dp-edit-assignee'].value = 'barathvilpower@gmail.com';
        ctx.update = vi.fn(async () => { throw new Error('Plan write denied'); });

        await ctx.saveDpEdit();

        expect(ctx.setJiraIssueAssignee).toHaveBeenCalledWith('DEC-101', null);
        expect(jiraAssignees.get('DEC-101')).toBeNull();
        expect(ctx.dailyPlans.barathvilpower_gmail_com).toBeUndefined();
        expect(toast).toHaveBeenCalledWith('Failed to save: Plan write denied', 'error');
    });

    it('syncs both a calendar transfer and its undo to Jira', async () => {
        const { ctx, dbStore, jiraAssignees } = createDailyPlanHarness();
        const oldOwner = 'karthikavilpower@gmail.com';
        const newOwner = 'barathvilpower@gmail.com';
        ctx.dailyPlans.karthikavilpower_gmail_com['DEC-101'] = { date: '2026-12-02' };

        await ctx.dpCalMoveTask('DEC-101', oldOwner, newOwner, '2026-12-04');
        expect(jiraAssignees.get('DEC-101')).toBe('new-jira-account');
        expect(dbStore['worksync/daily_plans/barathvilpower_gmail_com/DEC-101'].date).toBe('2026-12-04');

        await ctx.undoDpCalMove();
        expect(jiraAssignees.get('DEC-101')).toBe('old-jira-account');
        expect(dbStore['worksync/daily_plans/karthikavilpower_gmail_com/DEC-101'].date).toBe('2026-12-02');
    });
});
