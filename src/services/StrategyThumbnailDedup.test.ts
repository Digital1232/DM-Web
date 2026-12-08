import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function extractFunctionSource(html: string, fnSignature: string): string {
    const startIdx = html.indexOf(fnSignature);
    if (startIdx === -1) throw new Error(`Could not find ${fnSignature}`);
    const parenStart = html.indexOf('(', startIdx);
    let parenDepth = 0;
    let paramEnd = parenStart;
    for (let i = parenStart; i < html.length; i++) {
        if (html[i] === '(') parenDepth++;
        else if (html[i] === ')') {
            parenDepth--;
            if (parenDepth === 0) {
                paramEnd = i;
                break;
            }
        }
    }
    const braceStart = html.indexOf('{', paramEnd);
    let depth = 0;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    let inLineComment = false;
    let inBlockComment = false;
    let escaped = false;

    for (let i = braceStart; i < html.length; i++) {
        const ch = html[i];
        const next = html[i + 1];

        if (inLineComment) {
            if (ch === '\n') inLineComment = false;
            continue;
        }
        if (inBlockComment) {
            if (ch === '*' && next === '/') {
                inBlockComment = false;
                i++;
            }
            continue;
        }
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\' && (inSingle || inDouble || inTemplate)) {
            escaped = true;
            continue;
        }
        if (!inSingle && !inDouble && !inTemplate) {
            if (ch === '/' && next === '/') {
                inLineComment = true;
                i++;
                continue;
            }
            if (ch === '/' && next === '*') {
                inBlockComment = true;
                i++;
                continue;
            }
        }
        if (ch === "'" && !inDouble && !inTemplate) {
            inSingle = !inSingle;
            continue;
        }
        if (ch === '"' && !inSingle && !inTemplate) {
            inDouble = !inDouble;
            continue;
        }
        if (ch === '`' && !inSingle && !inDouble) {
            inTemplate = !inTemplate;
            continue;
        }
        if (inSingle || inDouble || inTemplate) continue;
        if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return html.slice(startIdx, i + 1);
        }
    }
    throw new Error(`Unclosed function body for ${fnSignature}`);
}

