/**
 * One Desk - AI Agent (Floating Button + Slide-Over Drawer)
 * Works immediately with the built-in Local Command & Action Engine,
 * and automatically upgrades to Gemini AI when GEMINI_API_KEY is set on /api/ai-agent.
 *
 * Shortcut: Ctrl+K / Cmd+K to toggle drawer, Esc to close.
 * Public API: window.OneDeskAgent.open() | close() | toggle() | ask(text)
 */
(function () {
    'use strict';

    const ROOT_ID = 'onedesk-ai-agent-root';
    const STYLE_ID = 'onedesk-ai-agent-styles';

    const VIEW_ALIASES = [
        { view: 'dailyplan', label: 'Daily Plan', keys: ['daily plan', 'dailyplan', 'today plan', 'todays plan'] },
        { view: 'tasks', label: 'Tasks Hub', keys: ['tasks hub', 'task hub', 'tasks', 'task board', 'kanban'] },
        { view: 'dashboard', label: 'Dashboard', keys: ['dashboard', 'home'] },
        { view: 'qc', label: 'QC Portal', keys: ['qc portal', 'quality check', 'qc'] },
        { view: 'strategy-calendar', label: 'Strategy Calendar', keys: ['strategy calendar', 'strategy', 'content calendar'] },
        { view: 'shoots', label: 'Shoot Calendar', keys: ['shoot calendar', 'shoots', 'shoot'] },
        { view: 'monthly-plan', label: 'Monthly Plan', keys: ['monthly plan'] },
        { view: 'my-monthly-report', label: 'My Monthly Report', keys: ['my monthly report', 'my report'] },
        { view: 'one-report', label: 'One Report', keys: ['one report', 'onereport'] },
        { view: 'reports', label: 'Reports', keys: ['reports', 'report'] },
        { view: 'social-analytics', label: 'Social Analytics', keys: ['social analytics', 'analytics'] },
        { view: 'marketing-hub', label: 'Marketing Hub', keys: ['marketing hub', 'marketing'] },
        { view: 'sales-hub', label: 'Sales Hub', keys: ['sales hub', 'sales'] },
        { view: 'meta-ads', label: 'Meta Ads', keys: ['meta ads', 'facebook ads', 'ads'] },
        { view: 'hr', label: 'HR Portal', keys: ['hr portal', 'hr', 'leave', 'attendance'] },
        { view: 'chat', label: 'Chat', keys: ['chat', 'messages'] },
        { view: 'discussions', label: 'Discussions', keys: ['discussions', 'discussion'] },
        { view: 'announcements', label: 'Announcements', keys: ['announcements', 'announcement'] },
        { view: 'files-manager', label: 'Files Manager', keys: ['files manager', 'file manager', 'files'] },
        { view: 'notes', label: 'My Notes', keys: ['my notes', 'notes'] },
        { view: 'dpr', label: 'DPR', keys: ['dpr'] },
        { view: 'daily-summary', label: 'Daily Summary', keys: ['daily summary'] },
        { view: 'settings', label: 'Configuration', keys: ['configuration', 'settings', 'config'] },
        { view: 'pet', label: 'Desk Pet Customizer', keys: ['desk pet', 'customize pet', 'pet settings', 'pet'] }
    ];

    const QUICK_CHIPS = [
        { label: "Today's Summary", prompt: "Today's summary" },
        { label: 'Overdue Tasks', prompt: 'Show overdue tasks' },
        { label: 'Team Workload', prompt: 'Show team workload' },
        { label: 'QC Queue', prompt: 'Show tasks in QC' },
        { label: 'Draft Report', prompt: 'Draft daily report' },
        { label: 'Daily Plan', prompt: 'Open daily plan' }
    ];

    const STATUS_PATTERNS = [
        { regex: /\b(quality check|under qc|in qc|qc review|to qc|\bqc\b)/i, value: 'Quality Check' },
        { regex: /\b(design completed|design done)\b/i, value: 'Design Completed' },
        { regex: /\b(design in progress)\b/i, value: 'Design In Progress' },
        { regex: /\b(design to do|design todo)\b/i, value: 'Design To Do' },
        { regex: /\b(content completed|content done)\b/i, value: 'Content Completed' },
        { regex: /\b(content in progress)\b/i, value: 'Content In Progress' },
        { regex: /\b(client approved|approved)\b/i, value: 'Client Approved' },
        { regex: /\b(client sent|sent to client)\b/i, value: 'Client Sent' },
        { regex: /\b(rework|corrections?)\b/i, value: 'Rework Designs' },
        { regex: /\b(thumbnail waiting|thumbnail)\b/i, value: 'Thumbnail Waiting' },
        { regex: /\b(on hold|hold)\b/i, value: 'Hold' },
        { regex: /\b(in progress|started)\b/i, value: 'In Progress' },
        { regex: /\b(posted|published)\b/i, value: 'Posted' },
        { regex: /\b(completed|complete|done|finished)\b/i, value: 'Done' },
        { regex: /\b(to do|todo|pending)\b/i, value: 'To Do' }
    ];

    const state = {
        open: false,
        busy: false,
        mode: 'local', // 'local' | 'gemini'
        messages: [],
        view: 'tasks',
        filter: 'open',
        query: '',
        review: null,
        nextMsgId: 1,
        initialized: false,
        userEmail: '',
        pending: null, // half-finished new task waiting for a title or client
        session: 0 // bumped on login/logout so late replies are dropped
    };

    /* ── Helpers ──────────────────────────────────────────────────────── */
    function escapeHtml(str) {
        return String(str || '').replace(/[&<>"']/g, function (c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
    }

    function todayIso() {
        const d = new Date();
        return d.getFullYear() + '-' +
            String(d.getMonth() + 1).padStart(2, '0') + '-' +
            String(d.getDate()).padStart(2, '0');
    }

    function getBridge() {
        return window.__oneDeskAgentBridge || {};
    }

    function getTasks() {
        try {
            const b = getBridge();
            if (typeof b.getTasks === 'function') {
                const list = b.getTasks();
                if (Array.isArray(list)) return list;
            }
            if (Array.isArray(window.allTasks)) return window.allTasks;
        } catch (e) { /* ignore */ }
        return [];
    }

    function getWorkUsers() {
        try {
            const b = getBridge();
            if (typeof b.getWorkUsers === 'function') {
                const list = b.getWorkUsers();
                if (Array.isArray(list)) return list;
            }
        } catch (e) { /* ignore */ }
        return [];
    }

    function getCurrentUser() {
        try {
            const b = getBridge();
            if (typeof b.getCurrentUser === 'function') return b.getCurrentUser() || null;
            if (window.currentUser) return window.currentUser;
        } catch (e) { /* ignore */ }
        return null;
    }

    function getUsersList() {
        const map = new Map();
        const current = getCurrentUser();
        if (current?.email) map.set(current.email.toLowerCase(), current);
        try {
            if (Array.isArray(window.USERS)) {
                window.USERS.forEach(function (u) {
                    if (u && u.email) map.set(u.email.toLowerCase(), u);
                });
            }
            if (window.allUsersMap && typeof window.allUsersMap.values === 'function') {
                for (const u of window.allUsersMap.values()) {
                    if (u && u.email) map.set(u.email.toLowerCase(), { ...(map.get(u.email.toLowerCase()) || {}), ...u });
                }
            }
        } catch (e) { /* ignore */ }
        return Array.from(map.values());
    }

    function findUserByEmail(email) {
        const q = String(email || '').toLowerCase().trim();
        return q ? getUsersList().find(u => String(u.email).toLowerCase() === q) || null : null;
    }

    // Finds the person named in free text. Matches whole words only.
    // Returns { user } or { ambiguous: [...] } or {}.
    function findUserInText(text) {
        const low = String(text || '').toLowerCase();
        const users = getUsersList();
        const emails = low.match(/[a-z0-9._+-]+@[a-z0-9.-]+[a-z0-9]/g);
        if (emails) return { user: findUserByEmail(emails[0]) || undefined };

        const words = low.replace(/['’]s\b/g, '').split(/[^\p{L}\p{N}.]+/u).map(w => w.replace(/^\.+|\.+$/g, '')).filter(Boolean);
        let best = 0;
        let found = [];
        users.forEach(function (u) {
            const nameWords = String(u.name || '').toLowerCase().split(/\s+/).filter(w => w.length >= 3);
            const local = String(u.email).toLowerCase().split('@')[0];
            let score = nameWords.filter(w => words.includes(w)).length;
            if (local.length >= 4 && words.includes(local)) score += 1;
            if (!score) return;
            if (score > best) { best = score; found = [u]; }
            else if (score === best) found.push(u);
        });
        if (!found.length) {
            // Short forms: "palani" for Palanirajan
            found = users.filter(u => String(u.name || '').toLowerCase().split(/\s+/).some(n => words.some(w => w.length >= 4 && n.startsWith(w))));
        }
        // Some people also have old email accounts; use their main staff entry
        const staff = Array.isArray(window.USERS) ? window.USERS : [];
        found = Array.from(new Map(found.map(function (u) {
            const main = staff.find(m => String(m.email).toLowerCase() === String(u.email).toLowerCase()) ||
                staff.find(m => isTaskOf({ id: 'M-0', manual: true, assigneeEmail: String(u.email).toLowerCase() }, m)) || u;
            return [String(main.email).toLowerCase(), findUserByEmail(main.email) || main];
        })).values());
        if (found.length > 1) {
            const main = found.filter(u => staff.some(m => String(m.email).toLowerCase() === String(u.email).toLowerCase()));
            if (main.length) found = main;
        }
        if (found.length > 1) return { ambiguous: found };
        return found.length ? { user: found[0] } : {};
    }

    const SELF_WORDS = /\b(me|my|mine|myself|i|i'm)\b/i;

    // Who a question is about: a named person, the current user ("my ..."), or nobody.
    function findScope(raw) {
        const text = raw.replace(/^\s*(please\s+)?(show|give|tell|get|find|list|send)\s+me\b/i, '');
        const named = findUserInText(text);
        if (named.user || named.ambiguous) return named;
        return SELF_WORDS.test(text) ? { user: getCurrentUser() || undefined, self: true } : {};
    }

    function whichUser(list) {
        return { reply: 'More than one person matches. Please use the full name or email:\n' + list.map(u => `• ${u.name} (${u.email})`).join('\n') };
    }

    function isAdminUser() {
        const b = getBridge();
        return typeof b.isAdmin === 'function' && !!b.isAdmin();
    }

    function isTaskOf(task, user) {
        const b = getBridge();
        if (typeof b.isTaskOf === 'function') return !!b.isTaskOf(task, user.email);
        return String(task.assigneeEmail || '').toLowerCase() === String(user.email).toLowerCase();
    }

    // Same completed rule as the rest of the app (QC, Client Sent, Client Approved... count as done)
    function isDoneStatus(status) {
        const b = getBridge();
        if (typeof b.isDone === 'function') return !!b.isDone(status);
        return /^(done|completed|posted|closed|resolved)/i.test(String(status || '').trim());
    }

    function isOverdue(t) {
        return !isDoneStatus(t.status) && !!t.duedate && String(t.duedate).slice(0, 10) < todayIso();
    }

    function validStatuses(task) {
        const b = getBridge();
        return typeof b.getStatuses === 'function' ? b.getStatuses(task) : [];
    }

    // Turns a status name into one this task can really have, or null
    function matchStatus(task, name) {
        const allowed = validStatuses(task);
        const pick = n => allowed.find(s => s.toLowerCase() === String(n).toLowerCase());
        const same = { 'done': ['Completed', 'Posted'], 'hold': ['Design Hold'], 'rework designs': ['Rework'], 'completed': ['Done'] };
        const direct = pick(String(name || '').trim());
        if (direct) return direct;
        for (const alt of same[String(name || '').trim().toLowerCase()] || []) {
            if (pick(alt)) return pick(alt);
        }
        return null;
    }

    // The status asked for in "move X from A to B" is B
    function parseStatus(task, text) {
        let rest = String(text).replace(/\bnot\s+(yet\s+)?\w+/gi, ' ').replace(/\bfrom\b.*?\b(to|as|into)\b/i, ' $1 ');
        const tail = rest.match(/\b(?:to|as|into)\s+(.+)$/i);
        const tries = tail && !/^do\b/i.test(tail[1]) ? [tail[1], rest] : [rest];
        for (const part of tries) {
            const low = ' ' + part.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
            const exact = validStatuses(task)
                .filter(s => low.includes(' ' + s.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' '))
                .sort((a, b) => b.length - a.length)[0];
            if (exact) return { status: exact };
            const known = STATUS_PATTERNS.find(p => p.regex.test(part));
            if (known) return { status: matchStatus(task, known.value), asked: known.value };
        }
        return null;
    }

    function isoOf(d) {
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    // Returns { date, rest } where rest is the text without the date words; date is null if unclear
    function parseDate(text) {
        const now = new Date();
        const plus = n => isoOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
        const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
        const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
        const cut = m => text.replace(m[0], ' ');
        let m;
        if ((m = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/))) {
            const d = new Date(+m[1], +m[2] - 1, +m[3]);
            return { date: isoOf(d) === m[0] ? m[0] : null, rest: cut(m) };
        }
        if ((m = text.match(/\bday after tomorrow\b/i))) return { date: plus(2), rest: cut(m) };
        if ((m = text.match(/\b(tomorrow|tmrw|tmr)\b/i))) return { date: plus(1), rest: cut(m) };
        if ((m = text.match(/\b(today|tonight)\b/i))) return { date: plus(0), rest: cut(m) };
        const mon = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
        if ((m = text.match(new RegExp('\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+' + mon + '\\b', 'i'))) ||
            (m = text.match(new RegExp('\\b' + mon + '\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b', 'i')))) {
            const first = /^\d/.test(m[1]);
            const day = +(first ? m[1] : m[2]);
            const month = months.indexOf((first ? m[2] : m[1]).toLowerCase());
            let d = new Date(now.getFullYear(), month, day);
            if (isoOf(d) < plus(0)) d = new Date(now.getFullYear() + 1, month, day);
            return { date: d.getMonth() === month ? isoOf(d) : null, rest: cut(m) };
        }
        if ((m = text.match(/\b(next|last|this)\s+(week|month|\w+day)\b|\byesterday\b|\b\d{1,2}[\/.]\d{1,2}([\/.]\d{2,4})?\b/i))) {
            return { date: null, rest: cut(m) };
        }
        if ((m = text.match(new RegExp('\\b(' + days.join('|') + ')\\b', 'i')))) {
            return { date: plus((days.indexOf(m[1].toLowerCase()) - now.getDay() + 7) % 7), rest: cut(m) };
        }
        return { date: plus(0), rest: text };
    }

    // Tasks planned for a person on a date
    function getPlannedTasks(user, date) {
        const b = getBridge();
        const plan = typeof b.getUserPlan === 'function' ? b.getUserPlan(user.email) || {} : {};
        return Object.keys(plan)
            .filter(id => plan[id] && !plan[id].removed && String(plan[id].date || '').slice(0, 10) === date)
            .map(id => findTaskById(id) || { id: id, desc: 'Task details not loaded', status: '—' });
    }

    /* ── Proposed changes. Local commands and Gemini both build them here, so the
          card the user confirms always says exactly what will happen. ── */
    function proposeStatus(task, status) {
        return {
            type: 'update_status', needsConfirm: true, taskId: task.id, status: status,
            label: `Move ${task.id} → ${status}`,
            detail: `${taskTitle(task)} (${task.status || '—'} → ${status})`
        };
    }

    function assignBlocker(user) {
        const me = getCurrentUser();
        const self = me && String(me.email).toLowerCase() === String(user.email).toLowerCase();
        return self || isAdminUser() ? '' : 'Only admins can assign or plan tasks for other people.';
    }

    function proposeAssign(task, user) {
        return {
            type: 'assign_task', needsConfirm: true, taskId: task.id, assigneeEmail: user.email,
            label: `Assign ${task.id} → ${user.name || user.email}`,
            detail: `${taskTitle(task)} → ${user.email}`
        };
    }

    function proposePlan(task, user, date) {
        const who = user.name || user.email;
        const reassigns = !isTaskOf(task, user);
        return {
            type: 'add_to_daily_plan', needsConfirm: true, taskId: task.id, userEmail: user.email, date: date,
            label: `Add ${task.id} to ${who}'s Daily Plan`,
            detail: `${taskTitle(task)} • ${date}` + (reassigns ? ` • also reassigns it from ${task.assignee || task.assigneeEmail || 'Unassigned'} to ${who}` : '')
        };
    }

    function isQcLike(status) {
        const s = String(status || '').toLowerCase().trim();
        return s.includes('quality check') || s === 'qc' || s.startsWith('qc ') || s.includes('under qc') || s.includes('in qc');
    }

    function findTaskById(taskId) {
        const target = String(taskId || '').trim().toLowerCase();
        if (!target) return null;
        return getTasks().find(function (t) {
            return t && String(t.id || '').trim().toLowerCase() === target;
        }) || null;
    }

    function extractTaskId(text) {
        const m = String(text || '').match(/\b([A-Za-z]{1,8}(?:-[A-Za-z0-9_]+)+-\d+|[A-Za-z]{1,8}-\d{2,}|M-\d{10,})\b/);
        return m ? m[1] : null;
    }

    function taskTitle(t) {
        return String(t && (t.desc || t.summary || t.title || t.id) || 'Untitled');
    }

    function notify(msg, type) {
        if (typeof window.toast === 'function') window.toast(msg, type || 'info');
    }

    function navigateTo(view) {
        if (view === 'settings') {
            if (typeof window.openSettings === 'function') {
                window.openSettings();
                return true;
            }
            return false;
        }
        if (view === 'pet') {
            if (window.OneDeskPet && typeof window.OneDeskPet.openCustomizer === 'function') {
                window.OneDeskPet.openCustomizer();
                return true;
            }
            return false;
        }
        if (typeof window.switchView === 'function') {
            window.switchView(view);
            // The app sends people without access back to the dashboard
            const b = getBridge();
            return typeof b.getActiveView !== 'function' || b.getActiveView() === view;
        }
        return false;
    }

    /* ── New internal task ── */
    function findClient(text) {
        const norm = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
        const b = getBridge();
        const clients = typeof b.getClients === 'function' ? Array.from(b.getClients() || []) : [];
        const words = String(text || '').trim().split(/\s+/).filter(Boolean);
        // Longest run of leading words that names a client; what's left over is returned as rest
        for (let n = words.length; n > 0; n--) {
            const q = norm(words.slice(0, n).join(' '));
            if (q.length < 2) continue;
            const exact = clients.filter(c => norm(c) === q);
            const hits = exact.length ? exact : clients.filter(c => (norm(c) + ' ').startsWith(q + ' ') || (q.length >= 3 && norm(c).startsWith(q)));
            if (hits.length) return { client: hits.length === 1 ? hits[0] : '', options: hits, rest: words.slice(n).join(' ') };
        }
        return { client: '', options: [], rest: '' };
    }

    function inferStrategyFormat(text) {
        if (/\b(?:video|reel|reels|short|shorts)\b/i.test(text)) return 'Video';
        if (/\b(?:printing|print|flyer|brochure|banner|flex)\b/i.test(text)) return 'Printing Material';
        if (/\bposter\b/i.test(text)) return 'Poster';
        return '';
    }

    // Asks for whatever is missing, or returns the confirmation card
    function continueCreate(draft) {
        state.pending = null;
        const isStrategy = draft.kind === 'strategy';
        const who = draft.user.name || draft.user.email;
        if (!draft.title) {
            state.pending = { field: 'title', draft: draft };
            return { reply: `What is the title of the new ${isStrategy ? 'Strategy Calendar (Jira)' : 'internal'} task for ${who}${draft.client ? ' (' + draft.client + ')' : ''}? Type "cancel" to stop.` };
        }
        if (!draft.client) {
            state.pending = { field: 'client', draft: draft };
            const options = draft.clientOptions || [];
            return {
                reply: (draft.clientText && !options.length ? `I couldn't find a client called "${draft.clientText}". ` : '') +
                    (options.length > 1 ? `Which client do you mean: ${options.slice(0, 6).join(', ')}?` : `Which client is "${draft.title}" for?`) + ' Type "cancel" to stop.'
            };
        }
        if (isStrategy) {
            const format = draft.format || inferStrategyFormat(draft.title);
            const assignedNote = (format === 'Poster' || format === 'Printing Material') ? 'Karthika (auto)' : who;
            return {
                reply: 'Ready to create this Strategy Calendar (Jira) task. Confirm below:',
                actions: [{
                    type: 'create_strategy_task', needsConfirm: true,
                    title: draft.title, client: draft.client, assigneeEmail: draft.user.email,
                    date: draft.duedate, format: format,
                    label: `Create Strategy (Jira): ${draft.title}`,
                    detail: `${assignedNote} • ${draft.client} • Post ${draft.duedate}${format ? ' • ' + format : ''}`
                }]
            };
        }
        return {
            reply: 'Ready to create this internal task. Confirm below:',
            actions: [{
                type: 'create_task', needsConfirm: true,
                title: draft.title, client: draft.client, assigneeEmail: draft.user.email,
                duedate: draft.duedate, priority: draft.priority,
                label: `Create: ${draft.title}`,
                detail: `${who} • ${draft.client} • Due ${draft.duedate} • ${draft.priority} priority`
            }]
        };
    }

    function answerPending(raw) {
        const pending = state.pending;
        state.pending = null;
        if (/^(cancel|stop|never ?mind|no)[.!]?$/i.test(raw)) return { reply: 'Cancelled. No task was created.' };
        const draft = pending.draft;
        if (pending.field === 'title') {
            draft.title = raw.replace(/^(the\s+)?title(\s+is)?\s*[:=-]?\s*/i, '').replace(/^["“]|["”]$/g, '').trim().slice(0, 200);
        } else {
            const text = raw.replace(/^client(\s+name)?(\s+is)?\s*[:=-]?\s*/i, '');
            const found = findClient(text);
            draft.client = found.client;
            draft.clientOptions = found.options;
            draft.clientText = text;
        }
        return continueCreate(draft);
    }

    function startCreate(raw) {
        const m = raw.match(/^(?:please\s+|can you\s+|could you\s+|i want to\s+|i need to\s+)*(?:create|add|make|new)\b((?:\s+(?:a|an|the|new|one|me|internal|manual|jira|strategy|content|cal[ae]nd[ae]r))*)\s+task\b\s*(.*)$/i);
        if (!m) return null;
        let kind = /\b(?:jira|strategy|content\s+cal[ae]nd[ae]r)\b/i.test(m[1]) ? 'strategy' : 'internal';
        let rest = m[2].replace(/[?.!]+$/, '');
        const draft = { kind: kind, title: '', client: '', user: getCurrentUser(), duedate: todayIso(), priority: 'Medium', format: '' };
        const take = function (re) {
            const hit = rest.match(re);
            if (!hit) return '';
            rest = (rest.slice(0, hit.index) + ' ' + rest.slice(hit.index + hit[0].length)).trim();
            return (hit[1] || '').trim();
        };
        const stop = '(?=\\s*(?:[,;:]|\\b(?:client|title|titled|called|named|due|priority|for|assigned?|to|in|on|as)\\b|$))';

        // Detect destination hints anywhere in the sentence (e.g. "in strategy calendar", "for jira", "(internal)")
        const strategyHintRe = /\s*\(\s*(?:strategy\s+cal[ae]nd[ae]r(?:\s*\(\s*jira\s*\))?|content\s+cal[ae]nd[ae]r(?:\s*\(\s*jira\s*\))?|jira(?:\s+task)?|strategy)\s*\)|\s*(?:\b(?:in|on|for|under|into|to|as)\s+)?(?:the\s+)?\b(?:strategy\s+cal[ae]nd[ae]r|content\s+cal[ae]nd[ae]r|jira(?:\s+task)?|strategy)\b(?:\s*\(\s*jira\s*\))?/i;
        const internalHintRe = /\s*\(\s*internal(?:\s+tasks?)?\s*\)|\s*(?:\b(?:in|on|for|under|into|to|as)\s+)?(?:an?\s+|the\s+)?\binternal(?:\s+tasks?)?\b/i;
        if (strategyHintRe.test(rest)) {
            draft.kind = 'strategy';
            rest = rest.replace(strategyHintRe, ' ').replace(/\s*\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
        } else if (internalHintRe.test(rest)) {
            draft.kind = 'internal';
            rest = rest.replace(internalHintRe, ' ').replace(/\s*\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
        }

        // Take a clearly marked title out first, so its words are never read as names or dates
        draft.title = take(/(?:\b(?:title|titled|called|named)(?:\s+is)?\s*[:=-]?\s*)?["“]([^"”]+)["”]/i);
        const clientText = take(new RegExp('\\b(?:for\\s+)?client(?:\\s+name)?(?:\\s+is)?\\s*[:=-]?\\s*(.+?)' + stop, 'i'));
        if (!draft.title) draft.title = take(/\b(?:title|titled|called|named)(?:\s+is)?\s*[:=-]?\s*(.+?)(?=\s*(?:[,;]|\b(?:for|due|priority|assigned?)\b|$))/i);
        if (!draft.title) draft.title = take(/:\s*(.+)$/);

        const priority = take(/\b((?:high|medium|low)\s+priority|priority\s*[:=-]?\s*(?:high|medium|low))\b/i).match(/high|medium|low/i);
        if (priority) draft.priority = priority[0][0].toUpperCase() + priority[0].slice(1).toLowerCase();

        const when = parseDate(rest);
        if (when.rest !== rest) {
            if (!when.date || when.date < todayIso()) return { reply: `I couldn't read that due date. Use today, tomorrow, or a date like ${todayIso()}.` };
            draft.duedate = when.date;
            rest = when.rest.replace(/\b(?:due(?:\s+(?:date|on|by))?|by|on)\s*[:=-]?\s*(?=$|,|\bfor\b)/i, ' ').replace(/\s+/g, ' ').trim();
        }

        if (clientText) {
            const found = findClient(clientText);
            draft.client = found.client;
            draft.clientOptions = found.options;
            draft.clientText = clientText;
            if (found.client && found.rest) rest += ' ' + found.rest;
        }
        const target = take(new RegExp('\\b(?:assign(?:ed)?\\s+to|for|to)\\s+(.+?)' + stop, 'i'));
        if (target) {
            const named = findUserInText(target);
            if (named.ambiguous) return whichUser(named.ambiguous);
            if (named.user) draft.user = named.user;
            else if (!/^(me|myself)$/i.test(target)) {
                const found = clientText ? { options: [] } : findClient(target);
                if (!found.options.length) return { reply: `I couldn't find a team member called "${target}". Please use their name or email.` };
                draft.client = found.client;
                draft.clientOptions = found.options;
                if (found.rest) rest += ' ' + found.rest;
            }
        }
        if (!draft.title) draft.title = rest.replace(/^[\s,;:-]+|[\s,;:-]+$/g, '').replace(/^(and|with|to)\b\s*/i, '');
        if (/^(and|with|,)*$/i.test(draft.title)) draft.title = '';
        draft.title = draft.title.slice(0, 200);
        if (draft.kind === 'strategy' && draft.title) draft.format = inferStrategyFormat(draft.title);
        return draft.user ? continueCreate(draft) : null;
    }

    /* ── Message Helpers ──────────────────────────────────────────────── */
    function addMessage(role, text, extra) {
        state.view = 'chat';
        state.review = null;
        const msg = {
            id: state.nextMsgId++,
            role: role,
            text: text || '',
            tasks: (extra && extra.tasks) || null,
            actions: (extra && extra.actions) || null,
            draft: (extra && extra.draft) || null,
            ts: Date.now()
        };
        state.messages.push(msg);
        render();
        scrollToBottom();
        return msg;
    }

    function scrollToBottom() {
        const run = function () {
            const feed = document.querySelector('#' + ROOT_ID + ' .oda-feed');
            if (feed) feed.scrollTop = feed.scrollHeight;
        };
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
        else setTimeout(run, 0);
    }

    /* ── Action Executor (runs only on user click / Confirm) ──────────── */
    async function executeAction(action) {
        if (!action || !action.type) return;

        if (action.type === 'send_dm') {
            const session = state.session;
            try {
                await getBridge().sendDm(action.email, action.text);
                if (session === state.session) addMessage('assistant', 'Message sent to ' + action.name + '.');
            } catch (error) {
                if (session === state.session) addMessage('assistant', 'Could not confirm delivery. Check Chat before retrying.');
            }
            return;
        }

        if (action.type === 'video_qc') {
            if (getBridge().openVideoQc?.(action.taskId)) {
                closeDrawer();
                window.OneDeskVideoQC?.start();
            }
            else addMessage('assistant', 'Choose a Jira task in the QC queue and check your QC access.');
            return;
        }
        if (action.type === 'navigate') {
            const ok = navigateTo(action.view);
            const cleanLabel = String(action.label || action.view).replace(/^\s*open\s+/i, '');
            if (ok) notify('Opened ' + cleanLabel, 'success');
            else addMessage('assistant', 'Could not open that view right now.');
            return;
        }

        if (action.type === 'create_strategy_task') {
            const bridge = getBridge();
            if (typeof bridge.createStrategyEvent !== 'function') {
                addMessage('assistant', 'The app is still loading. Please refresh the page and try again.');
                return;
            }
            const session = state.session;
            try {
                const created = await bridge.createStrategyEvent({
                    title: action.title, client: action.client, email: action.assigneeEmail, date: action.date, format: action.format
                });
                if (session === state.session) {
                    addMessage('assistant', `Done! Created Strategy Calendar event & Jira task ${created.id} for ${created.assignee} (post ${created.postDate}, due ${created.duedate}).`, {
                        actions: [{ type: 'navigate', view: 'strategy-calendar', label: 'Open Strategy Calendar' }]
                    });
                }
            } catch (err) {
                if (session === state.session) addMessage('assistant', `"${action.title}" was not created: ${err.message || err}`);
            }
            return;
        }

        if (action.type === 'create_task') {
            const bridge = getBridge();
            if (typeof bridge.createTask !== 'function') {
                addMessage('assistant', 'The app is still loading. Please refresh the page and try again.');
                return;
            }
            const session = state.session;
            try {
                const task = await bridge.createTask({
                    title: action.title, client: action.client, email: action.assigneeEmail, duedate: action.duedate, priority: action.priority
                });
                if (session === state.session) addMessage('assistant', `Done! Created ${task.id} for ${task.assignee}:`, { tasks: [task] });
            } catch (err) {
                if (session === state.session) addMessage('assistant', `"${action.title}" was not created: ${err.message || err}`);
            }
            return;
        }

        if (action.type === 'update_status') {
            const task = findTaskById(action.taskId);
            if (!task) {
                addMessage('assistant', `Task "${action.taskId}" was not found in the current task list.`);
                return;
            }
            try {
                if (typeof window.updateTaskStatus !== 'function') {
                    addMessage('assistant', 'The app is still loading. Please try again in a moment.');
                    return;
                }
                const session = state.session;
                const ok = await window.updateTaskStatus(task.id, action.status);
                if (session !== state.session) return;
                addMessage('assistant', ok === true
                    ? `Done! Moved ${task.id} ("${taskTitle(task)}") to "${action.status}".`
                    : `${task.id} was not moved to "${action.status}". The update was rejected, so check that this step is allowed from its current status.`);
            } catch (err) {
                addMessage('assistant', `Failed to update ${task.id}: ${err.message || err}`);
            }
            return;
        }

        if (action.type === 'assign_task' || action.type === 'add_to_daily_plan') {
            const planning = action.type === 'add_to_daily_plan';
            const task = findTaskById(action.taskId);
            const user = findUserByEmail(planning ? action.userEmail : action.assigneeEmail);
            const bridge = getBridge();
            if (!task || !user) {
                addMessage('assistant', !task ? `Task "${action.taskId}" was not found.` : 'That team member was not found.');
                return;
            }
            if (typeof bridge.assignTask !== 'function') {
                addMessage('assistant', 'The app is still loading. Please try again in a moment.');
                return;
            }
            const session = state.session;
            const who = user.name || user.email;
            try {
                await bridge.assignTask({ taskId: task.id, email: user.email, date: planning ? action.date : '' });
                if (session !== state.session) return;
                addMessage('assistant', planning
                    ? `Done! Added ${task.id} ("${taskTitle(task)}") to ${who}'s Daily Plan for ${action.date}.`
                    : `Done! Assigned ${task.id} ("${taskTitle(task)}") to ${who}.`);
            } catch (err) {
                if (session !== state.session) return;
                addMessage('assistant', `${task.id} was not ${planning ? 'added to the plan' : 'assigned'}: ${err.message || err}`);
            }
        }
    }

    /* ── Local Smart Command Engine ───────────────────────────────────── */
    function parseDirectMessage(raw) {
        const match = raw.match(/^(?:please\s+)?send\s+([\s\S]+)\s+to\s+([^\n]+)$/i);
        if (!match) return null;
        const text = match[1].trim().replace(/^"([\s\S]*)"$/, '$1').trim();
        const recipient = match[2].trim().toLowerCase();
        if (!text) return { reply: 'What message would you like to send?' };
        const users = getBridge().getChatUsers?.() || getUsersList();
        const matches = users.filter(user => {
            const name = String(user.name || '').trim().toLowerCase();
            return user.email && user.email.toLowerCase() !== state.userEmail &&
                [user.email.toLowerCase(), name, name.split(/\s+/)[0]].includes(recipient);
        });
        if (!matches.length) return { reply: 'I couldn’t find that person in Chat. Try their full name or email.' };
        if (matches.length > 1) return { reply: 'Which person do you mean? Repeat the command with their email.\n' +
            matches.map(user => user.name + ' · ' + user.email).join('\n') };
        const user = matches[0];
        return { directMessage: { type: 'send_dm', email: user.email, name: user.name || user.email, text } };
    }

    function runLocalEngine(input) {
        const raw = String(input || '').trim();
        const lower = raw.toLowerCase();
        const allTasks = getTasks();
        const today = todayIso();
        if (state.pending) return answerPending(raw);
        const directMessage = parseDirectMessage(raw);
        if (directMessage) return directMessage;
        const scope = findScope(raw);

        // 1. Move / update status command (with confirmation)
        const taskId = extractTaskId(raw);
        const namedQc = raw.match(/^(?:please\s+)?(?:do|run|start|perform)\s+(?:ai\s+)?(?:video\s+)?(?:qc|quality check)\s+(?:for|on)\s+(.+)$/i);
        if (namedQc && !taskId) {
            const query = namedQc[1].trim().toLowerCase();
            const matches = allTasks.filter(task => task && !task.manual && isQcLike(task.status) &&
                [taskTitle(task), task.client].some(value => String(value || '').toLowerCase().includes(query)));
            if (!matches.length) return { reply: 'No matching Jira task in Quality Check. Try the task ID.' };
            const actions = matches.map(task => ({
                type: 'video_qc', taskId: task.id, label: task.id + ' · ' + taskTitle(task)
            }));
            if (actions.length === 1) return { videoReview: actions[0] };
            return { reply: 'Which task should I review?', actions };
        }
        if (taskId && /\b(?:qc|quality check)\b/i.test(raw) && /\b(?:run|review|check|video|analyse|analyze)\b/i.test(raw) &&
            !/\b(?:move|mark|set|change|update|send)\b/i.test(raw)) {
            const task = findTaskById(taskId);
            if (!task) return { reply: 'I could not find that task in One Desk.' };
            return { reply: 'Choose the Jira video in the QC form to start the review.',
                actions: [{ type: 'video_qc', taskId: task.id, label: 'Review video · ' + task.id }] };
        }
        const creating = taskId ? null : startCreate(raw);
        if (creating) return creating;
        if (taskId && /\b(move|mark|set|change|update|send)\b/i.test(lower)) {
            const task = findTaskById(taskId);
            const parsed = task && !/\bplan\b/i.test(lower) ? parseStatus(task, raw.replace(taskId, ' ')) : null;
            if (!task) return { reply: `I couldn't find task "${taskId}" in your loaded tasks. Try searching for a keyword instead.` };
            if (parsed && !parsed.status) {
                return { reply: `"${parsed.asked}" isn't a status ${task.id} can have. Choose one of: ${validStatuses(task).join(', ')}.` };
            }
            if (parsed) {
                return {
                    reply: `Ready to update ${task.id} ("${taskTitle(task)}") from "${task.status || '—'}" to "${parsed.status}". Confirm below:`,
                    actions: [proposeStatus(task, parsed.status)]
                };
            }
        }

        // 2. Assign task command (with confirmation)
        const namedAfter = function (text, word) {
            const m = text.match(new RegExp('\\b' + word + '\\s+(.+)$', 'i'));
            if (!m) return null;
            const named = findUserInText(m[1]);
            if (named.user || named.ambiguous) return named;
            return /^(me|myself|my)\b/i.test(m[1].trim()) ? { user: getCurrentUser() || undefined } : {};
        };
        if (taskId && /\bassign\b/i.test(lower) && !/\bplan\b/i.test(lower)) {
            const task = findTaskById(taskId);
            if (!task) return { reply: `I couldn't find task "${taskId}".` };
            const target = namedAfter(raw.replace(taskId, ' '), 'to') || {};
            if (target.ambiguous) return whichUser(target.ambiguous);
            if (!target.user) return { reply: `Which team member should I assign ${task.id} to? For example: "Assign ${task.id} to Sneha".` };
            const blocked = assignBlocker(target.user);
            if (blocked) return { reply: blocked };
            return {
                reply: `Ready to assign ${task.id} to ${target.user.name || target.user.email}. Confirm below:`,
                actions: [proposeAssign(task, target.user)]
            };
        }

        // 3. Add to Daily Plan command (with confirmation)
        if (taskId && /\b(plan|add)\b/i.test(lower)) {
            const task = findTaskById(taskId);
            if (!task) return { reply: `I couldn't find task "${taskId}".` };
            const when = parseDate(raw.replace(taskId, ' '));
            if (!when.date || when.date < today) {
                return { reply: `Which date should I plan ${task.id} for? Use today, tomorrow, or a date like ${today}.` };
            }
            const text = when.rest.replace(/\b(on|for)\s*$/i, '').trim();
            const named = findUserInText(text);
            if (named.ambiguous) return whichUser(named.ambiguous);
            const forWhom = named.user ? named : namedAfter(text, 'for');
            const user = forWhom ? forWhom.user : getCurrentUser();
            if (!user) return { reply: `I couldn't tell whose Daily Plan you mean. Try "Add ${task.id} to daily plan for Sneha".` };
            const blocked = assignBlocker(user);
            if (blocked) return { reply: blocked };
            return {
                reply: `Ready to add ${task.id} to ${user.name || user.email}'s Daily Plan (${when.date}). Confirm below:`,
                actions: [proposePlan(task, user, when.date)]
            };
        }

        // 4. Draft Daily Report / Announcement / Reply
        if (/\bdraft\b/i.test(lower)) {
            if (lower.includes('announcement')) {
                const bodyText = raw.replace(/^.*?\bannouncement\b[:\s-]*/i, '').trim() || 'Quick team update — please check your Daily Plan and update task statuses before EOD.';
                return {
                    reply: 'Here is a clean announcement draft you can copy and post:',
                    draft: {
                        title: 'Team Announcement Draft',
                        text: `📢 Team Update (${today})\n\n${bodyText}\n\n— Sent via OneDesk`
                    }
                };
            }
            if (lower.includes('reply') || lower.includes('message')) {
                const topic = raw.replace(/^.*?\b(reply|message)\b[:\s-]*/i, '').trim() || 'the task update';
                return {
                    reply: 'Here is a polite, concise reply draft:',
                    draft: {
                        title: 'Quick Reply Draft',
                        text: `Hi! Thanks for checking in regarding ${topic}. We’re actively working on it and will share an update as soon as it moves to the next stage.`
                    }
                };
            }
            // Default: Draft Daily Report from live tasks
            const active = allTasks.filter(t => !isDoneStatus(t.status));
            const done = allTasks.filter(t => isDoneStatus(t.status));
            const qc = allTasks.filter(t => isQcLike(t.status));
            const overdue = active.filter(isOverdue);
            const me = getCurrentUser();
            const reportLines = [
                `OneDesk Daily Report — ${today}`,
                `Prepared by: ${me?.name || me?.email || 'Team'}`,
                '',
                `• Total Tracked Tasks: ${allTasks.length}`,
                `• Active / Pending: ${active.length}`,
                `• In Quality Check (QC): ${qc.length}`,
                `• Overdue: ${overdue.length}`,
                `• Completed / Posted: ${done.length}`,
                '',
                overdue.length > 0 ? 'Top Overdue Tasks:' : 'No overdue tasks right now! 🎉',
                ...overdue.slice(0, 5).map(t => `  - ${t.id}: ${taskTitle(t)} (${t.client || '—'}, Due ${String(t.duedate).slice(0, 10)})`)
            ].join('\n');
            return {
                reply: 'I drafted a live Daily Status Report from your current OneDesk data:',
                draft: { title: 'Daily Status Report', text: reportLines }
            };
        }

        // 5. Navigation command
        const nav = lower.match(/^(?:please\s+)?(go to|open|show me|take me to|navigate to)\s+(.+)$/);
        if (nav && !taskId) {
            const target = nav[2].replace(/\b(the|page|tab|view|screen|please)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
            const hits = [];
            VIEW_ALIASES.forEach(function (item) {
                item.keys.forEach(function (k) {
                    if (target === k) hits.push({ item: item, key: k, exact: true });
                    // "show me ..." is usually a question, so only an exact page name opens a page
                    else if (nav[1] !== 'show me' && (' ' + target + ' ').includes(' ' + k + ' ')) hits.push({ item: item, key: k });
                });
            });
            const exact = hits.filter(h => h.exact);
            const kept = exact.length ? exact : hits.filter(h => !hits.some(o => o.key !== h.key && o.key.includes(h.key)));
            const views = Array.from(new Set(kept.map(h => h.item)));
            if (views.length === 1) {
                return { reply: navigateTo(views[0].view) ? `Opened ${views[0].label}.` : `${views[0].label} isn't available for your account.` };
            }
            if (views.length > 1) {
                return { reply: 'Which page do you want?', actions: views.slice(0, 4).map(v => ({ type: 'navigate', view: v.view, label: 'Open ' + v.label })) };
            }
        }

        if (scope.ambiguous) return whichUser(scope.ambiguous);
        const person = scope.user || null;
        const whose = !person ? '' : (scope.self ? 'your' : `${person.name || person.email}'s`);
        const scoped = person ? allTasks.filter(t => isTaskOf(t, person)) : allTasks;

        // Daily Plan contents
        if (/\b(daily ?plan|today'?s plan|(my|\w+'s) plan|plan for (today|tomorrow))\b/i.test(lower)) {
            const who = person || getCurrentUser();
            const when = parseDate(raw);
            if (who && when.date) {
                const planned = getPlannedTasks(who, when.date);
                const owner = person && !scope.self ? whose : 'Your';
                const open = [{ type: 'navigate', view: 'dailyplan', label: 'Open Daily Plan' }];
                if (!planned.length) return { reply: `${owner} Daily Plan has no tasks added for ${when.date}.`, actions: open };
                const done = planned.filter(t => isDoneStatus(t.status)).length;
                return {
                    reply: `${owner} Daily Plan for ${when.date}: ${planned.length} task(s), ${done} completed, ${planned.length - done} remaining.` + (planned.length > 10 ? ' Showing the first 10:' : ''),
                    tasks: planned.slice(0, 10),
                    actions: open
                };
            }
        }

        // 6. Summaries (Today's summary, Workload, Overdue, QC)
        if (/\b(summary|overview|status report|how many tasks)\b/i.test(lower)) {
            const active = scoped.filter(t => !isDoneStatus(t.status));
            const done = scoped.filter(t => isDoneStatus(t.status));
            const qc = scoped.filter(t => isQcLike(t.status));
            const rework = scoped.filter(t => String(t.status || '').toLowerCase().includes('rework'));
            const overdue = active.filter(isOverdue);
            return {
                reply: [
                    `📊 ${person ? (scope.self ? 'Your' : whose) + ' Task Summary' : 'OneDesk Live Summary'} (${today})`,
                    `• Total tasks: ${scoped.length}`,
                    `• Active: ${active.length}  |  Completed: ${done.length}`,
                    `• In QC: ${qc.length}  |  Rework: ${rework.length}`,
                    `• Overdue: ${overdue.length}`
                ].join('\n'),
                actions: [
                    { type: 'navigate', view: 'dailyplan', label: 'Open Daily Plan' },
                    { type: 'navigate', view: 'qc', label: 'Open QC Portal' }
                ]
            };
        }

        if (/\bworkload\b/i.test(lower)) {
            const counts = new Map();
            allTasks.filter(t => !isDoneStatus(t.status)).forEach(function (t) {
                const key = String(t.assignee || t.assigneeEmail || 'Unassigned').trim();
                counts.set(key, (counts.get(key) || 0) + 1);
            });
            const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10);
            if (!sorted.length) return { reply: 'No active tasks found to calculate workload.' };
            return {
                reply: '👥 Active Task Workload (Top Team Members)\n' +
                    sorted.map(([name, n]) => `• ${name}: ${n} active`).join('\n')
            };
        }

        if (/\boverdue\b/i.test(lower)) {
            const overdue = scoped.filter(isOverdue)
                .sort((a, b) => String(a.duedate).localeCompare(String(b.duedate)));
            if (!overdue.length) return { reply: person ? `None of ${whose} tasks are overdue.` : 'Nice! Zero overdue tasks found right now.' };
            return {
                reply: `Found ${overdue.length} overdue task(s)${person ? ' in ' + whose + ' list' : ''}. Showing top ${Math.min(6, overdue.length)}:`,
                tasks: overdue.slice(0, 6)
            };
        }

        if (/\b(in qc|qc queue|quality check|pending qc)\b/i.test(lower)) {
            const qc = scoped.filter(t => isQcLike(t.status));
            if (!qc.length) return { reply: person ? `None of ${whose} tasks are in QC.` : 'QC queue is empty right now!' };
            return {
                reply: `🔎 ${qc.length} ${person ? 'of ' + whose + ' ' : ''}task(s) currently in Quality Check:`,
                tasks: qc.slice(0, 6),
                actions: [{ type: 'navigate', view: 'qc', label: 'Open QC Portal' }]
            };
        }

        if (!person && /^(show|list|find|what|which)\b.*\b(pending|active|remaining)\b.*\btasks?\b/i.test(lower)) {
            const active = allTasks.filter(t => !isDoneStatus(t.status));
            return active.length
                ? { reply: `${active.length} active task(s). Showing the first ${Math.min(6, active.length)}:`, tasks: active.slice(0, 6) }
                : { reply: 'No active tasks right now.' };
        }

        // 7. Search / find tasks or LIVE current task by user (e.g. "murugesh current task", "Barath current task?", "what is sneha working on")
        const isCurrentTaskQuery = /\b(current|working on|doing|live|active|running|now)\b/i.test(lower);
        if (person && !taskId && (/\btasks?\b/i.test(lower) || (isCurrentTaskQuery && !scope.self))) {
            const u = person;
            const emailLow = String(u.email || '').toLowerCase();

            // Check live timer first!
            const liveUser = getWorkUsers().find(w => {
                const we = String(w && (w.email || w.userEmail) || '').toLowerCase();
                return !!we && we === emailLow;
            });
            const liveTask = liveUser && liveUser.currentTask && liveUser.currentTask.taskId ? liveUser.currentTask : null;

            if (isCurrentTaskQuery && liveTask) {
                const matched = findTaskById(liveTask.taskId) || {
                    id: liveTask.taskId,
                    desc: liveTask.desc || liveTask.title || liveTask.taskId,
                    status: liveTask.state === 'working' ? 'In Progress (Live)' : (liveTask.state || 'Active'),
                    assignee: u.name,
                    assigneeEmail: u.email,
                    client: liveTask.client || ''
                };
                const startedLabel = liveTask.startedAt ? new Date(Number(liveTask.startedAt)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
                return {
                    reply: `⚡ ${u.name} is currently ${liveTask.state || 'working'} on ${liveTask.taskId}${startedLabel ? ' (since ' + startedLabel + ')' : ''}:`,
                    tasks: [matched]
                };
            }

            const matches = scoped.filter(t => !isDoneStatus(t.status));
            const inProgress = matches.filter(t => /progress|working|started/i.test(String(t.status || '')));

            if (isCurrentTaskQuery && inProgress.length > 0) {
                return {
                    reply: `No live timer detected for ${u.name}, but they have ${inProgress.length} task(s) In Progress:`,
                    tasks: inProgress.slice(0, 6)
                };
            }
            if (!matches.length) {
                return { reply: `No live timer or active tasks found for ${u.name} right now.` };
            }
            return {
                reply: `${isCurrentTaskQuery ? `No live timer for ${u.name} right now. ` : ''}Found ${matches.length} active task(s) for ${u.name}:`,
                tasks: matches.slice(0, 6)
            };
        }

        const kwMatch = raw.match(/^(?:search|find|list|show)\s+(?:me\s+)?(?:for\s+)?(?:tasks?\s+)?(.+)/i);
        if (kwMatch) {
            const kw = kwMatch[1].replace(/\btasks?\b/ig, '').trim().toLowerCase();
            if (kw.length >= 2) {
                const matches = allTasks.filter(t =>
                    `${t.id || ''} ${t.desc || ''} ${t.summary || ''} ${t.client || ''} ${t.assignee || ''} ${t.status || ''}`.toLowerCase().includes(kw)
                );
                if (!matches.length) return { reply: `No tasks matched "${kw}".` };
                return {
                    reply: `Found ${matches.length} task(s) matching "${kw}":`,
                    tasks: matches.slice(0, 6)
                };
            }
        }

        // Single task ID lookup
        if (taskId) {
            const task = findTaskById(taskId);
            if (task) {
                return {
                    reply: `Here's ${task.id}:`,
                    tasks: [task],
                    actions: getCurrentUser() ? [proposePlan(task, getCurrentUser(), today)] : null
                };
            }
        }

        // Help fallback
        return null;
    }

    function buildContextSnapshot(message) {
        const me = getCurrentUser();
        const allTasks = getTasks().filter(t => t && t.id);
        const today = todayIso();
        const active = allTasks.filter(t => !isDoneStatus(t.status));
        const overdue = active.filter(isOverdue);
        const named = findUserInText(message).user;
        const about = named || me;
        const words = String(message).toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter(w => w.length >= 4);
        const mentioned = allTasks.filter(function (t) {
            const hay = `${t.id} ${taskTitle(t)} ${t.client || ''}`.toLowerCase();
            return words.some(w => hay.includes(w));
        });
        const byDue = (a, b) => String(a.duedate || '9999').localeCompare(String(b.duedate || '9999'));
        const planned = about ? getPlannedTasks(about, today) : [];
        const theirs = about ? active.filter(t => isTaskOf(t, about)).sort(byDue) : [];

        // Most relevant first: the asked-about person's plan and tasks, then matches, then overdue, then the rest
        const picked = new Map();
        [planned, theirs.slice(0, 25), mentioned.slice(0, 15), overdue.slice().sort(byDue), active].forEach(function (list) {
            list.forEach(function (t) { if (picked.size < 45 && !picked.has(t.id)) picked.set(t.id, t); });
        });
        return {
            user: me ? { name: me.name, email: me.email, role: me.role, isAdmin: isAdminUser() } : null,
            date: today,
            counts: {
                total: allTasks.length,
                active: active.length,
                overdue: overdue.length,
                qc: allTasks.filter(t => isQcLike(t.status)).length,
                myActive: me ? active.filter(t => isTaskOf(t, me)).length : 0
            },
            dailyPlanToday: about ? { person: about.name, taskIds: planned.map(t => t.id) } : null,
            users: getUsersList().slice(0, 25).map(u => ({ name: u.name, email: u.email })),
            clients: (typeof getBridge().getClients === 'function' ? Array.from(getBridge().getClients() || []) : []).slice(0, 80),
            note: 'tasks is a selection; use counts for totals',
            tasks: Array.from(picked.values()).map(t => ({
                id: t.id,
                title: taskTitle(t).slice(0, 80),
                status: t.status,
                assignee: t.assignee || t.assigneeEmail || '',
                client: t.client || '',
                duedate: t.duedate ? String(t.duedate).slice(0, 10) : ''
            }))
        };
    }

    // Rebuild Gemini's suggestions from real tasks, people and statuses; drop anything that doesn't check out
    function cleanRemoteActions(list) {
        const out = { actions: [], draft: null };
        (Array.isArray(list) ? list : []).forEach(function (a) {
            if (!a || typeof a !== 'object') return;
            if (a.type === 'draft') {
                if (!out.draft && a.text) out.draft = { title: String(a.title || 'Draft'), text: String(a.text) };
                return;
            }
            if (a.type === 'navigate') {
                const item = VIEW_ALIASES.find(v => v.view === a.view);
                if (item) out.actions.push({ type: 'navigate', view: item.view, label: 'Open ' + item.label });
                return;
            }
            if (a.type === 'create_task' || a.type === 'create_strategy_task') {
                const user = findUserByEmail(a.assigneeEmail) || getCurrentUser();
                const found = findClient(a.client);
                const date = String(a.date || a.duedate || '');
                const title = String(a.title || '').trim().slice(0, 200);
                const isStrategy = a.type === 'create_strategy_task';
                const next = continueCreate({
                    kind: isStrategy ? 'strategy' : 'internal',
                    title: title, user: user,
                    client: found.client, clientOptions: found.options, clientText: String(a.client || ''),
                    duedate: /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= todayIso() ? date : todayIso(),
                    priority: ['High', 'Medium', 'Low'].includes(a.priority) ? a.priority : 'Medium',
                    format: a.format || (isStrategy ? inferStrategyFormat(title) : '')
                });
                if (next.actions) out.actions.push(...next.actions);
                else out.reply = next.reply;
                return;
            }
            const task = findTaskById(a.taskId);
            if (!task) return;
            if (a.type === 'update_status') {
                const status = matchStatus(task, a.status);
                if (status) out.actions.push(proposeStatus(task, status));
                return;
            }
            const user = findUserByEmail(a.type === 'assign_task' ? a.assigneeEmail : a.userEmail);
            if (!user || assignBlocker(user)) return;
            if (a.type === 'assign_task') out.actions.push(proposeAssign(task, user));
            if (a.type === 'add_to_daily_plan') {
                const date = String(a.date || todayIso());
                if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date >= todayIso()) out.actions.push(proposePlan(task, user, date));
            }
        });
        return out;
    }

    async function askGemini(message) {
        try {
            const fbUser = window.auth && window.auth.currentUser;
            if (!fbUser || typeof fbUser.getIdToken !== 'function') return null;
            const token = await fbUser.getIdToken();
            const res = await fetch('/api/ai-agent', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': 'Bearer ' + token
                },
                body: JSON.stringify({
                    message,
                    history: state.messages.slice(0, -1).slice(-8).map(m => ({ role: m.role, text: m.text })),
                    context: buildContextSnapshot(message)
                })
            });
            if (!res.ok) return null;
            const data = await res.json();
            if (data && data.configured && data.mode === 'gemini') {
                state.mode = 'gemini';
                return { reply: data.reply || 'Done.', ...cleanRemoteActions(data.actions) }; // may replace reply with a question
            }
            if (data && data.mode === 'local_fallback') {
                return { reply: 'The AI service is busy right now. Please try again in a minute. Commands like "My overdue tasks" still work.' };
            }
            return null;
        } catch (e) {
            return null;
        }
    }

    async function ask(text) {
        const clean = String(text || '').trim();
        if (!clean || state.busy) return;
        const session = state.session;
        addMessage('user', clean);
        state.busy = true;
        render();

        try {
            // 1. Try instant local command engine first
            const local = runLocalEngine(clean);
            if (local?.videoReview) {
                await executeAction(local.videoReview);
                return;
            }
            if (local?.directMessage) {
                await executeAction(local.directMessage);
                return;
            }
            if (local) {
                addMessage('assistant', local.reply, local);
                return;
            }
            // 2. Try optional Gemini API backend
            const remote = await askGemini(clean);
            if (session !== state.session) return;
            if (remote) {
                addMessage('assistant', remote.reply, remote);
                return;
            }
            // 3. Helpful guidance in local mode
            addMessage('assistant', [
                'I can help right now with:',
                '• "Today\'s summary" / "Overdue tasks" / "Team workload"',
                '• "Open daily plan" / "Open QC portal" / "Open settings"',
                '• "Show tasks for Barath" / "Search reels"',
                '• "Create a task for Barath client 3Jo: Diwali poster (internal)"',
                '• "Create a task New Year Poster for IVN in strategy calendar" (Jira + Strategy Calendar)',
                '• "Move DEC-123 to Quality Check" (asks to confirm)',
                '• "Assign DEC-123 to Sneha" / "Add DEC-123 to daily plan"',
                '• "Summarize my daily plan" / "My overdue tasks"',
                '• "Draft daily report" / "Draft announcement ..."'
            ].join('\n'));
        } finally {
            if (session === state.session) {
                state.busy = false;
                render();
            }
        }
    }

    /* ── Styles ───────────────────────────────────────────────────────── */
    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            html.no-user #${ROOT_ID} { display: none !important; }
            #${ROOT_ID} {
                --oda-bg: #fffefa;
                --oda-ink: #182c30;
                --oda-muted: #52676a;
                --oda-line: #dbe4df;
                --oda-soft: #eef4f0;
                --oda-brand: #086b5b;
                --oda-on-brand: #fff;
                --oda-card: #fff;
                --oda-user: #183c39;
                --oda-user-text: #fff;
                font: 14px/1.5 Inter, system-ui, sans-serif;
                color: var(--oda-ink);
                position: fixed;
                z-index: 960;
            }
            .dark #${ROOT_ID} {
                --oda-bg: #152123;
                --oda-ink: #f2f7f5;
                --oda-muted: #b0c3bf;
                --oda-line: #36494a;
                --oda-soft: #213537;
                --oda-brand: #8be4c5;
                --oda-on-brand: #123b30;
                --oda-card: #1c2b2d;
                --oda-user: #c4f1e3;
                --oda-user-text: #153b34;
            }
            #${ROOT_ID} * { box-sizing: border-box; }
            #${ROOT_ID} button, #${ROOT_ID} textarea { font: inherit; color: inherit; }
            #${ROOT_ID} button { cursor: pointer; border: 0; font-weight: 600; }
            #${ROOT_ID} button:focus-visible, .oda-shortcuts summary:focus-visible {
                outline: 3px solid var(--oda-brand);
                outline-offset: 3px;
            }
            #${ROOT_ID} .oda-fab, #${ROOT_ID} .oda-btn-primary, #${ROOT_ID} .oda-send {
                background: var(--oda-brand);
                color: var(--oda-on-brand);
            }
            .oda-fab {
                position: fixed;
                left: 18px;
                bottom: 18px;
                display: flex;
                align-items: center;
                gap: 12px;
                padding: 11px 16px;
                border-radius: 14px;
                box-shadow: 0 5px 18px #102b2826;
            }
            .oda-fab kbd { font: inherit; font-size: 12px; opacity: .9; }
            .oda-backdrop { position: fixed; inset: 0; background: #0a1b211f; }
            .oda-drawer {
                position: fixed;
                inset: 16px 16px 16px auto;
                width: min(474px, calc(100vw - 32px));
                display: flex;
                flex-direction: column;
                background: var(--oda-bg);
                border: 1px solid var(--oda-line);
                border-radius: 24px;
                overflow: hidden;
                box-shadow: 0 18px 66px #102b2830;
            }
            .oda-hdr, .oda-hdr-left, .oda-hdr-btns, .oda-btn-row {
                display: flex;
                align-items: center;
                gap: 10px;
            }
            .oda-hdr {
                justify-content: space-between;
                padding: 19px 22px;
                border-bottom: 1px solid var(--oda-line);
            }
            .oda-title { font-weight: 700; font-size: 17px; letter-spacing: -.4px; }
            .oda-badge { color: var(--oda-muted); font-size: 12px; }
            .oda-badge::before {
                content: '';
                display: inline-block;
                width: 7px;
                height: 7px;
                margin-right: 6px;
                background: var(--oda-brand);
                border-radius: 50%;
            }
            .oda-icon-btn, .oda-chip, .oda-btn {
                background: var(--oda-soft);
                padding: 9px 13px;
                border-radius: 11px;
            }
            #${ROOT_ID} .oda-icon-btn { background: transparent; color: var(--oda-muted); font-size: 13px; }
            #${ROOT_ID} .oda-close { font-size: 24px; padding: 2px 10px; font-weight: 400; }
            #${ROOT_ID} .oda-icon-btn:hover, .oda-chip:hover, .oda-btn:hover { background: var(--oda-line); }
            .oda-feed {
                flex: 1;
                min-height: 0;
                overflow-y: auto;
                overscroll-behavior: contain;
                padding: 24px;
                display: flex;
                flex-direction: column;
                gap: 22px;
            }
            .oda-hdr { background: #142d36; color: #fff; }
            .oda-hdr .oda-badge, #${ROOT_ID} .oda-hdr .oda-icon-btn { color: #c4ddd9; }
            .oda-hdr .oda-badge::before { background: #76edc1; }
            #${ROOT_ID} .oda-hdr .oda-icon-btn:hover { background: #ffffff1a; }
            .oda-tabs, .oda-filters, .oda-tools { display: flex; gap: 6px; align-items: center; }
            .oda-tabs { padding: 12px 20px 0; }
            .oda-tabs button, .oda-filters button {
                flex: 1;
                background: transparent;
                border-radius: 10px;
                padding: 9px 6px;
                color: var(--oda-muted);
            }
            .oda-tabs button[aria-pressed="true"], .oda-filters button[aria-pressed="true"] {
                background: var(--oda-soft);
                color: var(--oda-brand);
            }
            .oda-workspace { padding: 14px 20px 0; }
            .oda-search, .oda-status-select {
                width: 100%;
                color: var(--oda-ink);
                background: var(--oda-card);
                border: 1px solid var(--oda-line);
                border-radius: 11px;
                font: inherit;
                padding: 11px;
            }
            .oda-search:focus, .oda-status-select:focus { outline: 2px solid var(--oda-brand); }
            .oda-filters { margin-top: 10px; font-size: 13px; }
            .oda-feed.oda-queue { padding: 14px 20px; gap: 10px; }
            .oda-queue .oda-task-card { flex-shrink: 0; }
            .oda-queue .oda-task-card:has(.oda-confirm) { border-color: var(--oda-brand); }
            .oda-task-title { font-weight: 600; overflow-wrap: anywhere; }
            .oda-tools { margin-top: 12px; }
            .oda-tools .oda-status-select { flex: 1; min-width: 0; padding: 8px; }
            .oda-tools .oda-btn { font-size: 13px; }
            .oda-queue .oda-confirm { margin-top: 12px; }
            .oda-empty { color: var(--oda-muted); margin: 12px 0; }
            .oda-queue .oda-task-meta { overflow-wrap: anywhere; }
            .oda-late { color: #b54527; font-weight: 600; }
            .dark .oda-late { color: #ffac91; }
            .oda-queue .oda-task-top { flex-wrap: wrap; }
            .oda-shortcuts[open] { max-height: 34vh; overflow: auto; }
            .oda-chips { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; }
            .oda-chip {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                text-align: left;
                min-height: 54px;
            }
            .oda-chip span { color: var(--oda-brand); font-size: 19px; font-weight: 400; }
            .oda-msg { white-space: pre-wrap; overflow-wrap: anywhere; flex-shrink: 0; }
            .oda-msg-user {
                align-self: flex-end;
                max-width: 88%;
                padding: 11px 16px;
                background: var(--oda-user);
                color: var(--oda-user-text);
                border-radius: 17px 17px 4px 17px;
            }
            .oda-msg-assistant { line-height: 1.65; }
            .oda-tasks, .oda-actions { margin-top: 12px; display: grid; gap: 9px; }
            .oda-task-card, .oda-draft, .oda-confirm {
                background: var(--oda-card);
                border: 1px solid var(--oda-line);
                padding: 14px 16px;
                border-radius: 14px;
                white-space: normal;
            }
            .oda-task-top {
                display: flex;
                justify-content: space-between;
                gap: 10px;
                font-size: 12px;
                color: var(--oda-muted);
                margin-bottom: 4px;
            }
            .oda-task-id { color: var(--oda-brand); font-weight: 700; }
            .oda-task-meta, .oda-confirm-detail { color: var(--oda-muted); font-size: 13px; margin-top: 5px; }
            .oda-confirm-detail { white-space: pre-wrap; overflow-wrap: anywhere; }
            .oda-confirm { background: var(--oda-soft); }
            .oda-btn-row { margin-top: 12px; flex-wrap: wrap; }
            .oda-confirm .oda-btn:not(.oda-btn-primary) { background: var(--oda-card); }
            .oda-draft { margin-top: 12px; }
            .oda-draft pre { margin: 12px 0; white-space: pre-wrap; font: inherit; }
            .oda-footer { padding: 12px 20px 20px; border-top: 1px solid var(--oda-line); }
            .oda-shortcuts summary { cursor: pointer; padding: 3px 0 11px; color: var(--oda-brand); font-weight: 600; }
            .oda-shortcuts .oda-chips { margin-bottom: 12px; }
            .oda-form {
                display: flex;
                align-items: flex-end;
                gap: 8px;
                padding: 8px;
                border: 1px solid var(--oda-line);
                background: var(--oda-card);
                border-radius: 17px;
            }
            .oda-form:focus-within { border-color: var(--oda-brand); }
            .oda-input {
                min-width: 0;
                flex: 1;
                padding: 10px 8px;
                resize: none;
                border: 0;
                outline: none;
                background: transparent;
                max-height: 120px;
            }
            .oda-input::placeholder { color: var(--oda-muted); }
            .oda-send { padding: 11px 18px; border-radius: 11px; }
            .oda-send:disabled { opacity: .55; cursor: wait; }
            body.oda-open #toast-container, body.oda-open .toast-container, body.oda-open #mobile-push-notification {
                right: 506px !important;
            }
            @media (max-width: 640px) {
                .oda-fab { left: 12px; bottom: 74px; }
                .oda-fab kbd { display: none; }
                .oda-drawer { inset: 0; width: 100%; height: 100dvh; border: 0; border-radius: 0; }
                .oda-feed, .oda-hdr { padding: 16px; }
                .oda-footer { padding: 10px 14px max(14px, env(safe-area-inset-bottom)); }
                .oda-chip { font-size: 13px; padding: 9px; }
                #${ROOT_ID} .oda-input { font-size: 16px; }
                body.oda-open #toast-container, body.oda-open .toast-container, body.oda-open #mobile-push-notification {
                    right: 12px !important;
                }
            }
            @media (max-height: 600px) {
                .oda-hdr { padding-block: 8px; }
                .oda-shortcuts[open] { max-height: 30vh; overflow: auto; }
                .oda-footer { padding-block: 8px; }
            }
            @media print { #${ROOT_ID} { display: none !important; } }
        `;
        document.head.appendChild(style);
    }

    function renderTaskQueue(container) {
        const me = getCurrentUser();
        if (!me?.email) return;
        const today = todayIso();
        const planned = new Set(getPlannedTasks(me, today).map(task => String(task.id)));
        const query = state.query.trim().toLowerCase();
        const tasks = getTasks().filter(task => task && task.id && isTaskOf(task, me) &&
            !isDoneStatus(task.status) && [task.id, taskTitle(task), task.client].join(' ').toLowerCase().includes(query));
        const filtered = tasks.filter(task => state.filter === 'open' ||
            (state.filter === 'late' ? isOverdue(task) : planned.has(String(task.id))));
        filtered.sort((a, b) => String(a.duedate || '9999').localeCompare(String(b.duedate || '9999')));
        const scroll = container.scrollTop;
        container.innerHTML = filtered.slice(0, 30).map(task => {
            const id = escapeHtml(task.id);
            const statuses = validStatuses(task).filter(status => status !== task.status);
            const review = state.review && String(state.review.taskId) === String(task.id) ? state.review : null;
            const due = task.duedate ? 'Due ' + String(task.duedate).slice(0, 10) : '';
            const meta = [task.client, due].filter(Boolean).join(' · ');
            const controls = review ? '<div class="oda-confirm"><strong>' + escapeHtml(review.label) + '</strong>' +
                '<div class="oda-confirm-detail">' + escapeHtml(review.detail) + '</div>' +
                '<div class="oda-btn-row"><button class="oda-btn oda-btn-primary" data-oda-apply>Confirm</button>' +
                '<button class="oda-btn" data-oda-dismiss>Cancel</button></div></div>' :
                '<div class="oda-tools">' +
                (statuses.length ? '<select class="oda-status-select" aria-label="Change status for ' + id + '" data-oda-status="' + id + '">' +
                    '<option value="">Change status</option>' + statuses.map(status =>
                        '<option value="' + escapeHtml(status) + '">' + escapeHtml(status) + '</option>').join('') + '</select>' : '') +
                (planned.has(String(task.id)) ? '<span class="oda-task-meta">Planned today</span>' :
                    '<button class="oda-btn" data-oda-plan="' + id + '">Plan today</button>') + '</div>';
            return '<article class="oda-task-card"><div class="oda-task-top"><span class="oda-task-id">' + id +
                '</span><span>' + escapeHtml(task.status || '—') + '</span></div><div class="oda-task-title">' +
                escapeHtml(taskTitle(task)) + '</div><div class="oda-task-meta' + (isOverdue(task) ? ' oda-late' : '') +
                '">' + escapeHtml(meta) + '</div>' + controls + '</article>';
        }).join('') || '<p class="oda-empty">No matching tasks.</p>';
        if (filtered.length > 30) container.insertAdjacentHTML('beforeend', '<p class="oda-empty">Showing 30 tasks. Narrow your search to see more.</p>');
        container.scrollTop = scroll;
        if (state.review) container.querySelector('[data-oda-apply]')?.focus();
    }

    function render() {
        injectStyles();
        let root = document.getElementById(ROOT_ID);
        if (!state.userEmail) { // signed out or turned off: no button, no chat
            if (root) root.remove();
            return;
        }
        const typed = root ? root.querySelector('[data-oda-input]')?.value || '' : '';
        if (!root) {
            root = document.createElement('div');
            root.id = ROOT_ID;
            document.body.appendChild(root);
        }

        if (!state.open) {
            root.innerHTML =
                '<button type="button" class="oda-fab" data-oda-open title="Open OneDesk AI Agent (Ctrl+K)">' +
                '<span>AI Agent</span>' +
                '<kbd>Ctrl+K</kbd>' +
                '</button>';
            root.querySelector('[data-oda-open]')?.addEventListener('click', openDrawer);
            return;
        }

        const chipsHtml = QUICK_CHIPS.map(function (c, i) {
            return '<button type="button" class="oda-chip" data-oda-chip="' + i + '">' + escapeHtml(c.label) + '<span aria-hidden="true">↗</span></button>';
        }).join('');

        const msgsHtml = state.messages.map(function (m) {
            let extraHtml = '';
            if (m.tasks && m.tasks.length) {
                extraHtml += '<div class="oda-tasks">' + m.tasks.map(function (t) {
                    return '<div class="oda-task-card">' +
                        '<div class="oda-task-top"><span class="oda-task-id">' + escapeHtml(t.id) + '</span><span>' + escapeHtml(t.status || '—') + '</span></div>' +
                        '<div>' + escapeHtml(taskTitle(t)) + '</div>' +
                        '<div class="oda-task-meta">' + escapeHtml([t.assignee || t.assigneeEmail || 'Unassigned', t.client || '', t.duedate ? 'Due ' + String(t.duedate).slice(0, 10) : ''].filter(Boolean).join(' • ')) + '</div>' +
                        '</div>';
                }).join('') + '</div>';
            }
            if (m.draft) {
                extraHtml += '<div class="oda-draft">' +
                    '<strong>' + escapeHtml(m.draft.title || 'Draft') + '</strong>' +
                    '<pre>' + escapeHtml(m.draft.text || '') + '</pre>' +
                    '<button type="button" class="oda-btn oda-btn-primary" data-oda-copy="' + m.id + '">Copy Draft</button>' +
                    '</div>';
            }
            if (m.actions && m.actions.length) {
                extraHtml += '<div class="oda-actions">' + m.actions.map(function (a, ai) {
                    if (a.needsConfirm) {
                        return '<div class="oda-confirm">' +
                            '<strong>' + escapeHtml(a.label || 'Confirm action') + '</strong>' +
                            (a.detail ? '<div class="oda-confirm-detail">' + escapeHtml(a.detail) + '</div>' : '') +
                            '<div class="oda-btn-row">' +
                            '<button type="button" class="oda-btn oda-btn-primary" data-oda-confirm="' + m.id + ':' + ai + '">Confirm</button>' +
                            '<button type="button" class="oda-btn" data-oda-cancel="' + m.id + ':' + ai + '">Cancel</button>' +
                            '</div></div>';
                    }
                    return '<button type="button" class="oda-btn" data-oda-run="' + m.id + ':' + ai + '">' + escapeHtml(a.label || a.type) + '</button>';
                }).join('') + '</div>';
            }
            return '<div class="oda-msg oda-msg-' + m.role + '">' + escapeHtml(m.text) + extraHtml + '</div>';
        }).join('');

        const badgeLabel = state.mode === 'gemini' ? 'Gemini AI' : 'Local commands';
        const chips = '<div class="oda-chips">' + chipsHtml + '</div>';
        const queue = state.view === 'tasks';
        const tabs = '<div class="oda-tabs">' + [['tasks', 'My tasks'], ['chat', 'Ask agent']].map(([view, label]) =>
            '<button data-oda-view="' + view + '" aria-pressed="' + (state.view === view) + '">' + label + '</button>').join('') + '</div>';
        const workspace = '<div class="oda-workspace"><input type="search" class="oda-search" aria-label="Search my tasks" ' +
            'placeholder="Search task, ID or client" value="' + escapeHtml(state.query) + '">' +
            '<div class="oda-filters">' + [['open', 'Open'], ['late', 'Overdue'], ['today', 'Today’s plan']].map(([filter, label]) =>
                '<button data-oda-filter="' + filter + '" aria-pressed="' + (state.filter === filter) + '">' + label + '</button>').join('') + '</div></div>';

        root.innerHTML =
            '<div class="oda-backdrop" data-oda-close></div>' +
            '<aside class="oda-drawer" role="dialog" aria-label="OneDesk AI Agent">' +
            '<div class="oda-hdr">' +
            '<div class="oda-hdr-left">' +
            '<div><div class="oda-title">One Desk AI Agent</div><span class="oda-badge">' + badgeLabel + '</span></div>' +
            '</div>' +
            '<div class="oda-hdr-btns">' +
            (!queue && state.messages.length ? '<button type="button" class="oda-icon-btn" data-oda-clear>Clear chat</button>' : '') +
            '<button type="button" class="oda-icon-btn oda-close" data-oda-close aria-label="Close agent" title="Close (Esc)">×</button>' +
            '</div>' +
            '</div>' +
            tabs + (queue ? workspace + '<div class="oda-feed oda-queue" aria-label="My open tasks"></div>' :
            '<div class="oda-feed" role="log" aria-label="Conversation">' + (msgsHtml || chips) +
            (state.busy ? '<div class="oda-msg oda-msg-assistant">Thinking…</div>' : '') + '</div>') +
            '<div class="oda-footer">' +
            (queue || msgsHtml ? '<details class="oda-shortcuts"><summary>Quick actions</summary>' + chips + '</details>' : '') +
            '<form class="oda-form" data-oda-form>' +
            '<textarea class="oda-input" data-oda-input rows="1" aria-label="Message AI Agent" placeholder="Ask about your tasks…" ></textarea>' +
            '<button type="submit" class="oda-send"' + (state.busy ? ' disabled' : '') + '>Send</button>' +
            '</form></div>' +
            '</aside>';

        if (typed) root.querySelector('[data-oda-input]').value = typed;
        if (queue) renderTaskQueue(root.querySelector('.oda-queue'));
        bindDrawerEvents(root);
    }

    function bindDrawerEvents(root) {
        root.querySelectorAll('[data-oda-view]').forEach(btn => btn.addEventListener('click', () => {
            state.view = btn.dataset.odaView;
            state.review = null;
            render();
            if (state.view === 'chat') scrollToBottom();
        }));
        const queue = root.querySelector('.oda-queue');
        if (queue) {
            root.querySelector('.oda-search').addEventListener('input', event => {
                state.query = event.target.value;
                state.review = null;
                renderTaskQueue(queue);
                queue.scrollTop = 0;
            });
            root.querySelectorAll('[data-oda-filter]').forEach(btn => btn.addEventListener('click', () => {
                state.filter = btn.dataset.odaFilter;
                state.review = null;
                render();
            }));
            queue.addEventListener('change', event => {
                const select = event.target;
                const task = findTaskById(select.dataset.odaStatus);
                if (!task || !select.value || !validStatuses(task).includes(select.value)) return;
                state.review = proposeStatus(task, select.value);
                renderTaskQueue(queue);
            });
            queue.addEventListener('click', event => {
                const button = event.target.closest('button');
                if (!button) return;
                if (button.hasAttribute('data-oda-plan')) {
                    const task = findTaskById(button.dataset.odaPlan);
                    const user = getCurrentUser();
                    if (!task || !isTaskOf(task, user)) return;
                    state.review = proposePlan(task, user, todayIso());
                } else if (button.hasAttribute('data-oda-apply') && state.review) {
                    const action = state.review;
                    const task = findTaskById(action.taskId);
                    const me = getCurrentUser();
                    state.review = null;
                    if (!task || !isTaskOf(task, me) || isDoneStatus(task.status) ||
                        (action.type === 'update_status' && (!validStatuses(task).includes(action.status) ||
                            proposeStatus(task, action.status).detail !== action.detail)) ||
                        (action.type === 'add_to_daily_plan' && action.date !== todayIso())) {
                        addMessage('assistant', 'This task changed. Review it again before confirming.');
                        return;
                    }
                    renderTaskQueue(queue);
                    executeAction(action);
                    return;
                } else {
                    state.review = null;
                }
                renderTaskQueue(queue);
            });
        }
        root.querySelectorAll('[data-oda-close]').forEach(el => el.addEventListener('click', closeDrawer));
        root.querySelector('[data-oda-clear]')?.addEventListener('click', function () {
            state.messages = [];
            state.pending = null;
            render();
        });
        root.querySelectorAll('[data-oda-chip]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                const idx = Number(btn.getAttribute('data-oda-chip'));
                state.pending = null;
                if (QUICK_CHIPS[idx]) ask(QUICK_CHIPS[idx].prompt);
            });
        });
        root.querySelectorAll('[data-oda-copy]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                const mid = Number(btn.getAttribute('data-oda-copy'));
                const msg = state.messages.find(m => m.id === mid);
                if (!msg || !msg.draft) return;
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(msg.draft.text).then(() => notify('Draft copied!', 'success'));
                } else {
                    notify('Select and copy the draft text.', 'info');
                }
            });
        });
        root.querySelectorAll('[data-oda-run], [data-oda-confirm]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                const raw = btn.getAttribute('data-oda-run') || btn.getAttribute('data-oda-confirm');
                const [mid, ai] = raw.split(':').map(Number);
                const msg = state.messages.find(m => m.id === mid);
                const act = msg && msg.actions && msg.actions[ai];
                if (!act) return;
                if (btn.hasAttribute('data-oda-confirm')) {
                    msg.actions = msg.actions.filter((_, idx) => idx !== ai);
                    render();
                }
                executeAction(act);
            });
        });
        root.querySelectorAll('[data-oda-cancel]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                const [mid, ai] = btn.getAttribute('data-oda-cancel').split(':').map(Number);
                const msg = state.messages.find(m => m.id === mid);
                if (!msg || !msg.actions) return;
                msg.actions = msg.actions.filter((_, idx) => idx !== ai);
                render();
                addMessage('assistant', 'Cancelled — no changes were made.');
            });
        });
        const form = root.querySelector('[data-oda-form]');
        const input = root.querySelector('[data-oda-input]');
        if (form && input) {
            const resizeInput = () => {
                input.style.height = 'auto';
                input.style.height = input.scrollHeight + 'px';
            };
            input.addEventListener('input', resizeInput);
            if (input.value) resizeInput();
            input.addEventListener('keydown', function (event) {
                if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                    event.preventDefault();
                    if (!state.busy) form.requestSubmit();
                }
            });
            form.addEventListener('submit', function (e) {
                e.preventDefault();
                const val = input.value.trim();
                if (!val || state.busy) return;
                input.value = '';
                ask(val);
            });
            if (!state.busy && state.view === 'chat') setTimeout(() => input.focus(), 40);
        }
    }

    function openDrawer() {
        syncUser();
        if (!state.userEmail) return;
        state.open = true;
        document.body.classList.add('oda-open');
        render();
        scrollToBottom();
    }

    function closeDrawer() {
        state.open = false;
        document.body.classList.remove('oda-open');
        render();
    }

    function toggleDrawer() {
        if (state.open) closeDrawer();
        else openDrawer();
    }

    /* ── On/off switch in Configuration. Off by default, saved per user in this browser. ── */
    function signedInEmail() {
        if (document.documentElement.classList.contains('no-user')) return '';
        const me = getCurrentUser();
        return String(me && me.email || '').toLowerCase();
    }

    function isEnabled() {
        const email = signedInEmail();
        try { return !!email && localStorage.getItem('onedesk_ai_agent_enabled:' + email) === 'true'; } catch (e) { return false; }
    }

    function setEnabled(on) {
        const email = signedInEmail();
        if (!email) return;
        try {
            localStorage.setItem('onedesk_ai_agent_enabled:' + email, String(!!on));
        } catch (e) {
            notify('This browser could not save the setting.', 'error');
            return;
        }
        syncUser();
        renderToggle();
        notify(on ? 'AI Agent turned on' : 'AI Agent turned off', 'success');
    }

    function renderToggle() {
        const toggle = document.getElementById('ai-agent-toggle');
        const knob = document.getElementById('ai-agent-knob');
        if (!toggle || !knob) return;
        const on = isEnabled();
        toggle.className = `w-12 h-7 rounded-full relative transition-colors shrink-0 cursor-pointer ${on ? 'bg-emerald-500' : 'bg-slate-300'}`;
        knob.className = `absolute top-1 w-5 h-5 rounded-full bg-white shadow transition-all ${on ? 'right-1' : 'left-1'}`;
        toggle.setAttribute('aria-pressed', String(on));
    }

    // Start clean whenever someone signs in, signs out, switches account or turns the agent on or off.
    // state.userEmail stays empty while the agent is off, which hides the button and disables Ctrl+K.
    function syncUser() {
        const email = isEnabled() ? signedInEmail() : '';
        if (email === state.userEmail) return;
        state.userEmail = email;
        state.view = 'tasks';
        state.query = '';
        state.filter = 'open';
        state.review = null;
        state.session++;
        state.pending = null;
        state.messages = [];
        state.busy = false;
        state.open = false;
        state.mode = 'local';
        document.body.classList.remove('oda-open');
        render();
    }

    function init() {
        if (state.initialized) return;
        state.initialized = true;
        syncUser();
        new MutationObserver(syncUser).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
        setInterval(syncUser, 2000); // the profile can load after the page classes change
        document.addEventListener('keydown', function (e) {
            if ((e.ctrlKey || e.metaKey) && String(e.key).toLowerCase() === 'k' && state.userEmail) {
                e.preventDefault();
                toggleDrawer();
            } else if (e.key === 'Escape' && state.open) {
                closeDrawer();
            }
        });
    }

    window.OneDeskAgent = {
        init: init,
        open: openDrawer,
        close: closeDrawer,
        toggle: toggleDrawer,
        isEnabled: isEnabled,
        setEnabled: setEnabled,
        renderToggle: renderToggle,
        ask: function (text) {
            if (!state.open) openDrawer();
            return state.userEmail ? ask(text) : undefined;
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