function buildStrategyThumbnailHarness(options: {
    fieldValues?: Record<string, string>;
    initialTasks?: any[];
    onCreateIssue?: (payload: any, seq: number) => any;
    onGetIssue?: (url: string) => any;
    fetchIssuesPages?: (onPage: (pageIssues: any[], allSoFar: any[]) => void) => any[];
} = {}) {
    const html = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');

    const sources = [
        'const _thumbnailSubtaskCreationLocks = new Map();',
        extractFunctionSource(html, 'function findExistingThumbnailSubtask('),
        extractFunctionSource(html, 'async function withThumbnailSubtaskLock('),
        extractFunctionSource(html, 'async function findRemoteJiraThumbnailSubtask('),
        extractFunctionSource(html, 'async function createJiraThumbnailSubtaskForParent('),
        extractFunctionSource(html, 'async function saveStrategyEvent('),
        extractFunctionSource(html, 'async function syncTasks('),
        extractFunctionSource(html, 'async function checkAndCreateThumbnailSubTask('),
    ].join('\n\n');

    const createdIssues: any[] = [];
    const dailyPlanSets: Array<{ path: string; data: any }> = [];
    const strategyUpdates: Array<{ path: string; data: any }> = [];
    const fieldValues: Record<string, string> = {
        'strategy-event-id': '',
        'strategy-title': 'Launch Promo Reel',
        'strategy-date': '2026-12-15',
        'strategy-owner': 'barathvilpower@gmail.com',
        'strategy-client': 'Einstein',
        'strategy-status': 'To Do',
        'strategy-desc': 'Product launch video',
        'strategy-format': 'Video',
        'strategy-jira-id': '',
        'strategy-folder-path': '',
        'strategy-videos-count': '1',
        'strategy-posters-count': '0',
        ...(options.fieldValues || {})
    };

    let issueCounter = 100;
    const jiraRequest = vi.fn(async (url: string, method = 'get', payload: any = null) => {
        const m = String(method).toLowerCase();
        if (m === 'post' && url.endsWith('/rest/api/3/issue')) {
            issueCounter += 1;
            const seq = createdIssues.length + 1;
            const custom = options.onCreateIssue ? options.onCreateIssue(payload, seq) : null;
            const key = custom?.key || `DEC-${issueCounter}`;
            createdIssues.push({ key, payload });
            return custom?.response || { success: true, data: { key } };
        }
        if (m === 'get' && url.includes('?fields=subtasks')) {
            if (options.onGetIssue) return options.onGetIssue(url);
            const parentKeyMatch = url.match(/\/issue\/([^?]+)/);
            const parentKey = parentKeyMatch ? decodeURIComponent(parentKeyMatch[1]) : '';
            const matchingSubs = createdIssues
                .filter(ci => ci.payload?.fields?.parent?.key === parentKey)
                .map(ci => ({
                    key: ci.key,
                    fields: {
                        summary: ci.payload.fields.summary,
                        status: { name: 'To Do' },
                        issuetype: { name: 'Sub-task' }
                    }
                }));
            return { success: true, data: { key: parentKey, fields: { subtasks: matchingSubs } } };
        }
        return { success: true, data: {} };
    });

    const ctx: any = {
        Date,
        String,
        Number,
        Set,
        Map,
        Array,
        Object,
        Promise,
        Boolean,
        Math,
        JSON,
        encodeURIComponent,
        setTimeout,
        clearTimeout,
        console,
        JIRA: { domain: 'example.atlassian.net', projectKey: 'DEC', projectKeys: ['DEC'] },
        currentUser: { email: 'lead@vilpower.com', name: 'Lead' },
        activeView: 'strategy',
        tasks: options.initialTasks ? [...options.initialTasks] : [],
        strategyEvents: {},
        allUsersMap: new Map([
            ['barathvilpower@gmail.com', { email: 'barathvilpower@gmail.com', name: 'Barath' }],
            ['karthikavilpower@gmail.com', { email: 'karthikavilpower@gmail.com', name: 'Karthika K' }]
        ]),
        knownUserByEmail: (e: string) => ({ email: e, name: e }),
        document: {
            getElementById: (id: string) => {
                if (id === 'strategy-save-btn') return { disabled: false, style: {}, innerHTML: 'Save Event' };
                return id in fieldValues ? { value: fieldValues[id] } : null;
            }
        },
        db: {},
        ref: (_db: any, p: string) => p,
        push: (_r: string, payload: any) => {
            const p: any = Promise.resolve({ key: 'ev-1' });
            p.key = 'ev-1';
            ctx.strategyEvents['ev-1'] = { ...payload };
            return p;
        },
        update: async (p: string, data: any) => {
            strategyUpdates.push({ path: p, data });
        },
        set: async (p: string, data: any) => {
            dailyPlanSets.push({ path: p, data });
        },
        eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
        todayIso: () => '2026-12-03',
        canViewStrategyCalendar: () => true,
        closeStrategyEventModal: vi.fn(),
        calculateDueDate4DaysBefore: () => '2026-12-11',
        getJiraProjectKeyForDate: () => 'DEC',
        getRegisteredProjectKeys: () => ['DEC'],
        findJiraAccountId: vi.fn(async (u: any) => `acc-${u?.email || 'unknown'}`),
        findMatchedStrategyTask: () => null,
        isInternalTask: (t: any) => !!(t?.manual || t?.taskType === 'internal'),
        isJiraCloudTask: (t: any) => !t?.manual && t?.taskType !== 'internal',
        isDone: () => false,
        isInternalDone: () => false,
        isDailyPlanTabActive: () => false,
        isInternalTabActive: () => false,
        renderTasks: vi.fn(),
        renderDailyPlan: vi.fn(),
        renderInternalTasks: vi.fn(),
        renderStrategyClientTabs: vi.fn(),
        populateAssigneeFilter: vi.fn(),
        refreshAllClientDropdowns: vi.fn(),
        updateStats: vi.fn(),
        updateSystemStatus: vi.fn(),
        safeGetLocalStorage: () => null,
        safeSetLocalStorage: vi.fn(),
        PerfOptimizer: { debounce: vi.fn(), queueRender: vi.fn() },
        toast: vi.fn(),
        jiraErrorMessage: (r: any) => r?.error || 'err',
        jiraRequest,
        fetchAllJiraIssues: vi.fn(async (_jql: string, _fields: string, onPage: any) => {
            if (options.fetchIssuesPages) {
                return options.fetchIssuesPages(onPage);
            }
            const rawIssues = createdIssues.map(ci => ({
                key: ci.key,
                fields: {
                    summary: ci.payload.fields.summary,
                    status: { name: 'To Do' },
                    priority: { name: 'Medium' },
                    labels: ci.payload.fields.labels || [],
                    components: [],
                    assignee: ci.payload.fields.issuetype?.name === 'Sub-task'
                        ? { displayName: 'Karthika K', emailAddress: 'karthikavilpower@gmail.com', accountId: 'acc-karthikavilpower@gmail.com' }
                        : { displayName: 'Barath', emailAddress: 'barathvilpower@gmail.com', accountId: 'acc-barathvilpower@gmail.com' },
                    duedate: ci.payload.fields.duedate || null,
                    issuetype: ci.payload.fields.issuetype,
                    parent: ci.payload.fields.parent ? { key: ci.payload.fields.parent.key } : undefined,
                    resolutiondate: null
                }
            }));
            if (onPage) onPage(rawIssues, rawIssues);
            return rawIssues;
        }),
        mapJiraIssues: (issues: any[]) => (issues || []).map(i => ({
            id: i.key,
            desc: i.fields.summary,
            status: i.fields.status.name,
            priority: i.fields.priority?.name || 'Medium',
            clientLabels: i.fields.labels || [],
            clientComponents: [],
            client: 'Einstein',
            assignee: i.fields.assignee?.displayName || '',
            assigneeEmail: i.fields.assignee?.emailAddress || '',
            assigneeAccountId: i.fields.assignee?.accountId || '',
            duedate: i.fields.duedate,
            issueType: i.fields.issuetype?.name || '',
            parentId: i.fields.parent?.key || '',
            manual: false,
            taskType: 'jira',
            resolutiondate: i.fields.resolutiondate || null
        })),
        mergeTasksById: (list: any[]) => {
            const m = new Map<string, any>();
            for (const item of list) {
                if (item?.id) m.set(item.id, item);
            }
            return Array.from(m.values());
        },
        getTaskDeliverableType: (t: any) => {
            const txt = `${t?.desc || ''} ${t?.summary || ''}`.toLowerCase();
            if (txt.includes('thumbnail')) return 'thumbnail';
            return 'video';
        },
        isActualThumbnailTask: (t: any) => {
            const txt = `${t?.desc || ''} ${t?.summary || ''}`.toLowerCase();
            return txt.includes('thumbnail') || txt.includes('thumb');
        }
    };

    vm.createContext(ctx);
    vm.runInContext(sources, ctx);

    return { ctx, createdIssues, dailyPlanSets, strategyUpdates, jiraRequest };
}

describe('Strategy Calendar Video Event - Single Thumbnail Creation', () => {
    it('creates exactly ONE thumbnail subtask when adding a new Video strategy event (single-page and multi-page sync)', async () => {
        const { ctx, createdIssues, dailyPlanSets } = buildStrategyThumbnailHarness({
            fetchIssuesPages: (onPage) => {
                // Simulate page 1 having ONLY the parent task, and page 2 having the thumbnail subtask!
                const parentIssue = createdIssues.find(ci => ci.payload.fields.issuetype.name === 'Task')!;
                const subIssue = createdIssues.find(ci => ci.payload.fields.issuetype.name === 'Sub-task')!;
                const toRaw = (ci: any) => ({
                    key: ci.key,
                    fields: {
                        summary: ci.payload.fields.summary,
                        status: { name: 'To Do' },
                        priority: { name: 'Medium' },
                        labels: ci.payload.fields.labels || [],
                        components: [],
                        assignee: ci.payload.fields.issuetype.name === 'Sub-task'
                            ? { displayName: 'Karthika K', emailAddress: 'karthikavilpower@gmail.com' }
                            : { displayName: 'Barath', emailAddress: 'barathvilpower@gmail.com' },
                        duedate: ci.payload.fields.duedate || null,
                        issuetype: ci.payload.fields.issuetype,
                        parent: ci.payload.fields.parent ? { key: ci.payload.fields.parent.key } : undefined
                    }
                });
                const p1 = [toRaw(parentIssue)];
                const all = [toRaw(parentIssue), toRaw(subIssue)];
                onPage(p1, p1);
                onPage([toRaw(subIssue)], all);
                return all;
            }
        });

        await ctx.saveStrategyEvent();
        // Wait for the background Jira creation + syncTasks IIFE inside saveStrategyEvent to settle
        await new Promise(resolve => setTimeout(resolve, 60));

        const parentCreations = createdIssues.filter(i => i.payload.fields.issuetype.name === 'Task');
        const thumbnailCreations = createdIssues.filter(i => i.payload.fields.issuetype.name === 'Sub-task');

        expect(parentCreations).toHaveLength(1);
        expect(thumbnailCreations).toHaveLength(1);
        expect(thumbnailCreations[0].payload.fields.parent.key).toBe(parentCreations[0].key);
        expect(thumbnailCreations[0].payload.fields.summary).toBe('Thumbnail – Launch Promo Reel');
        expect(dailyPlanSets.some(d => d.path.includes(thumbnailCreations[0].key))).toBe(false);
    });

    it('deduplicates concurrent checkAndCreateThumbnailSubTask calls for the same parent video task', async () => {
        const parentTask = {
            id: 'DEC-300',
            desc: 'Client Testimonial Video',
            summary: 'Client Testimonial Video',
            status: 'Thumbnail Waiting',
            assigneeEmail: 'barathvilpower@gmail.com',
            format: 'Video',
            duedate: '2026-12-11',
            clientLabels: ['Einstein'],
            manual: false,
            taskType: 'jira'
        };

        const { ctx, createdIssues } = buildStrategyThumbnailHarness({
            initialTasks: [parentTask]
        });

        await Promise.all([
            ctx.checkAndCreateThumbnailSubTask(parentTask, 'barathvilpower@gmail.com', true),
            ctx.checkAndCreateThumbnailSubTask(parentTask, 'barathvilpower@gmail.com', true),
            ctx.checkAndCreateThumbnailSubTask(parentTask, 'barathvilpower@gmail.com', true)
        ]);

        const thumbnailCreations = createdIssues.filter(i => i.payload.fields.issuetype.name === 'Sub-task');
        expect(thumbnailCreations).toHaveLength(1);
        expect(thumbnailCreations[0].payload.fields.parent.key).toBe('DEC-300');
    });

    it('does not create a duplicate thumbnail when Jira already has one remotely even if local tasks missed it', async () => {
        const parentTask = {
            id: 'DEC-400',
            desc: 'Brand Story Video',
            summary: 'Brand Story Video',
            status: 'To Do',
            assigneeEmail: 'barathvilpower@gmail.com',
            format: 'Video',
            duedate: '2026-12-11',
            manual: false,
            taskType: 'jira'
        };

        const { ctx, createdIssues, dailyPlanSets } = buildStrategyThumbnailHarness({
            initialTasks: [parentTask],
            onGetIssue: () => ({
                success: true,
                data: {
                    key: 'DEC-400',
                    fields: {
                        subtasks: [
                            {
                                key: 'DEC-401',
                                fields: {
                                    summary: 'Thumbnail – Brand Story Video',
                                    status: { name: 'To Do' },
                                    issuetype: { name: 'Sub-task' }
                                }
                            }
                        ]
                    }
                }
            })
        });

        await ctx.checkAndCreateThumbnailSubTask(parentTask, 'barathvilpower@gmail.com', true, {
            assignToDailyPlan: true,
            planDate: '2026-12-08',
            requireVideoEditor: true
        });

        expect(createdIssues).toHaveLength(0);
        expect(dailyPlanSets.some(d => d.path.includes('DEC-401') && d.data?.date === '2026-12-08')).toBe(true);
    });

    it('creates at most ONE thumbnail subtask when linking an existing Jira task with Video format and Thumbnail Waiting status', async () => {
        const existingParent = {
            id: 'DEC-600',
            desc: 'Existing Video Task',
            summary: 'Existing Video Task',
            status: 'To Do',
            assigneeEmail: 'barathvilpower@gmail.com',
            duedate: '2026-12-11',
            manual: false,
            taskType: 'jira'
        };

        const { ctx, createdIssues } = buildStrategyThumbnailHarness({
            initialTasks: [existingParent],
            fieldValues: {
                'strategy-jira-id': 'DEC-600',
                'strategy-title': 'Existing Video Task',
                'strategy-status': 'Thumbnail Waiting',
                'strategy-format': 'Video'
            }
        });

        ctx.findMatchedStrategyTask = () => existingParent;
        // Simulate updateTaskStatus firing checkAndCreateThumbnailSubTask without await (just like real index.html)
        ctx.updateTaskStatus = async (_id: string, newStatus: string) => {
            existingParent.status = newStatus;
            ctx.checkAndCreateThumbnailSubTask(existingParent, existingParent.assigneeEmail);
            return true;
        };

        await ctx.saveStrategyEvent();
        await new Promise(resolve => setTimeout(resolve, 60));

        const thumbnailCreations = createdIssues.filter(i => i.payload.fields.issuetype.name === 'Sub-task');
        expect(thumbnailCreations).toHaveLength(1);
        expect(thumbnailCreations[0].payload.fields.parent.key).toBe('DEC-600');
    });

    it('never creates a thumbnail subtask under another subtask', async () => {
        const childSubtask = {
            id: 'DEC-501',
            parentId: 'DEC-500',
            desc: 'Video Edit Cutdown',
            summary: 'Video Edit Cutdown',
            status: 'To Do',
            assigneeEmail: 'barathvilpower@gmail.com',
            issueType: 'Sub-task',
            manual: false,
            taskType: 'jira'
        };

        const { ctx, createdIssues } = buildStrategyThumbnailHarness({
            initialTasks: [childSubtask]
        });

        await ctx.checkAndCreateThumbnailSubTask(childSubtask, 'barathvilpower@gmail.com', true);

        expect(createdIssues).toHaveLength(0);
    });

    it('assigns thumbnail to Karthika Daily Plan for the selected plan date when assigning a video to a video editor, and skips non-video editors', async () => {
        const parentTask = {
            id: 'DEC-700',
            desc: 'Product Demo Video',
            summary: 'Product Demo Video',
            status: 'To Do',
            assigneeEmail: 'barathvilpower@gmail.com',
            format: 'Video',
            duedate: '2026-12-12',
            manual: false,
            taskType: 'jira'
        };
        const thumbSubtask = {
            id: 'DEC-701',
            parentId: 'DEC-700',
            desc: 'Thumbnail – Product Demo Video',
            summary: 'Thumbnail – Product Demo Video',
            status: 'To Do',
            assigneeEmail: 'karthikavilpower@gmail.com',
            issueType: 'Sub-task',
            manual: false,
            taskType: 'jira'
        };

        const { ctx, createdIssues, dailyPlanSets } = buildStrategyThumbnailHarness({
            initialTasks: [parentTask, thumbSubtask]
        });

        // Assigning to a non-video editor in Daily Plan should NOT assign thumbnail to Karthika
        await ctx.checkAndCreateThumbnailSubTask(parentTask, 'snehavilpower@gmail.com', true, {
            assignToDailyPlan: true,
            planDate: '2026-12-09',
            requireVideoEditor: true
        });
        expect(dailyPlanSets).toHaveLength(0);

        // Assigning to a video editor in Daily Plan SHOULD assign thumbnail to Karthika for that plan date
        await ctx.checkAndCreateThumbnailSubTask(parentTask, 'barathvilpower@gmail.com', true, {
            assignToDailyPlan: true,
            planDate: '2026-12-09',
            requireVideoEditor: true
        });
        expect(createdIssues).toHaveLength(0);
        expect(dailyPlanSets).toHaveLength(1);
        expect(dailyPlanSets[0].path).toBe('worksync/daily_plans/karthikavilpower_gmail_com/DEC-701');
        expect(dailyPlanSets[0].data.date).toBe('2026-12-09');
    });
});
