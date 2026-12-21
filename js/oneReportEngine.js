/**
 * One Report – calculation engine (no DOM access).
 *
 * Builds one report model from raw Firebase data. The dashboard, charts and
 * every export (Excel / PDF / CSV) read from this same model, so totals always
 * reconcile. Permission scoping happens here, before any metric is computed.
 */
(function (window) {
    'use strict';

    const HOUR = 3600;
    const DAY_MS = 86400000;

    const DEFAULT_SETTINGS = {
        hoursPerDay: 8,
        lateAfterMinutes: 9 * 60 + 45, // 9:45 AM – same rule as the HR attendance view
        workWeek: [1, 2, 3, 4, 5, 6]   // Mon–Sat (Sunday off)
    };

    const AGGREGATE_LABEL = 'Monthly Aggregate – Historical';
    const INTERNAL_CLIENT = 'Internal (VilPower)';

    // Client names that are not real clients → work counts as internal.
    const NON_CLIENT_NAMES = new Set([
        '', 'general', 'others', 'other', 'internal', 'vilpower', 'vil power', 'vilpower internal',
        'learnings', 'learning', 'none', 'na', 'n/a', 'unassigned', 'office', '-', 'internal (vilpower)'
    ]);

    // Task category is derived from the task title (the data has no category field).
    // Order matters: first match wins.
    const CATEGORY_RULES = [
        ['QC Review', /^\[qc\]|\bqc\b|quality check/],
        ['Learning', /\blearning|training|morning learn/],
        ['Shoot', /\bshoot|photoshoot|filming/],
        ['Business Development', /business development|\bbd\b|\bsales\b|\blead(s)?\b|proposal|pitch|prospect|client meeting|onboarding call/],
        ['Video Editing', /\bvideo|\breel|\bedit|youtube|shorts|motion|animation|\bvfx\b/],
        ['Design', /\bdesign|poster|thumbnail|creative|banner|\blogo|graphic|carousel|brochure|flyer|mockup/],
        ['Content Writing', /\bcontent|caption|\bcopy\b|copywrit|script|\bblog|article|writ/],
        ['Ads & Campaigns', /\bads?\b|campaign|meta ads|google ads|\bppc\b|boost/],
        ['SEO & Web', /\bseo\b|website|web page|landing page|wordpress|backlink|\bgmb\b|google business/],
        ['Social Media Management', /\bpost(ing|ed)?\b|schedul|social media|instagram|facebook|linkedin|engagement|analytics/],
        ['Strategy & Planning', /strategy|\bplan(ning)?\b|calendar|research|audit/],
        ['Meetings & Reporting', /meeting|\breport|\bcall\b|review|discussion|\bdpr\b/]
    ];
    const CATEGORIES = CATEGORY_RULES.map(r => r[0]).concat(['Other']);

    const ADMIN_ROLES = ['admin', 'system admin', 'administrator', 'owner', 'super admin', 'head of operations'];

    // ─────────────────────────────────────────────────────────────
    // Small helpers
    // ─────────────────────────────────────────────────────────────

    function engine() { return window.OneDeskReportingEngine || null; }

    function normEmail(e) {
        const E = engine();
        if (E && typeof E.normalizeEmail === 'function') return E.normalizeEmail(e);
        return String(e || '').trim().toLowerCase();
    }

    function toTs(val) {
        if (val === null || val === undefined || val === '') return 0;
        if (typeof val === 'number') return isFinite(val) ? val : 0;
        if (val instanceof Date) return val.getTime();
        if (typeof val === 'object' && (val.seconds || val._seconds)) return (val.seconds || val._seconds) * 1000;
        const s = String(val).trim();
        if (/^\d+$/.test(s)) return parseInt(s, 10);
        const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
        if (m) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
        const p = Date.parse(s);
        return isNaN(p) ? 0 : p;
    }

    function localDateStr(ts) {
        const d = new Date(ts);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function parseDateStr(s) {
        const m = String(s || '').match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
    }

    function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }
    function hours(sec) { return sec / HOUR; }

    function num(v) {
        if (v === null || v === undefined || v === '') return null;
        const n = Number(v);
        return isFinite(n) ? n : null;
    }

    function isJiraKey(id) {
        const s = String(id || '').trim();
        return /^[A-Z][A-Z0-9]+-\d+$/.test(s.toUpperCase()) &&
            !/^(M|LEARN|SHOOT|DISC|INT)-/i.test(s) &&
            !/^[A-Z]{3,4}-\d{2}-\d+$/i.test(s);
    }

    function isInternalTaskObj(t, taskId) {
        const id = String(taskId || (t && (t.id || t.taskId)) || '').toUpperCase().trim();
        if (id.startsWith('M-') || id.startsWith('LEARN-') || /^[A-Z]{3,4}-\d{2}-\d+$/i.test(id)) return true;
        if (t) {
            if (t.manual === true || t.manual === 'true' || t.internal === true || t.internal === 'true') return true;
            if (String(t.taskType || '').toLowerCase() === 'internal') return true;
            if (String(t.taskType || '').toLowerCase() === 'jira') return false;
        }
        return !isJiraKey(id);
    }

    // Client spellings that differ only by case/spacing are merged during a build
    // (Excel's SUMIFS treats them as equal too, so totals stay consistent).
    let clientCanon = null;
    const clientKey = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

    function cleanClient(raw) {
        const s = String(raw || '').trim().replace(/\s+/g, ' ');
        if (NON_CLIENT_NAMES.has(s.toLowerCase())) return INTERNAL_CLIENT;
        return (clientCanon && clientCanon.get(clientKey(s))) || s;
    }

    function buildClientCanon(ctx) {
        const counts = new Map(); // key -> Map(variant -> count)
        const add = v => {
            const s = String(v || '').trim().replace(/\s+/g, ' ');
            if (!s || NON_CLIENT_NAMES.has(s.toLowerCase())) return;
            const k = clientKey(s);
            const m = counts.get(k) || new Map();
            m.set(s, (m.get(s) || 0) + 1);
            counts.set(k, m);
        };
        (ctx.timeLogs || []).forEach(l => l && add(l.client || l.clientName));
        (ctx.tasks || []).forEach(t => t && add(t.client));
        (ctx.qcReports || []).forEach(r => r && add(r.client));
        const canon = new Map();
        // Most frequent spelling wins; ties go to the first seen.
        counts.forEach((m, k) => canon.set(k, [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]));
        return canon;
    }

    function deriveCategory(desc, task) {
        const text = `${desc || ''} ${(task && (task.issueType || '')) || ''}`.toLowerCase();
        if (/^\s*\[qc\]/i.test(String(desc || ''))) return 'QC Review';
        if (task && (task.shootPlan || task.shootGroupId)) return 'Shoot';
        if (task && (task.learningSession === true || String(task.id || '').toUpperCase().startsWith('LEARN-'))) return 'Learning';
        // Prefer an explicit work category over the title heuristic.
        const aliases = { 'content': 'Content Writing', 'quality check': 'QC Review', 'website design ( alex)': 'SEO & Web' };
        for (const value of [task && task.category, task && task.taskCategory, task && task.workCategory, task && task.taskType]) {
            const key = String(value || '').trim().toLowerCase();
            const category = aliases[key] || CATEGORIES.find(c => c.toLowerCase() === key);
            if (category && category !== 'Other') return category;
        }
        for (const [name, re] of CATEGORY_RULES) if (re.test(text)) return name;
        return 'Other';
    }

    function deriveWorkType(client, category) {
        if (category === 'Business Development') return 'Business Development';
        return client === INTERNAL_CLIENT ? 'Internal' : 'Client';
    }

    function isBreakLog(raw) {
        const id = String(raw.taskId || '').toLowerCase();
        const d = String(raw.taskDesc || raw.taskName || '').trim().toLowerCase();
        return id === 'break' || id.startsWith('break-') || raw.isBreak === true || raw.type === 'break' ||
            /^(lunch|tea|coffee|short)?\s*break$/.test(d) || d === 'on break';
    }

    function isExplicitAggregate(raw) {
        const tags = [raw.entryType, raw.source, raw.type, raw.kind, raw.logType].map(v => String(v || '').toLowerCase());
        return raw.isAggregate === true || raw.aggregate === true || raw.historical === true || raw.isHistorical === true ||
            tags.some(t => t.includes('aggregate') || t.includes('historical') || t === 'monthly');
    }

    // ─────────────────────────────────────────────────────────────
    // Period
    // ─────────────────────────────────────────────────────────────

    function resolvePeriod(p, now) {
        now = now || Date.now();
        const today = new Date(now);
        let from, to, label;
        const mode = (p && p.mode) || 'current_month';
        if (mode === 'prev_month') {
            from = new Date(today.getFullYear(), today.getMonth() - 1, 1);
            to = new Date(today.getFullYear(), today.getMonth(), 0);
        } else if (mode === 'month' && p.month) {
            const [y, m] = String(p.month).split('-').map(Number);
            from = new Date(y, m - 1, 1);
            to = new Date(y, m, 0);
        } else if (mode === 'custom' && p.from && p.to) {
            from = parseDateStr(p.from);
            to = parseDateStr(p.to);
            if (from > to) { const x = from; from = to; to = x; }
        } else {
            from = new Date(today.getFullYear(), today.getMonth(), 1);
            to = new Date(today.getFullYear(), today.getMonth() + 1, 0);
        }
        if (!from || !to || !Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime())) throw new Error("Invalid report period");
        const fromTs = new Date(from.getFullYear(), from.getMonth(), from.getDate()).getTime();
        const toTs = new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59, 999).getTime();
        const isFullMonth = from.getDate() === 1 && to.getDate() === new Date(to.getFullYear(), to.getMonth() + 1, 0).getDate() &&
            from.getMonth() === to.getMonth() && from.getFullYear() === to.getFullYear();
        label = isFullMonth
            ? from.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
            : `${localDateStr(fromTs)} to ${localDateStr(toTs)}`;
        // Capacity is measured up to today for in-progress periods.
        const endOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999).getTime();
        const capacityToTs = Math.min(toTs, endOfToday);
        return {
            mode, fromTs, toTs, label, isFullMonth,
            fromStr: localDateStr(fromTs), toStr: localDateStr(toTs),
            capacityToTs, capacityToStr: capacityToTs >= fromTs ? localDateStr(capacityToTs) : null,
            inProgress: toTs > endOfToday && fromTs <= endOfToday
        };
    }

    // ─────────────────────────────────────────────────────────────
    // Permissions
    // ─────────────────────────────────────────────────────────────

    /**
     * Returns { level, emails } where emails === null means "all employees".
     * Admin/Owner → all. Manager → all. Team Lead → self + direct reports
     * (from the leave approval chains). Everyone else → self only.
     */
    function resolveScope(viewer, ctx) {
        const email = normEmail(viewer && viewer.email);
        if (!email) return { level: 'none', emails: new Set() };
        // Do not elevate a caller merely because they supply a privileged role string.
        const profile = [...(ctx.staff || []), ...(ctx.users || [])].find(u => u && normEmail(u.email) === email);
        const role = String(profile && (profile.role || profile.designation) || '').trim().toLowerCase();
        const adminEmails = (ctx.adminEmails || []).map(normEmail);
        const managerEmails = (ctx.managerEmails || []).map(normEmail);

        if (adminEmails.includes(email) || ADMIN_ROLES.some(r => role === r)) return { level: 'admin', emails: null };
        if (managerEmails.includes(email) || role === 'manager') return { level: 'manager', emails: null };

        const chains = ctx.approvalChains || {};
        const reports = Object.entries(chains)
            .filter(([, approvers]) => Array.isArray(approvers) && approvers.some(a => normEmail(a) === email))
            .map(([emp]) => normEmail(emp));
        if (reports.length > 0 || /\blead\b/.test(role)) {
            return { level: 'lead', emails: new Set([email, ...reports]) };
        }
        return { level: 'employee', emails: new Set([email]) };
    }

    function inScope(scope, email) {
        if (!scope) return false;
        if (scope.emails === null) return true;
        return scope.emails.has(normEmail(email));
    }

    // Both reporting views use the same application-level role policy.
    function browserScopeContext() {
        const email = window.currentUser && window.currentUser.email;
        return {
            staff: window.USERS || [],
            users: Array.from(window.allUsersMap?.values?.() || []),
            adminEmails: [...(window.ADMIN_EMAILS || []), ...(email && typeof window.isAdmin === 'function' && window.isAdmin() ? [email] : [])],
            managerEmails: [...(window.MANAGER_EMAILS || []), ...(email && typeof window.isManager === 'function' && window.isManager() ? [email] : [])],
            approvalChains: window.LEAVE_APPROVAL_CHAINS || {}
        };
    }

    // ─────────────────────────────────────────────────────────────
    // Employees directory
    // ─────────────────────────────────────────────────────────────

    // A "name" that is really an email or email prefix (e.g. "anithavilpower") is not a display name.
    function isEmailLikeName(name, email) {
        const n = String(name || '').trim().toLowerCase();
        if (!n) return true;
        if (n.includes('@')) return true;
        const prefix = String(email || '').split('@')[0].toLowerCase();
        return n === prefix || n.replace(/[^a-z0-9]/g, '') === prefix.replace(/[^a-z0-9]/g, '');
    }

    // Readable fallback when no real name exists: "anithavilpower@gmail.com" → "Anithavilpower".
    function nameFromEmail(email) {
        const p = String(email || '').split('@')[0].replace(/[._-]+/g, ' ').trim();
        return p ? p.replace(/\b\w/g, c => c.toUpperCase()) : email;
    }

    /**
     * Display names, by trust: staff catalogue (rank 3) > login profile (2) > name saved on
     * a time log (1). A lower-ranked source never overrides a higher one, and email-like
     * names are only used when nothing better exists.
     */
    function buildDirectory(ctx) {
        const map = new Map();
        const add = (email, name, role, rank, fromCatalog) => {
            const e = normEmail(email);
            if (!e || e.startsWith('name:')) return;
            const nm = String(name || '').trim();
            const usable = nm && !isEmailLikeName(nm, e);
            const cur = map.get(e);
            if (!cur) {
                map.set(e, { email: e, name: usable ? nm : '', nameRank: usable ? rank : 0, role: role || '', roleRank: role ? rank : 0, catalog: !!fromCatalog });
                return;
            }
            if (usable && rank > cur.nameRank) { cur.name = nm; cur.nameRank = rank; }
            if (role && rank > cur.roleRank) { cur.role = role; cur.roleRank = rank; }
            if (fromCatalog) cur.catalog = true;
        };
        (ctx.staff || []).forEach(u => add(u.email, u.name, u.role || u.designation, 3, true));
        (ctx.users || []).forEach(u => add(u.email, u.name, u.role || u.designation, 2, true));
        (ctx.timeLogs || []).forEach(l => add(l.userId || l.email, l.userName, '', 1, false));
        map.forEach(p => { if (!p.name) p.name = nameFromEmail(p.email); });
        return map;
    }

    // ─────────────────────────────────────────────────────────────
    // Time log normalisation
    // ─────────────────────────────────────────────────────────────

    let _normCache = null;

    function getNormalizedLogsCached(ctx, taskMap, dir, scope) {
        const logsArr = ctx.timeLogs || [];
        const tasksArr = ctx.tasks || [];
        const attArr = ctx.attendanceEvents || [];
        const staffArr = ctx.staff || [];
        const usersArr = ctx.users || [];
        const scopeKey = scope ? `${scope.level}:${scope.emails ? [...scope.emails].sort().join(',') : '*'}` : 'none';
        // Firebase/Jira may correct a record in place without changing array length or dates.
        // Source-content signature also captures client spelling and staff profile amendments.
        const sig = JSON.stringify([scopeKey, logsArr, tasksArr, attArr, staffArr, usersArr, ctx.qcReports || []]);

        if (_normCache &&
            _normCache.sig === sig &&
            _normCache.logsRef === logsArr &&
            _normCache.tasksRef === tasksArr &&
            _normCache.attRef === attArr &&
            _normCache.staffRef === staffArr &&
            _normCache.usersRef === usersArr) {
            return _normCache.result;
        }
        const result = normalizeLogs(ctx, taskMap, dir, scope);
        _normCache = {
            sig,
            logsRef: logsArr,
            tasksRef: tasksArr,
            attRef: attArr,
            staffRef: staffArr,
            usersRef: usersArr,
            result
        };
        return result;
    }

    function normalizeLogs(ctx, taskMap, dir, scope) {
        const out = [];
        const seen = new Map();
        let breaksExcluded = 0;
        let undated = 0;

        (ctx.timeLogs || []).forEach((raw, idx) => {
            if (!raw || typeof raw !== 'object') return;
            const email = normEmail(raw.userId || raw.email || raw.userEmail);
            if (!email) return;
            if (scope && !inScope(scope, email)) return;
            if (isBreakLog(raw)) { breaksExcluded++; return; }

            let start = toTs(raw.startTime || raw.startedAt);
            let end = toTs(raw.endTime || raw.completedAt);
            let dur = num(raw.durationSeconds);
            if (dur === null && num(raw.duration) !== null) {
                const d = num(raw.duration);
                dur = d > 86400 ? d / 1000 : d;
            }
            if (dur === null && start && end && end > start) dur = (end - start) / 1000;
            if (dur === null && num(raw.hours) !== null) dur = num(raw.hours) * HOUR;
            dur = Math.max(0, Math.floor(dur || 0));
            if (start && end && end > start) dur = Math.min(dur, Math.floor((end - start) / 1000));
            if (dur === 0) return;

            const aggregate = isExplicitAggregate(raw) || (!start && !end);
            if (!aggregate && !start && end) start = end - dur * 1000;
            if (!aggregate && start && (!end || end <= start)) end = start + dur * 1000;
            const dateTs = start || end || toTs(raw.date) || toTs(raw.timestamp) ||
                (raw.month ? toTs(`${raw.month}-01`) : 0);
            if (!dateTs) { undated++; return; }

            const key = `${email}|${raw.id || `${String(raw.taskId || raw.taskDesc || '').trim().toLowerCase()}_${start || dateTs}`}`;

            const taskId = String(raw.taskId || '').trim();
            const task = taskId ? taskMap.get(taskId.toLowerCase()) : null;
            const desc = String(raw.taskDesc || raw.taskName || raw.taskTitle || raw.title || (task && (task.desc || task.summary)) || '').trim();
            const client = cleanClient(raw.client || raw.clientName || (task && task.client));
            const category = raw.isQc === true || String(raw.type || '').toLowerCase() === 'qc' ? 'QC Review' : deriveCategory(desc, { ...task, id: taskId || (task && task.id), category: raw.workCategory || raw.category || raw.activity || task?.category });
            const person = dir.get(email);

            const row = {
                idx,
                revisionTs: toTs(raw.updatedAt || raw.modifiedAt),
                id: String(raw.id || key),
                email,
                employee: (person && person.name) || raw.userName || email,
                dateTs,
                date: localDateStr(dateTs),
                start: aggregate ? 0 : start,
                end: aggregate ? 0 : end,
                rawSeconds: dur,
                seconds: dur,
                taskId: taskId || '—',
                source: isInternalTaskObj(task, taskId) ? 'Internal' : 'Jira',
                client,
                category,
                workType: deriveWorkType(client, category),
                description: desc || 'Untitled task',
                entryType: aggregate ? AGGREGATE_LABEL : 'Session',
                remarks: aggregate ? AGGREGATE_LABEL + ' (no start/end recorded)' : ''
            };
            // Prefer an explicitly newer revision, then the longest recorded duration.
            // A stable tie break makes overlapping/duplicate imports independent of fetch order.
            const previous = seen.get(key);
            const rank = r => [r.revisionTs, r.rawSeconds, r.end, r.start];
            const a = rank(row), b = previous ? rank(previous) : [];
            const firstDiff = a.findIndex((v, i) => v !== b[i]);
            const tie = r => [r.taskId, r.client, r.category, r.description, r.entryType].join('\u0001');
            if (!previous || (firstDiff >= 0 ? a[firstDiff] > b[firstDiff] : tie(row) < tie(previous))) seen.set(key, row);
        });
        out.push(...seen.values());

        // Build earliest check-in map & merged disjoint break intervals per user BEFORE overlap sweep
        const checkInByDate = {};
        const rawBreaksByUser = {};
        (ctx.attendanceEvents || []).forEach(e => {
            if (!e) return;
            const em = normEmail(e.userId || e.email);
            if (!em) return;
            if (scope && !inScope(scope, em)) return;
            const ts = toTs(e.timestamp);
            if (e.type === 'check_in' && ts) {
                const d = localDateStr(ts);
                const k = `${em}|${d}`;
                if (!checkInByDate[k] || ts < checkInByDate[k]) checkInByDate[k] = ts;
            } else if (e.type === 'break_end' && e.duration && ts) {
                const bDur = Math.floor(Number(e.duration) / 1000);
                const bStart = ts - bDur * 1000;
                if (bStart > 0 && ts > bStart) {
                    (rawBreaksByUser[em] = rawBreaksByUser[em] || []).push({ start: bStart, end: ts });
                }
            }
        });

        const mergedBreaksByUser = {};
        Object.keys(rawBreaksByUser).forEach(em => {
            const sorted = rawBreaksByUser[em].sort((a, b) => a.start - b.start);
            const merged = [];
            sorted.forEach(b => {
                if (!merged.length || b.start >= merged[merged.length - 1].end) {
                    merged.push({ start: b.start, end: b.end });
                } else {
                    merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, b.end);
                }
            });
            mergedBreaksByUser[em] = merged;
        });

        // Remove accidental ghost sessions and clamp sessions to first check-in BEFORE overlap trimming
        const filteredOut = [];
        out.forEach(l => {
            if (l.entryType === 'Session' && l.start) {
                const d = localDateStr(l.start);
                const chk = checkInByDate[`${l.email}|${d}`];
                if (chk) {
                    const startH = new Date(l.start).getHours();
                    const chkH = new Date(chk).getHours();
                    if (chkH >= 8 && startH <= 6) return; // Ghost overnight session
                    const origEnd = l.end && l.end > l.start ? l.end : l.start + l.rawSeconds * 1000;
                    if (l.start < chk) {
                        if (origEnd <= chk) return; // Entirely prior to check-in
                        l.start = chk;
                        l.end = origEnd;
                        l.dateTs = chk;
                        l.date = localDateStr(chk);
                        const clampedSec = Math.floor((origEnd - chk) / 1000);
                        l.rawSeconds = Math.min(l.rawSeconds, clampedSec);
                        l.seconds = Math.min(l.seconds, clampedSec);
                        l.remarks = l.remarks ? `${l.remarks} | Clamped to check-in` : 'Clamped to check-in';
                    }
                }
            }
            filteredOut.push(l);
        });
        out.length = 0;
        filteredOut.forEach(l => out.push(l));

        // Remove overlap between sessions AND deduct disjoint break overlaps only from non-overlapping slices
        const byUser = {};
        out.filter(l => l.entryType === 'Session' && l.start).forEach(l => (byUser[l.email] = byUser[l.email] || []).push(l));
        let overlapSecondsRemoved = 0;
        Object.values(byUser).forEach(list => {
            list.sort((a, b) => a.start - b.start || a.end - b.end || a.id.localeCompare(b.id));
            let cursor = 0;
            list.forEach(l => {
                const end = l.end && l.end > l.start ? l.end : l.start + l.rawSeconds * 1000;
                const effStart = cursor ? Math.max(l.start, cursor) : l.start;
                cursor = Math.max(cursor, end);
                l.effectiveStart = Math.min(end, effStart);
                l.effectiveEnd = end;
                l.breakIntervals = (mergedBreaksByUser[l.email] || []).filter(b => b.end > effStart && b.start < end);
                // Recorded duration can already exclude holds/breaks. Cap by the available
                // non-overlapping, non-break interval instead of subtracting the same time twice.
                const availableBeforeBreaks = Math.max(0, Math.floor((end - l.effectiveStart) / 1000));
                const afterOverlap = Math.min(l.seconds, availableBeforeBreaks);
                const overlapCut = l.seconds - afterOverlap;
                if (overlapCut > 0) {
                    overlapSecondsRemoved += overlapCut;
                    l.remarks += `${l.remarks ? ' | ' : ''}Overlaps another session - ${Math.round(overlapCut / 60)}m not double-counted`;
                }
                const breakMs = l.breakIntervals.reduce((sum, b) => sum + Math.max(0, Math.min(end, b.end) - Math.max(l.effectiveStart, b.start)), 0);
                const availableSec = Math.max(0, Math.floor((end - l.effectiveStart - breakMs) / 1000));
                l.seconds = Math.min(afterOverlap, availableSec);
                const breakCut = afterOverlap - l.seconds;
                if (breakCut > 0) l.remarks += `${l.remarks ? ' | ' : ''}Break (${Math.round(breakCut / 60)}m) deducted`;

            });
        });

        return { logs: out, breaksExcluded, undated, overlapSecondsRemoved };
    }

    // A session crossing midnight/month boundaries contributes only its in-range
    // portion. Partition using cumulative rounding so adjacent periods reconcile.
    function entriesForPeriod(logs, fromTs, toTs) {
        const result = [];
        const limit = toTs + 1;
        for (const l of logs) {
            if (l.entryType !== 'Session' || !l.start) {
                if (l.dateTs >= fromTs && l.dateTs <= toTs) result.push(l);
                continue;
            }
            const start = l.effectiveStart ?? l.start;
            const end = l.effectiveEnd ?? (l.end || l.start + l.rawSeconds * 1000);
            const a = Math.max(start, fromTs), b = Math.min(end, limit);
            if (b <= a) continue;
            const seconds = secondsInInterval(l, a, b);
            result.push({ ...l, allocatedSeconds: l.allocatedSeconds ?? l.seconds, start: a, end: b, dateTs: a, date: localDateStr(a), seconds, remarks: l.remarks + (a !== start || b !== end ? ' | Clipped to report period' : '') });
        }
        return result;
    }

    function secondsInInterval(l, a, b) {
        const start = l.effectiveStart ?? l.start;
        const end = l.effectiveEnd ?? l.end;
        const activeUntil = t => Math.max(0, Math.min(end, t) - start - (l.breakIntervals || []).reduce((sum, br) => sum + Math.max(0, Math.min(t, end, br.end) - Math.max(start, br.start)), 0));
        const totalActive = activeUntil(end);
        const allocated = l.allocatedSeconds ?? l.seconds;
        return totalActive > 0 ? Math.floor(allocated * activeUntil(b) / totalActive) - Math.floor(allocated * activeUntil(a) / totalActive) : 0;
    }

    function dailyWorkSlices(entries) {
        const slices = [];
        entries.forEach(l => {
            if (l.entryType !== 'Session' || !l.start || !l.end) {
                slices.push({ ...l, aggregateSeconds: l.seconds });
                return;
            }
            for (let a = l.start; a < l.end;) {
                const next = new Date(a);
                next.setHours(24, 0, 0, 0);
                const b = Math.min(l.end, next.getTime());
                slices.push({ ...l, dateTs: a, date: localDateStr(a), start: a, end: b, seconds: secondsInInterval(l, a, b), aggregateSeconds: 0, firstSlice: a === l.start });
                a = b;
            }
        });
        return slices;
    }

    const contributionKey = (email, id) => `${normEmail(email)}|${String(id || '-').trim().toLowerCase()}`;
    function buildTaskDetails(performance, entries) {
        const rows = new Map();
        performance.forEach(p => p.taskRows.forEach(t => {
            const key = contributionKey(p.email, t.id || t.taskId);
            rows.set(key, { ...t, id: t.id || t.taskId, reportKey: key, reportEmployeeEmail: p.email, reportEmployee: p.employee, reportClient: cleanClient(t.client), reportCounted: true, reportSeconds: 0, reportSessions: 0, reportEntries: [] });
        }));
        entries.forEach(l => {
            const key = contributionKey(l.email, l.taskId);
            if (!rows.has(key)) rows.set(key, { id: l.taskId, desc: l.description, client: l.client, status: 'Not counted as assigned', reportKey: key, reportEmployeeEmail: l.email, reportEmployee: l.employee, reportClient: l.client, reportInternal: l.source === 'Internal', reportCounted: false, reportCompleted: false, reportReworkCount: 0, reportSeconds: 0, reportSessions: 0, reportEntries: [] });
            const row = rows.get(key);
            row.reportSeconds += l.seconds;
            row.reportSessions += l.entryType === 'Session' ? 1 : 0;
            row.reportEntries.push(l);
        });
        return [...rows.values()];
    }

    function buildClientDetails(taskDetails) {
        const clients = new Map();
        const get = name => {
            if (!clients.has(name)) clients.set(name, { name, totalSeconds: 0, sessionsCount: 0, aggregateCount: 0, assignedCount: 0, completedCount: 0, tasks: [] });
            return clients.get(name);
        };
        taskDetails.forEach(t => {
            const parts = new Map();
            if (t.reportCounted) parts.set(t.reportClient, { seconds: 0, sessions: 0, aggregate: 0 });
            t.reportEntries.forEach(l => {
                if (!parts.has(l.client)) parts.set(l.client, { seconds: 0, sessions: 0, aggregate: 0 });
                const p = parts.get(l.client);
                p.seconds += l.seconds;
                p.sessions += l.entryType === 'Session' ? 1 : 0;
                p.aggregate += l.entryType === 'Session' ? 0 : 1;
            });
            parts.forEach((p, name) => {
                const c = get(name);
                const counted = t.reportCounted && name === t.reportClient;
                c.totalSeconds += p.seconds; c.sessionsCount += p.sessions; c.aggregateCount += p.aggregate;
                c.assignedCount += counted ? 1 : 0;
                c.completedCount += counted && t.reportCompleted ? 1 : 0;
                c.tasks.push({ reportKey: t.reportKey, workingTimeSec: p.seconds, workSessionsCount: p.sessions, isCompleted: counted && t.reportCompleted, reportCounted: counted });
            });
        });
        return [...clients.values()].sort((a,b) => b.totalSeconds - a.totalSeconds || a.name.localeCompare(b.name));
    }

    function normalizePeriodEntries(ctx, fromTs, toTs) {
        const taskMap = new Map((ctx.tasks || []).filter(t => t && (t.id || t.taskId)).map(t => [String(t.id || t.taskId).trim().toLowerCase(), t]));
        return entriesForPeriod(normalizeLogs(ctx, taskMap, buildDirectory(ctx)).logs, fromTs, toTs);
    }

    // ─────────────────────────────────────────────────────────────
    // Attendance, leave & capacity
    // ─────────────────────────────────────────────────────────────

    function workingDaysBetween(fromTs, toTs, settings, holidayDates) {
        const days = [];
        if (!toTs || toTs < fromTs) return days;
        const d = new Date(fromTs);
        d.setHours(0, 0, 0, 0);
        let safety = 0;
        while (d.getTime() <= toTs && safety++ < 4000) {
            const ds = localDateStr(d.getTime());
            if (settings.workWeek.includes(d.getDay()) && !(holidayDates && holidayDates.has(ds))) {
                days.push(ds);
            }
            d.setDate(d.getDate() + 1);
        }
        return days;
    }

    function sundaysBetween(fromTs, toTs) {
        const sundays = [];
        if (!toTs || toTs < fromTs) return sundays;
        const d = new Date(fromTs);
        d.setHours(0, 0, 0, 0);
        let safety = 0;
        while (d.getTime() <= toTs && safety++ < 4000) {
            if (d.getDay() === 0) sundays.push(localDateStr(d.getTime()));
            d.setDate(d.getDate() + 1);
        }
        return sundays;
    }

    function officialHolidayIndex(officialLeaves, fromTs, toTs, settings) {
        const dates = new Set();
        const byDate = new Map();
        const records = [];
        const workWeek = (settings && settings.workWeek) || DEFAULT_SETTINGS.workWeek;
        const fromStr = fromTs ? localDateStr(fromTs) : '';
        const toStr = toTs ? localDateStr(toTs) : '';

        (officialLeaves || []).forEach(h => {
            if (!h) return;
            const startStr = String(h.date || h.fromDate || '').slice(0, 10);
            const endStr = String(h.endDate || h.toDate || startStr).slice(0, 10);
            const start = parseDateStr(startStr);
            const end = parseDateStr(endStr) || start;
            if (!start || start > end) return;

            let overlaps = false;
            let workingDaysAffected = 0;
            const d = new Date(start);
            let safety = 0;
            while (d <= end && safety++ < 400) {
                const ds = localDateStr(d.getTime());
                const inRange = (!fromStr || ds >= fromStr) && (!toStr || ds <= toStr);
                if (inRange) {
                    overlaps = true;
                    dates.add(ds);
                    if (workWeek.includes(d.getDay())) workingDaysAffected++;
                    const list = byDate.get(ds) || [];
                    list.push(h);
                    byDate.set(ds, list);
                }
                d.setDate(d.getDate() + 1);
            }
            if (overlaps) {
                records.push({
                    key: h.key || h.id || `${startStr}_${String(h.title || '').slice(0, 16)}`,
                    title: String(h.title || h.name || 'Official Leave').trim(),
                    date: startStr,
                    endDate: endStr,
                    notes: String(h.notes || h.reason || '').trim(),
                    workingDaysAffected
                });
            }
        });
        records.sort((a, b) => a.date.localeCompare(b.date));
        return { dates, byDate, records };
    }

    function leaveIndex(requests) {
        // email → { leave: Map(date → fraction), saturdayOff: Set(date), entries: Array }
        const idx = {};
        (requests || []).forEach(r => {
            if (!r) return;
            const status = String(r.status || '').trim().toLowerCase().trim();
            if (status !== 'approved') return;
            const email = normEmail(r.userId || r.userEmail || r.email);
            if (!email) return;
            const slot = idx[email] = idx[email] || { leave: new Map(), saturdayOff: new Set(), entries: [] };
            if (r.type === 'saturday' && r.date) {
                const ds = String(r.date).slice(0, 10);
                slot.saturdayOff.add(ds);
                slot.entries.push({
                    key: r.key || r.id || '',
                    email,
                    type: 'saturday',
                    leaveType: 'Saturday Off',
                    fromDate: ds,
                    toDate: ds,
                    durationLabel: 'Weekoff',
                    days: 1,
                    status,
                    reason: String(r.reason || 'Saturday Weekoff').trim()
                });
            } else if (r.type === 'leave' && r.fromDate) {
                const from = parseDateStr(r.fromDate);
                const to = parseDateStr(r.toDate || r.fromDate) || from;
                if (!from) return;
                const half = Number(r.leaveDays) === 0.5 || /half/.test(String(r.leaveDuration || r.leaveDurationLabel || '').toLowerCase());
                const fromStr = localDateStr(from.getTime());
                const toStr = localDateStr(to.getTime());
                const d = new Date(from);
                let safety = 0;
                while (d <= to && safety++ < 400) {
                    const ds = localDateStr(d.getTime());
                    slot.leave.set(ds, Math.max(slot.leave.get(ds) || 0, half ? 0.5 : 1));
                    d.setDate(d.getDate() + 1);
                }
                slot.entries.push({
                    key: r.key || r.id || '',
                    email,
                    type: 'leave',
                    leaveType: String(r.leaveType || 'Leave').trim(),
                    fromDate: fromStr,
                    toDate: toStr,
                    durationLabel: String(r.leaveDurationLabel || (half ? 'Half Day' : 'Full Day')).trim(),
                    days: half ? 0.5 : Math.max(1, Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1),
                    status,
                    reason: String(r.reason || '').trim()
                });
            }
        });
        return idx;
    }

    function buildAttendance(ctx, emails, period, settings, nowTs) {
        const todayStr = localDateStr(nowTs);
        const days = {}; // email → date → rec
        (ctx.attendanceEvents || []).forEach(e => {
            if (!e) return;
            const email = normEmail(e.userId || e.email);
            if (!emails.has(email)) return;
            const ts = toTs(e.timestamp);
            if (!ts || ts > nowTs) return;
            const parsedDate = e.date ? parseDateStr(e.date) : null;
            const date = parsedDate ? localDateStr(parsedDate.getTime()) : localDateStr(ts);
            const dTs = toTs(date);
            if (dTs < period.fromTs || dTs > period.toTs) return;
            const u = days[email] = days[email] || {};
            const rec = u[date] = u[date] || { date, ins: [], outs: [], breakIntervals: [], rawBreakSec: 0 };
            if (e.type === 'check_in') rec.ins.push(ts);
            else if (e.type === 'check_out') rec.outs.push(ts);
            else if (e.type === 'break_end' && num(e.duration) > 0) {
                const durMs = Math.floor(num(e.duration));
                const bStart = ts - durMs;
                if (bStart > 0 && ts > bStart) {
                    rec.breakIntervals.push([bStart, ts]);
                } else {
                    rec.rawBreakSec += Math.floor(durMs / 1000);
                }
            }
        });

        const result = {};
        emails.forEach(email => {
            const recs = Object.values(days[email] || {});
            let present = 0, late = 0, breakSec = 0, workSec = 0, missingCheckout = 0;
            const daily = [];
            recs.forEach(r => {
                const intervals = mergeIntervals(r.breakIntervals);
                const dayBreakSec = intervals.reduce((sum, [s,e]) => sum + Math.floor((e-s)/1000), 0) + r.rawBreakSec;
                const firstIn = r.ins.length ? Math.min(...r.ins) : 0;
                const lastOut = r.outs.length ? Math.max(...r.outs) : 0;
                const hasCheckout = firstIn > 0 && lastOut > firstIn;
                const dayWorkSec = hasCheckout ? Math.max(0, Math.floor((lastOut - firstIn) / 1000) - dayBreakSec) : 0;
                const fin = new Date(firstIn);
                const isLate = !!firstIn && fin.getHours() * 60 + fin.getMinutes() > settings.lateAfterMinutes;
                daily.push({ email, date: r.date, firstIn, lastOut, breakSec: firstIn ? dayBreakSec : 0, workSec: dayWorkSec,
                    breaks: firstIn ? intervals : [], late: isLate, status: !firstIn ? 'Unverified check-in' : !hasCheckout ? (r.date === todayStr ? 'Checked in' : 'Missing check-out') : 'Present' });
                if (!firstIn) return;
                present++;
                if (isLate) late++;
                // Merge overlapping/duplicate break_end intervals on the same day so double-fired events aren't double-counted.
                breakSec += dayBreakSec;
                if (hasCheckout) {
                    workSec += dayWorkSec;
                } else if (r.date !== todayStr) {
                    missingCheckout++; // hours not counted – never assumed
                }
            });
            result[email] = { present, late, breakSec, workSec, missingCheckout, recordedDays: recs.length,
                presentDates: recs.filter(r => r.ins.length).map(r => r.date), daily };
        });
        return result;
    }

    // ─────────────────────────────────────────────────────────────
    // Tasks, QC, shoots
    // ─────────────────────────────────────────────────────────────

    function taskMatchesEmail(t, email) {
        // An explicit assignment takes precedence over legacy display-name aliases.
        const explicit = [t.assigneeEmail, t.userId, t.email].filter(v => typeof v === 'string' && v.includes('@'));
        if (explicit.length) return explicit.some(v => normEmail(v) === email);
        const E = engine();
        if (E && typeof E.matchesUser === 'function') {
            try { return E.matchesUser(t, email); } catch (e) { /* fall through */ }
        }
        return [t.assigneeEmail, t.userId, t.email].some(v => normEmail(v) === email);
    }

    function taskPasses(t, filters) {
        const id = t.id || t.taskId;
        const client = cleanClient(t.client);
        const source = isInternalTaskObj(t, id) ? 'Internal' : 'Jira';
        const category = deriveCategory(t.desc || t.summary || t.title, t);
        if (filters.client !== 'all' && client !== filters.client) return false;
        if (filters.source !== 'all' && source !== filters.source) return false;
        if (filters.category !== 'all' && category !== filters.category) return false;
        return true;
    }

    function buildSpaceKeyMonthMap(ctx) {
        const list = (Array.isArray(ctx.jiraProjectMappings) && ctx.jiraProjectMappings.length)
            ? ctx.jiraProjectMappings
            : ((typeof window !== 'undefined' && Array.isArray(window.jiraProjectMappings)) ? window.jiraProjectMappings : []);
        const map = new Map();
        list.forEach(m => {
            if (!m || !m.projectKey) return;
            const k = String(m.projectKey).toUpperCase().trim();
            map.set(k, {
                month: Number(m.month),
                year: (m.year && m.year !== 'all') ? Number(m.year) : null
            });
        });
        if (!map.has('OCT')) map.set('OCT', { month: 10, year: 2026 });
        if (!map.has('NOV')) map.set('NOV', { month: 11, year: 2026 });
        if (!map.has('DEC')) map.set('DEC', { month: 12, year: 2026 });
        return map;
    }

    function deriveTaskCreatedTs(t) {
        let cTs = toTs(t.createdAt || t.created);
        if (!cTs && typeof t.id === 'string' && /^M-\d{12,14}$/i.test(t.id.trim())) {
            const rawMs = parseInt(t.id.trim().slice(2), 10);
            if (!isNaN(rawMs) && rawMs > 1600000000000 && rawMs < 2500000000000) cTs = rawMs;
        }
        return cTs;
    }

    function auditTasks(ctx, email, period, filters, nowTs, qcMeta, empLogs, taskMap) {
        const E = engine();
        // Pipeline statuses such as "Shoot Completed" / "Post Completed" / "Approved" / "Analytics".
        const DONE_RE = /\b(completed?|done|posted|published|analytics|resolved|closed|approved|client approved|client sent|post done)\b/i;
        const isDone = s => (E && E.isCompletedStatus(s)) || DONE_RE.test(String(s || ''));
        const isProg = s => E ? E.isInProgressStatus(s) : /progress|working/i.test(String(s || ''));
        const isRework = s => E ? E.isReworkStatus(s) : /rework|revision|correction/i.test(String(s || ''));
        const isCancelled = s => /cancel/i.test(String(s || ''));

        const spaceKeyMap = buildSpaceKeyMonthMap(ctx);

        let repMonth = 0, repYear = 0;
        if (period.isFullMonth && period.fromStr) {
            const pStart = parseDateStr(period.fromStr);
            if (pStart) {
                repMonth = pStart.getMonth() + 1;
                repYear = pStart.getFullYear();
            }
        }

        // Index tasks worked on by this employee during the period (excluding aggregate rows).
        const loggedTaskIds = new Set();
        const logsByTaskId = new Map();
        (empLogs || []).forEach(l => {
            if (!l || l.entryType !== 'Session') return;
            const rawId = String(l.taskId || '').trim();
            if (!rawId || rawId === '—' || /^(general|undefined|null|break)$/i.test(rawId)) return;
            const key = rawId.toLowerCase();
            loggedTaskIds.add(key);
            if (!logsByTaskId.has(key)) logsByTaskId.set(key, l);
        });

        // Candidate task pool:
        // 1. All tasks (including sub-tasks with parentId!) assigned to or matching `email`.
        // 2. Tasks from `empLogs` not already in pool (either unassigned/missing from ctx.tasks).
        const byId = new Map();
        (ctx.tasks || []).forEach(t => {
            if (!t || isCancelled(t.status)) return;
            if (!taskMatchesEmail(t, email) || !taskPasses(t, filters)) return;
            const tidKey = String(t.id || t.taskId || '').trim().toLowerCase();
            if (tidKey && !byId.has(tidKey)) byId.set(tidKey, t);
        });

        logsByTaskId.forEach((l, tidKey) => {
            if (byId.has(tidKey)) return;
            const existing = taskMap ? taskMap.get(tidKey) : null;
            if (existing) {
                // Work performed by this employee belongs in their report, even on a shared task.
                if (!isCancelled(existing.status) && taskPasses(existing, filters)) {
                    byId.set(tidKey, existing);
                }
                return;
            }
            const syn = {
                id: l.taskId,
                desc: l.description || l.taskId,
                client: l.client,
                status: 'Status unknown',
                assigneeEmail: email,
                manual: l.source === 'Internal',
                taskType: l.source === 'Internal' ? 'internal' : 'jira',
                createdAt: l.dateTs,
                isSyntheticFromLog: true
            };
            if (taskPasses(syn, filters)) byId.set(tidKey, syn);
        });

        const res = {
            assigned: 0,
            jiraAssigned: 0,
            internalAssigned: 0,
            completed: 0,
            onTimeCompleted: 0,
            deliveryEligible: 0,
            pending: 0,
            inProgress: 0,
            overdue: 0,
            rework: 0,
            reworkLoops: 0,
            deliveryScore: null,
            taskRows: []
        };

        const inRange = v => v >= period.fromTs && v <= period.toTs;
        const asOfStr = period.toTs < nowTs ? localDateStr(period.toTs) : localDateStr(nowTs);

        byId.forEach((t, tidKey) => {
            const created = deriveTaskCreatedTs(t);
            const updated = toTs(t.updatedAt || t.updated);
            const completed = toTs(t.resolutiondate || t.completedAt || t.lastCompletedDate);
            const rawDue = t.duedate || t.dueDate;
            const dueValue = toTs(rawDue);
            const dueStr = dueValue ? localDateStr(dueValue) : '';
            const due = toTs(dueStr);
            const post = toTs(t.postDate);
            const touches = inRange(created) || inRange(updated) || inRange(completed) || inRange(due) || inRange(post);
            const hasLogs = loggedTaskIds.has(tidKey);
            const done = isDone(t.status) && (!completed || completed <= Math.min(period.toTs, nowTs));
            const internal = isInternalTaskObj(t, t.id || t.taskId);

            // Space-key check for Jira tasks in full-month reports (prevents NOV/OCT/DEC cross-month leakage).
            const tIdUpper = String(t.id || t.taskId || '').toUpperCase().trim();
            const dashIdx = tIdUpper.indexOf('-');
            const pKey = t.project ? String(t.project).toUpperCase().trim() : (dashIdx > 0 ? tIdUpper.slice(0, dashIdx) : '');
            const spaceEntry = (!internal && pKey) ? spaceKeyMap.get(pKey) : null;
            const isMappedOtherMonth = !!(period.isFullMonth && spaceEntry && (
                spaceEntry.month !== repMonth || (spaceEntry.year !== null && spaceEntry.year !== repYear)
            ));
            const isMappedThisMonth = !!(period.isFullMonth && spaceEntry && !isMappedOtherMonth);

            if (!hasLogs && isMappedOtherMonth) return;

            if (done) {
                if (!period.isFullMonth) {
                    const when = completed || updated || due || post;
                    if (!hasLogs && !(when ? inRange(when) : touches)) return;
                } else if (isMappedThisMonth) {
                    if (created && created > period.toTs && !hasLogs) return;
                    if (completed && completed < period.fromTs && !hasLogs) return;
                } else if (internal) {
                    const when = completed || updated || due;
                    if (!hasLogs && !(when ? inRange(when) : touches)) return;
                } else {
                    const when = completed || updated || due || post;
                    if (!hasLogs && !(when ? inRange(when) : touches)) return;
                }
                res.completed++;
                res.assigned++;
                if (internal) res.internalAssigned++; else res.jiraAssigned++;
                const compTs = completed;
                if (due > 0 && compTs > 0) {
                    res.deliveryEligible++;
                    if (compTs <= (due + DAY_MS - 1)) res.onTimeCompleted++;
                }
            } else {
                if (created && created > period.toTs) return;
                if (!period.isFullMonth && !hasLogs && !touches) return;
                if (period.isFullMonth && internal && !hasLogs && !touches && due && due > period.toTs) return;
                res.assigned++;
                if (internal) res.internalAssigned++; else res.jiraAssigned++;
                res.pending++;
                if (isProg(t.status)) res.inProgress++;
                if (due && dueStr < asOfStr) res.overdue++;
            }

            const qcPeriodRounds = qcMeta?.periodFailsByContribution?.[contributionKey(email, tidKey)] || 0;
            const qcTotalRounds = qcMeta?.failsByContribution?.[contributionKey(email, tidKey)] || 0;
            if (isRework(t.status) || (Number(t.reworkCount) > 0 && touches) || qcPeriodRounds > 0) {
                res.rework++;
                res.reworkLoops += Math.max(1, Number(t.reworkCount) || qcTotalRounds || 1);
            }
            res.taskRows.push({ ...t, reportCompleted: done, reportInternal: internal,
                reportStatus: !done && isDone(t.status) ? 'Not completed as of report date' : t.status,
                reportInProgress: !done && isProg(t.status), reportOverdue: !done && !!due && dueStr < asOfStr,
                reportDeliveryEligible: done && due > 0 && completed > 0,
                reportOnTime: done && due > 0 && completed > 0 && completed <= due + DAY_MS - 1,
                reportReworkCount: isRework(t.status) || (Number(t.reworkCount) > 0 && touches) || qcPeriodRounds > 0 ? Math.max(1, Number(t.reworkCount) || qcTotalRounds || 1) : 0 });
        });

        res.deliveryScore = res.deliveryEligible > 0 ? Math.round((res.onTimeCompleted / res.deliveryEligible) * 100) : null;
        return res;
    }

    function extractQcMistakeList(rawMistakes) {
        let items = [];
        if (Array.isArray(rawMistakes)) {
            items = rawMistakes;
        } else if (rawMistakes && typeof rawMistakes === 'object') {
            items = Object.values(rawMistakes);
        } else if (typeof rawMistakes === 'string' && rawMistakes.trim()) {
            items = rawMistakes.split(',');
        }
        return items
            .map(v => String(v || '').trim())
            .filter(Boolean)
            .map(item => {
                const pipeIdx = item.indexOf('|');
                if (pipeIdx === -1) return item;
                const cat = item.slice(0, pipeIdx).trim();
                const label = item.slice(pipeIdx + 1).trim();
                return cat && label ? `${cat}: ${label}` : (label || cat);
            });
    }

    function buildQc(ctx, scope, filters, period, taskMap, dir) {
        const dedup = new Map();
        (ctx.qcReports || []).filter(Boolean).forEach((r, i) => {
            const row = { ...r, _ts: toTs(r.timestamp || r.date || r.createdAt) };
            const key = r.id || r.key ? String(r.id || r.key) : `anonymous:${i}`;
            if (!dedup.has(key) || row._ts > dedup.get(key)._ts) dedup.set(key, row);
        });
        const all = [...dedup.values()].filter(r => r._ts > 0 && r._ts <= period.toTs);
        // Rework rounds are counted across all history, then reported for in-period reviews.
        const failsByTask = Object.create(null);
        const failsByContribution = Object.create(null);
        all.slice().sort((a, b) => a._ts - b._ts).forEach(r => {
            const tid = String(r.taskId || r.id || '').trim().toLowerCase();
            if (String(r.status || '').trim().toLowerCase() === 'rework') {
                failsByTask[tid] = (failsByTask[tid] || 0) + 1;
                const creator = normEmail(r.assigneeEmail || taskMap.get(tid)?.assigneeEmail);
                if (creator) { const key = contributionKey(creator, tid); failsByContribution[key] = (failsByContribution[key] || 0) + 1; }
            }
            r._roundsSoFar = failsByTask[tid] || 0;
        });
        const nameOf = e => (dir.get(e) && dir.get(e).name) || e;

        const rows = [];
        all.forEach(r => {
            if (r._ts < period.fromTs || r._ts > period.toTs) return;
            const creator = normEmail(r.assigneeEmail || taskMap.get(String(r.taskId || '').trim().toLowerCase())?.assigneeEmail);
            const reviewer = normEmail(r.qcEmail);
            if (!inScope(scope, creator) && !inScope(scope, reviewer)) return;
            if (filters.employee !== 'all' && creator !== filters.employee && reviewer !== filters.employee) return;
            const taskKey = String(r.taskId || '').trim().toLowerCase();
            const task = taskKey ? (taskMap.get(taskKey) || null) : null;
            const client = cleanClient(r.client || (task && task.client));
            const source = isInternalTaskObj(task, r.taskId) ? 'Internal' : 'Jira';
            const category = deriveCategory(r.taskDesc || (task && task.desc), task);
            if (filters.client !== 'all' && client !== filters.client) return;
            if (filters.source !== 'all' && source !== filters.source) return;
            if (filters.category !== 'all' && category !== filters.category) return;
            const status = String(r.status || '').trim().toLowerCase();
            const passed = status === 'approved' ? true : (status === 'rework' ? false : null);
            const reasons = extractQcMistakeList(r.mistakeItems || r.issues);
            const fallbackNote = [r.notes, r.reworkReason, r.reason, r.feedback, r.remarks, r.comment]
                .map(v => String(v || '').trim())
                .find(Boolean) || '';
            rows.push({
                id: r.id || r.key || '',
                creator: creator ? nameOf(creator) : (r.assignee || '—'),
                creatorEmail: creator,
                reviewer: reviewer ? nameOf(reviewer) : (r.qcUser || 'Not recorded'),
                reviewerEmail: reviewer,
                submissionId: r.taskId || r.id || '—',
                description: r.taskDesc || (task && task.desc) || '',
                client,
                dateTs: r._ts,
                date: localDateStr(r._ts),
                reviewStatus: r.status || 'Reviewed',
                result: passed === true ? 'Pass' : (passed === false ? 'Fail' : 'N/A'),
                mistakes: passed === false ? reasons : [],
                failureReason: passed === false ? (reasons.join('; ') || fallbackNote || 'Not recorded') : '',
                mistakes: passed === false ? reasons : [],
                reworkRounds: r._roundsSoFar,
                qcSeconds: Math.max(0, Math.floor(num(r.durationSeconds) || 0)),
                score: num(r.qcScore),
                rating: num(r.rating)
            });
        });
        rows.sort((a, b) => a.dateTs - b.dateTs);
        const passed = rows.filter(r => r.result === 'Pass').length;
        const failed = rows.filter(r => r.result === 'Fail').length;
        const periodFailsByTask = Object.create(null);
        const periodFailsByContribution = Object.create(null);
        rows.forEach(r => {
            if (r.result === 'Fail') {
                const tk = String(r.submissionId || '').trim().toLowerCase();
                if (tk && tk !== '-' && tk !== '—') {
                    periodFailsByTask[tk] = (periodFailsByTask[tk] || 0) + 1;
                    if (r.creatorEmail) { const key = contributionKey(r.creatorEmail, tk); periodFailsByContribution[key] = (periodFailsByContribution[key] || 0) + 1; }
                }
            }
        });
        return {
            rows,
            reviews: rows.length,
            passed,
            failed,
            passRate: (passed + failed) > 0 ? passed / (passed + failed) : null,
            qcSeconds: rows.reduce((s, r) => s + r.qcSeconds, 0),
            failsByTask, failsByContribution,
            periodFailsByTask, periodFailsByContribution
        };
    }

    function resolvePrevPeriod(period) {
        if (period.isFullMonth) {
            const pStart = parseDateStr(period.fromStr);
            const prevFrom = new Date(pStart.getFullYear(), pStart.getMonth() - 1, 1);
            const prevMonthEnd = new Date(pStart.getFullYear(), pStart.getMonth(), 0);
            // MTD compares the same elapsed calendar days, not a full prior month.
            const elapsedDay = period.inProgress && period.capacityToStr ? parseDateStr(period.capacityToStr).getDate() : prevMonthEnd.getDate();
            const prevTo = new Date(prevFrom.getFullYear(), prevFrom.getMonth(), Math.min(elapsedDay, prevMonthEnd.getDate()));
            const prevFromTs = new Date(prevFrom.getFullYear(), prevFrom.getMonth(), prevFrom.getDate()).getTime();
            const prevToTs = new Date(prevTo.getFullYear(), prevTo.getMonth(), prevTo.getDate(), 23, 59, 59, 999).getTime();
            return {
                mode: period.mode,
                isFullMonth: prevTo.getDate() === prevMonthEnd.getDate(),
                fromTs: prevFromTs,
                toTs: prevToTs,
                fromStr: localDateStr(prevFromTs),
                toStr: localDateStr(prevToTs)
            };
        }
        const spanMs = Math.max(DAY_MS, (period.inProgress ? period.capacityToTs : period.toTs) - period.fromTs + 1);
        const prevToTs = period.fromTs - 1;
        const prevFromTs = prevToTs - spanMs + 1;
        return {
            mode: 'custom',
            isFullMonth: false,
            fromTs: prevFromTs,
            toTs: prevToTs,
            fromStr: localDateStr(prevFromTs),
            toStr: localDateStr(prevToTs)
        };
    }

    function summarizeQcRows(rows) {
        const list = rows || [];
        const passed = list.filter(r => r.result === 'Pass').length;
        const failed = list.filter(r => r.result === 'Fail').length;
        const passRate = (passed + failed) > 0 ? passed / (passed + failed) : null;
        const scored = list.filter(r => r.score !== null && isFinite(r.score) && r.score >= 0 && r.score <= 100);
        const qcScore = scored.length
            ? Math.round(scored.reduce((s, r) => s + r.score, 0) / scored.length)
            : null;
        const rated = list.filter(r => r.rating !== null && r.rating > 0 && r.rating <= 5);
        const qcRating = rated.length
            ? Math.round((rated.reduce((s, r) => s + r.rating, 0) / rated.length) * 10) / 10
            : null;
        return { reviews: list.length, passed, failed, passRate, qcScore, qcRating };
    }

    function mergeIntervals(intervals) {
        const list = intervals.filter(i => i[1] > i[0]).sort((a, b) => a[0] - b[0]);
        const merged = [];
        list.forEach(([s, e]) => {
            const last = merged[merged.length - 1];
            if (last && s <= last[1]) last[1] = Math.max(last[1], e);
            else merged.push([s, e]);
        });
        return merged;
    }

    function mergedIntervalSeconds(intervals) { return Math.floor(mergeIntervals(intervals).reduce((sum, [s,e]) => sum + e-s, 0) / 1000); }

    function buildShoots(ctx, scope, filters, period, logs, dir) {
        if (filters.category !== 'all' && filters.category !== 'Shoot') return { rows: [], productionSeconds: 0 };
        const groups = new Map();
        const groupByTask = new Map();
        const get = id => {
            if (!groups.has(id)) groups.set(id, { tasks: [], logs: [] });
            return groups.get(id);
        };
        const isShoot = t => t.shootPlan || t.shootGroupId || deriveCategory(t.desc || t.title || '', t) === 'Shoot';
        (ctx.tasks || []).forEach(t => {
            if (!t || !isShoot(t) || !taskPasses(t, { ...filters, category: 'all' })) return;
            const id = String(t.id || t.taskId || '').trim();
            if (!id || groupByTask.has(id.toLowerCase())) return;
            const gid = String(t.shootGroupId || id);
            groupByTask.set(id.toLowerCase(), gid);
            get(gid).tasks.push(t);
        });
        logs.forEach(l => {
            const key = String(l.taskId || '').trim().toLowerCase();
            const gid = groupByTask.get(key);
            if (gid) get(gid).logs.push(l);
            else if (l.category === 'Shoot') get(`logged:${key === '-' ? l.id : key}`).logs.push(l);
        });
        const rows = [];
        const done = t => /^(shoot completed|completed|done|approved|closed|resolved)$/i.test(String(t.status || ''));
        groups.forEach(({tasks, logs: groupLogs}, gid) => {
            const visibleTasks = tasks.filter(t => {
                const email = normEmail(t.assigneeEmail || t.userId);
                return inScope(scope, email) && (filters.employee === 'all' || filters.employee === email);
            });
            const planned = visibleTasks.some(t => {
                const ts = toTs(t.duedate || t.dueDate || t.createdAt);
                return ts >= period.fromTs && ts <= period.toTs && !/cancel/i.test(String(t.status || ''));
            });
            if (!planned && !groupLogs.length) return;
            const ref = visibleTasks.find(t=>t.duedate || t.dueDate) || visibleTasks[0];
            const first = groupLogs[0];
            const dateTs = toTs(ref?.duedate || ref?.dueDate || ref?.createdAt) || first?.dateTs || period.fromTs;
            const emails = [...new Set([...visibleTasks.map(t=>normEmail(t.assigneeEmail || t.userId)), ...groupLogs.map(l=>l.email)].filter(Boolean))];
            const completed = visibleTasks.length > 0 && visibleTasks.every(done);
            const sessions = groupLogs.filter(l=>l.entryType === 'Session' && l.start && l.end);
            // Wall duration is only knowable when the credited time fills the effective
            // intervals excluding breaks. Net durations with unknown hold placement and
            // historical aggregates are not represented as exact wall-clock duration.
            const intervals = [];
            let exact = sessions.length > 0 && sessions.length === groupLogs.length;
            sessions.forEach(l => {
                let cursor = l.start;
                const slices = [];
                for (const br of l.breakIntervals || []) {
                    const a = Math.max(cursor, br.start), b = Math.min(l.end, br.end);
                    if (b <= a) continue;
                    if (a > cursor) slices.push([cursor,a]);
                    cursor = Math.max(cursor,b);
                }
                if (l.end > cursor) slices.push([cursor,l.end]);
                if (Math.floor(slices.reduce((s,[a,b])=>s+b-a,0)/1000) !== l.seconds) exact = false;
                intervals.push(...slices);
            });
            rows.push({ shootId: gid, taskIds: [...new Set([...visibleTasks.map(t=>t.id || t.taskId), ...groupLogs.map(l=>l.taskId)])],
                title: ref?.desc || ref?.title || first?.description || 'Production shoot', client: cleanClient(ref?.client || first?.client),
                dateTs, date: localDateStr(dateTs), assignees: emails.map(e=>dir.get(e)?.name || e).join(', '), assigneeCount: emails.length,
                shootSeconds: exact ? mergedIntervalSeconds(intervals) : null, productionSeconds: groupLogs.length ? groupLogs.reduce((s,l)=>s+l.seconds,0) : null,
                editingSeconds: null, completed, status: completed ? 'Shoot Completed' : visibleTasks.length === 1 ? visibleTasks[0].status || 'Shoot Planned' : visibleTasks.length ? 'Shoot open / mixed status' : 'Status unknown' });
        });
        rows.sort((a,b)=>a.dateTs-b.dateTs || a.shootId.localeCompare(b.shootId));
        return { rows, productionSeconds: rows.reduce((s,r)=>s+(r.productionSeconds || 0),0) };
    }

    // Main report builder
    function build(ctx, opts) {
        clientCanon = buildClientCanon(ctx || {});
        try {
            return buildReport(ctx || {}, opts || {});
        } finally {
            clientCanon = null;
        }
    }

    function buildReport(ctx, opts) {
        const nowTs = opts.now || Date.now();
        const settings = Object.assign({}, DEFAULT_SETTINGS, opts.settings || {});
        const period = resolvePeriod(opts.period || {}, nowTs);
        const scope = resolveScope(opts.viewer, ctx);
        const f = Object.assign({ employee: 'all', client: 'all', category: 'all', source: 'all' }, opts.filters || {});
        f.employee = f.employee === 'all' ? 'all' : normEmail(f.employee);
        if (f.client !== 'all') f.client = cleanClient(f.client);

        // An employee outside the viewer's scope is never honoured.
        if (f.employee !== 'all' && !inScope(scope, f.employee)) f.employee = 'all';

        const dir = buildDirectory(ctx);
        const taskMap = new Map();
        (ctx.tasks || []).forEach(t => { if (t && (t.id || t.taskId)) taskMap.set(String(t.id || t.taskId).trim().toLowerCase(), t); });

        const norm = getNormalizedLogsCached(ctx, taskMap, dir, scope);

        // 1. Permission scope → 2. period → 3. user filters
        // Ghost filtering & check-in clamping already ran in normalizeLogs before overlap trimming.
        const scopedLogs = norm.logs.filter(l => inScope(scope, l.email));
        const periodLogs = entriesForPeriod(scopedLogs, period.fromTs, Math.min(period.toTs, nowTs));
        const entries = periodLogs.filter(l =>
            (f.employee === 'all' || l.email === f.employee) &&
            (f.client === 'all' || l.client === f.client) &&
            (f.category === 'all' || l.category === f.category) &&
            (f.source === 'all' || l.source === f.source)
        ).sort((a, b) => (a.dateTs - b.dateTs) || a.employee.localeCompare(b.employee) || (a.start - b.start));

        // Employees in the report: catalogue staff in scope who use time tracking (have ever logged
        // time), plus anyone in scope who logged time this period. Staff who never track time
        // (e.g. owners) would otherwise inflate team capacity.
        const trackers = new Set(norm.logs.map(l => l.email));
        const employeeEmails = new Set();
        dir.forEach((p, e) => { if (p.catalog && trackers.has(e) && inScope(scope, e)) employeeEmails.add(e); });
        periodLogs.forEach(l => employeeEmails.add(l.email));
        (ctx.attendanceEvents || []).forEach(e => {
            const em = normEmail(e && (e.userId || e.email));
            if (em && inScope(scope, em)) {
                const ts = toTs(e.timestamp);
                if (ts && ts >= period.fromTs && ts <= Math.min(nowTs, period.toTs)) {
                    employeeEmails.add(em);
                }
            }
        });
        dir.forEach((p, e) => {
            if (!inScope(scope, e) || employeeEmails.has(e)) return;
            if (auditTasks(ctx, e, period, { employee: e, client: 'all', category: 'all', source: 'all' }, nowTs, null, [], taskMap).assigned > 0) employeeEmails.add(e);
        });
        (ctx.requests || []).forEach(r => {
            if (!r || String(r.status).toLowerCase() !== 'approved') return;
            const e = normEmail(r.userId || r.userEmail || r.email);
            const from = String(r.type === 'saturday' ? r.date : r.fromDate || '').slice(0,10);
            const to = String(r.type === 'saturday' ? r.date : r.toDate || r.fromDate || '').slice(0,10);
            if (e && inScope(scope,e) && from && to >= period.fromStr && from <= period.toStr) employeeEmails.add(e);
        });
        (ctx.qcReports || []).forEach(r => {
            if (!r) return;
            const ts = toTs(r.timestamp || r.date || r.createdAt);
            if (ts < period.fromTs || ts > Math.min(period.toTs, nowTs)) return;
            const creator = normEmail(r.assigneeEmail || taskMap.get(String(r.taskId || '').trim().toLowerCase())?.assigneeEmail);
            if (creator && inScope(scope, creator)) employeeEmails.add(creator);
        });
        let reportEmails = [...employeeEmails];
        if (f.employee !== 'all') reportEmails = reportEmails.filter(e => e === f.employee);
        const nameOf = e => (dir.get(e) && dir.get(e).name) || e;
        reportEmails.sort((a, b) => nameOf(a).localeCompare(nameOf(b)));

        // Options for filter dropdowns (scoped, period-independent where sensible)
        const options = {
            employees: [...new Set([...employeeEmails, ...(scope.emails || [])])].map(e => ({ email: e, name: nameOf(e) })).sort((a, b) => a.name.localeCompare(b.name)),
            clients: [...new Set(periodLogs.map(l => l.client).concat(
                (ctx.tasks || []).filter(t => t && (scope.emails === null || [...scope.emails].some(e => taskMatchesEmail(t, e)))).map(t => cleanClient(t.client)).filter(c => c && c !== INTERNAL_CLIENT)
            ))].sort((a, b) => a === INTERNAL_CLIENT ? 1 : b === INTERNAL_CLIENT ? -1 : a.localeCompare(b)),
            categories: CATEGORIES.slice(),
            sources: ['Jira', 'Internal']
        };

        // ── Capacity & attendance
        const leaves = ctx.requests ? leaveIndex(ctx.requests) : null;
        const officialCap = officialHolidayIndex(ctx.officialLeaves || [], period.fromTs, period.capacityToTs, settings);
        const officialAll = officialHolidayIndex(ctx.officialLeaves || [], period.fromTs, period.toTs, settings);
        const capDays = workingDaysBetween(period.fromTs, period.capacityToTs, settings, officialCap.dates);
        const capOfficialHolidayDays = workingDaysBetween(period.fromTs, period.capacityToTs, settings).length - capDays.length;
        const periodSundays = sundaysBetween(period.fromTs, period.toTs);
        const attendance = buildAttendance(ctx, new Set(reportEmails), period, settings, nowTs);

        const sumBy = (list, pred) => list.reduce((s, l) => s + (pred(l) ? l.seconds : 0), 0);

        const team = reportEmails.map(email => {
            const mine = entries.filter(l => l.email === email);
            const lv = leaves ? (leaves[email] || { leave: new Map(), saturdayOff: new Set(), entries: [] }) : null;
            const myDays = lv ? capDays.filter(d => !lv.saturdayOff.has(d)) : capDays;
            const workingDays = myDays.length;
            const saturdayOffDays = lv ? capDays.filter(d => lv.saturdayOff.has(d)).length : 0;
            // Leave only counts on the employee's own working days (never on Sundays, official holidays, or approved Saturday off).
            const leaveDays = lv ? myDays.reduce((s, d) => s + (lv.leave.get(d) || 0), 0) : null;
            const availableSec = Math.max(0, (workingDays - (leaveDays || 0)) * settings.hoursPerDay * HOUR);
            const loggedSec = sumBy(mine, () => true);
            const att = attendance[email];
            // Work on a Sunday/holiday cannot offset a missing scheduled day.
            const presentDates = new Set(att ? att.presentDates : []);
            const unverifiedDays = myDays.reduce((s, d) => s + (presentDates.has(d) ? 0 : 1 - (lv ? lv.leave.get(d) || 0 : 0)), 0);
            const daily = new Map((att?.daily || []).map(r => [r.date, r]));
            for (let d = new Date(period.fromTs); d.getTime() <= period.capacityToTs; d.setDate(d.getDate()+1)) {
                const date = localDateStr(d.getTime());
                if (daily.has(date)) continue;
                const leave = lv ? lv.leave.get(date) || 0 : 0;
                const status = officialCap.dates.has(date) ? 'Official holiday' : !settings.workWeek.includes(d.getDay()) ? 'Weekly off' : lv?.saturdayOff.has(date) ? 'Saturday off' : leave === 1 ? 'Approved leave' : leave === 0.5 ? 'Half-day leave / unverified attendance' : 'Unverified check-in';
                daily.set(date, { email, date, firstIn: 0, lastOut: 0, breakSec: 0, workSec: 0, breaks: [], late: false, status });
            }
            return {
                email,
                employee: nameOf(email),
                role: (dir.get(email) && dir.get(email).role) || '',
                workingDays,
                officialLeaveDays: capOfficialHolidayDays,
                saturdayOffDays,
                leaveDays,
                unverifiedDays,
                availableSec,
                loggedSec,
                clientSec: sumBy(mine, l => l.workType === 'Client'),
                internalSec: sumBy(mine, l => l.workType === 'Internal'),
                bdSec: sumBy(mine, l => l.workType === 'Business Development'),
                utilization: availableSec > 0 ? loggedSec / availableSec : null,
                entries: mine.filter(l => l.entryType === 'Session').length,
                aggregateEntries: mine.filter(l => l.entryType !== 'Session').length,
                attendance: { ...att, daily: [...daily.values()].sort((a,b) => a.date.localeCompare(b.date)) }
            };
        });

        const totalSec = sumBy(entries, () => true);
        const capacitySec = team.reduce((s, r) => s + r.availableSec, 0);

        // ── Client summary
        const clientMap = Object.create(null);
        entries.forEach(l => {
            const c = clientMap[l.client] = clientMap[l.client] || { client: l.client, seconds: 0, emails: new Set(), cats: {} };
            c.seconds += l.seconds;
            c.emails.add(l.email);
            c.cats[l.category] = (c.cats[l.category] || 0) + l.seconds;
        });
        const clients = Object.values(clientMap).map(c => {
            const top = Object.entries(c.cats).sort((a, b) => b[1] - a[1])[0];
            return {
                client: c.client,
                seconds: c.seconds,
                share: totalSec > 0 ? c.seconds / totalSec : null,
                employeeCount: c.emails.size,
                topCategory: top ? top[0] : '—'
            };
        }).sort((a, b) => b.seconds - a.seconds);

        // ── Member × Client matrix
        const matrixClients = clients.map(c => c.client);
        const matrix = team.map(r => {
            const cells = Object.create(null);
            matrixClients.forEach(c => { cells[c] = 0; });
            entries.filter(l => l.email === r.email).forEach(l => { cells[l.client] += l.seconds; });
            return { employee: r.employee, email: r.email, cells, total: r.loggedSec };
        });

        // ── Task breakdown (category × employee × client)
        const tb = {};
        entries.forEach(l => {
            const k = `${l.category}\u0001${l.email}\u0001${l.client}`;
            const row = tb[k] = tb[k] || { category: l.category, employee: l.employee, email: l.email, client: l.client, seconds: 0 };
            row.seconds += l.seconds;
        });
        const taskBreakdown = Object.values(tb).map(r => Object.assign(r, { share: totalSec > 0 ? r.seconds / totalSec : null }))
            .sort((a, b) => a.category.localeCompare(b.category) || b.seconds - a.seconds);
        const categoryTotals = {};
        entries.forEach(l => { categoryTotals[l.category] = (categoryTotals[l.category] || 0) + l.seconds; });

        // ── QC & shoots
        const qc = buildQc(ctx, scope, f, { ...period, toTs: Math.min(period.toTs, nowTs) }, taskMap, dir);
        const shoots = buildShoots(ctx, scope, f, period, entries, dir);

        // ── Task performance
        const entriesByEmail = {};
        entries.forEach(l => { (entriesByEmail[l.email] = entriesByEmail[l.email] || []).push(l); });
        const performance = reportEmails.map(email => Object.assign({ employee: nameOf(email), email }, auditTasks(ctx, email, period, f, nowTs, qc, entriesByEmail[email] || [], taskMap)));
        const perfTotals = performance.reduce((t, r) => {
            ['assigned', 'jiraAssigned', 'internalAssigned', 'completed', 'onTimeCompleted', 'deliveryEligible', 'pending', 'inProgress', 'overdue', 'rework', 'reworkLoops'].forEach(k => { t[k] += r[k]; });
            return t;
        }, { assigned: 0, jiraAssigned: 0, internalAssigned: 0, completed: 0, onTimeCompleted: 0, deliveryEligible: 0, pending: 0, inProgress: 0, overdue: 0, rework: 0, reworkLoops: 0 });

        // ── Attendance rows
        const attendanceRows = team.map(r => ({
            employee: r.employee,
            email: r.email,
            workingDays: r.workingDays,
            presentDays: r.attendance ? r.attendance.present : 0,
            leaveDays: r.leaveDays,
            lateArrivals: r.attendance ? r.attendance.late : 0,
            breakSec: r.attendance ? r.attendance.breakSec : 0,
            workSec: r.attendance ? r.attendance.workSec : 0,
            missingCheckout: r.attendance ? r.attendance.missingCheckout : 0
        }));
        const attendanceHasData = attendanceRows.some(r => r.presentDays > 0);
        const taskDetails = buildTaskDetails(performance, entries);
        const clientDetails = buildClientDetails(taskDetails);
        const dailyWork = dailyWorkSlices(entries);

        // ── Employee Scorecard (Monthly Report style summary + per-employee rows)
        const prevPeriod = resolvePrevPeriod(period);
        const prevPeriodLogs = entriesForPeriod(scopedLogs, prevPeriod.fromTs, prevPeriod.toTs);
        const prevEntries = prevPeriodLogs.filter(l =>
            (f.employee === 'all' || l.email === f.employee) &&
            (f.client === 'all' || l.client === f.client) &&
            (f.category === 'all' || l.category === f.category) &&
            (f.source === 'all' || l.source === f.source)
        );
        const prevSecByEmail = {};
        const prevEntriesByEmail = {};
        prevEntries.forEach(l => {
            prevSecByEmail[l.email] = (prevSecByEmail[l.email] || 0) + l.seconds;
            (prevEntriesByEmail[l.email] = prevEntriesByEmail[l.email] || []).push(l);
        });

        const perfByEmail = new Map(performance.map(p => [p.email, p]));
        const attByEmail = new Map(attendanceRows.map(a => [a.email, a]));
        const qcByCreator = new Map();
        qc.rows.forEach(r => {
            if (!r.creatorEmail) return;
            if (!qcByCreator.has(r.creatorEmail)) qcByCreator.set(r.creatorEmail, []);
            qcByCreator.get(r.creatorEmail).push(r);
        });

        const scorecardRows = team.map(r => {
            const p = perfByEmail.get(r.email) || { assigned: 0, jiraAssigned: 0, internalAssigned: 0, completed: 0, onTimeCompleted: 0, pending: 0, inProgress: 0, overdue: 0, rework: 0, reworkLoops: 0, deliveryScore: null };
            const a = attByEmail.get(r.email) || { workingDays: r.workingDays, presentDays: 0, leaveDays: r.leaveDays, lateArrivals: 0, breakSec: 0, workSec: 0, missingCheckout: 0 };
            const empQc = summarizeQcRows(qcByCreator.get(r.email) || []);
            const absentDays = r.unverifiedDays; // legacy field name; unverified, not confirmed absence
            const avgDailyBreakMins = a.presentDays > 0 ? Math.round(a.breakSec / 60 / a.presentDays) : 0;
            const prevLoggedSec = prevSecByEmail[r.email] || 0;
            const prevAudit = auditTasks(ctx, r.email, prevPeriod, f, nowTs, { failsByTask: qc.failsByTask, periodFailsByTask: {} }, prevEntriesByEmail[r.email] || [], taskMap);
            const hasPrevData = prevLoggedSec > 0 || prevAudit.completed > 0;
            return {
                email: r.email,
                employee: r.employee,
                role: r.role,
                totalAssigned: p.assigned,
                jiraAssigned: p.jiraAssigned,
                internalAssigned: p.internalAssigned,
                completed: p.completed,
                onTimeCompleted: p.onTimeCompleted,
                deliveryEligible: p.deliveryEligible || 0,
                pending: p.pending,
                inProgress: p.inProgress,
                overdue: p.overdue,
                rework: p.rework,
                reworkLoops: p.reworkLoops,
                loggedSec: r.loggedSec,
                loggedHours: round2(hours(r.loggedSec)),
                workingDays: a.workingDays,
                presentDays: a.presentDays,
                absentDays,
                lateArrivals: a.lateArrivals,
                leaveDays: r.leaveDays,
                breakSec: a.breakSec,
                avgDailyBreakMins,
                qcReviews: empQc.reviews,
                qcPassed: empQc.passed,
                qcFailed: empQc.failed,
                qcScore: empQc.qcScore,
                qcRating: empQc.qcRating,
                deliveryScore: p.deliveryScore,
                comparison: {
                    prevLoggedSec,
                    prevCompleted: prevAudit.completed,
                    deltaCompleted: hasPrevData ? p.completed - prevAudit.completed : null,
                    deltaWorkPct: prevLoggedSec > 0 ? Math.round(((r.loggedSec - prevLoggedSec) / prevLoggedSec) * 100) : null,
                    hasPrevData
                }
            };
        });

        const sumAgg = scorecardRows.reduce((acc, r) => {
            acc.workingDays += r.workingDays;
            acc.presentDays += r.presentDays;
            acc.absentDays += r.absentDays;
            acc.lateArrivals += r.lateArrivals;
            acc.breakSec += r.breakSec;
            acc.prevLoggedSec += r.comparison.prevLoggedSec;
            acc.prevCompleted += r.comparison.prevCompleted;
            return acc;
        }, { workingDays: 0, presentDays: 0, absentDays: 0, lateArrivals: 0, breakSec: 0, prevLoggedSec: 0, prevCompleted: 0 });

        const summaryQcRows = qc.rows.filter(r => r.creatorEmail && inScope(scope, r.creatorEmail) && (f.employee === 'all' || r.creatorEmail === f.employee));
        const summaryQc = summarizeQcRows(summaryQcRows);
        const summaryHasPrev = sumAgg.prevLoggedSec > 0 || sumAgg.prevCompleted > 0;
        const todayStart = new Date(new Date(nowTs).getFullYear(), new Date(nowTs).getMonth(), new Date(nowTs).getDate()).getTime();
        const periodStatus = period.mode === 'custom'
            ? 'Custom Range Period'
            : (period.inProgress ? 'In-Progress Period' : (period.toTs < todayStart ? 'Completed Period' : 'Upcoming Period'));

        const scorecard = {
            periodStatus,
            summary: {
                totalAssigned: perfTotals.assigned,
                jiraAssigned: perfTotals.jiraAssigned,
                internalAssigned: perfTotals.internalAssigned,
                completed: perfTotals.completed,
                onTimeCompleted: perfTotals.onTimeCompleted,
                deliveryEligible: perfTotals.deliveryEligible,
                pending: perfTotals.pending,
                inProgress: perfTotals.inProgress,
                overdue: perfTotals.overdue,
                rework: perfTotals.rework,
                reworkLoops: perfTotals.reworkLoops,
                loggedSec: totalSec,
                loggedHours: round2(hours(totalSec)),
                workingDays: sumAgg.workingDays,
                presentDays: sumAgg.presentDays,
                absentDays: sumAgg.absentDays,
                lateArrivals: sumAgg.lateArrivals,
                breakSec: sumAgg.breakSec,
                avgDailyBreakMins: sumAgg.presentDays > 0 ? Math.round(sumAgg.breakSec / 60 / sumAgg.presentDays) : 0,
                qcReviews: summaryQc.reviews,
                qcPassed: summaryQc.passed,
                qcFailed: summaryQc.failed,
                qcScore: summaryQc.qcScore,
                qcRating: summaryQc.qcRating,
                deliveryScore: perfTotals.deliveryEligible > 0 ? Math.round((perfTotals.onTimeCompleted / perfTotals.deliveryEligible) * 100) : null,
                comparison: {
                    prevLoggedSec: sumAgg.prevLoggedSec,
                    prevCompleted: sumAgg.prevCompleted,
                    deltaCompleted: summaryHasPrev ? perfTotals.completed - sumAgg.prevCompleted : null,
                    deltaWorkPct: sumAgg.prevLoggedSec > 0 ? Math.round(((totalSec - sumAgg.prevLoggedSec) / sumAgg.prevLoggedSec) * 100) : null,
                    hasPrevData: summaryHasPrev
                }
            },
            rows: scorecardRows
        };

        const sessions = entries.filter(l => l.entryType === 'Session').length;

        const kpis = {
            totalSec,
            clientSec: sumBy(entries, l => l.workType === 'Client'),
            internalSec: sumBy(entries, l => l.workType === 'Internal'),
            bdSec: sumBy(entries, l => l.workType === 'Business Development'),
            capacitySec,
            utilization: capacitySec > 0 ? totalSec / capacitySec : null,
            employeeCount: team.length,
            activeClients: clients.filter(c => c.client !== INTERNAL_CLIENT && c.seconds > 0).length,
            timeEntries: sessions,
            aggregateEntries: entries.length - sessions,
            assigned: perfTotals.assigned,
            completed: perfTotals.completed,
            pending: perfTotals.pending,
            qcPassed: summaryQc.passed + summaryQc.failed ? summaryQc.passed : null,
            qcFailed: summaryQc.passed + summaryQc.failed ? summaryQc.failed : null,
            qcPassRate: summaryQc.passed + summaryQc.failed ? summaryQc.passed / (summaryQc.passed + summaryQc.failed) : null,
            reworkCount: perfTotals.rework
        };

        // ── Leave Summary (for One Report Leave Summary tab & export)
        const periodLeaveEntries = [];
        const periodEndStr = period.toStr;
        const periodStartStr = period.fromStr;
        (ctx.requests || []).forEach(r => {
            if (!r || (r.type !== 'leave' && r.type !== 'saturday')) return;
            const status = String(r.status || 'pending').toLowerCase().trim();
            if (status === 'rejected') return;
            const email = normEmail(r.userId || r.userEmail || r.email);
            if (!email || !inScope(scope, email)) return;
            if (f.employee !== 'all' && email !== f.employee) return;

            const startStr = String(r.type === 'saturday' ? (r.date || '') : (r.fromDate || '')).slice(0, 10);
            const endStr = String(r.type === 'saturday' ? (r.date || '') : (r.toDate || r.fromDate || '')).slice(0, 10);
            if (!startStr || endStr < periodStartStr || startStr > periodEndStr) return;

            const half = r.type === 'leave' && (Number(r.leaveDays) === 0.5 || /half/.test(String(r.leaveDuration || r.leaveDurationLabel || '').toLowerCase()));
            let effectiveWorkingDays = 0;
            const cur = parseDateStr(startStr < periodStartStr ? periodStartStr : startStr);
            const endD = parseDateStr(endStr > periodEndStr ? periodEndStr : endStr) || cur;
            const satSet = leaves && leaves[email] ? leaves[email].saturdayOff : null;
            let safety = 0;
            while (cur && endD && cur <= endD && safety++ < 400) {
                const ds = localDateStr(cur.getTime());
                if (r.type === 'saturday') {
                    if (settings.workWeek.includes(cur.getDay()) && !officialAll.dates.has(ds)) effectiveWorkingDays += 1;
                } else if (settings.workWeek.includes(cur.getDay()) && !officialAll.dates.has(ds) && !(satSet && satSet.has(ds))) {
                    effectiveWorkingDays += half ? 0.5 : 1;
                }
                cur.setDate(cur.getDate() + 1);
            }

            periodLeaveEntries.push({
                key: r.key || r.id || '',
                email,
                employee: nameOf(email),
                type: r.type,
                leaveType: r.type === 'saturday' ? 'Saturday Off' : String(r.leaveType || 'Leave'),
                fromDate: startStr,
                toDate: endStr,
                durationLabel: r.type === 'saturday' ? 'Saturday Weekoff' : String(r.leaveDurationLabel || (half ? 'Half Day' : 'Full Day')),
                days: effectiveWorkingDays,
                status,
                reason: String(r.reason || '').trim()
            });
        });
        periodLeaveEntries.sort((a, b) => a.fromDate.localeCompare(b.fromDate) || a.employee.localeCompare(b.employee));

        const leavesSummary = {
            sundays: periodSundays,
            officialLeaves: officialAll.records,
            officialHolidayDates: [...officialAll.dates],
            capOfficialHolidayDays,
            entries: periodLeaveEntries,
            perEmployee: team.map(r => {
                const empEntries = periodLeaveEntries.filter(e => e.email === r.email && e.status === 'approved');
                return {
                    email: r.email,
                    employee: r.employee,
                    role: r.role,
                    workingDays: r.workingDays,
                    officialLeaveDays: r.officialLeaveDays,
                    saturdayOffDays: r.saturdayOffDays,
                    leaveDays: r.leaveDays,
                    availableSec: r.availableSec,
                    entries: empEntries
                };
            })
        };

        const notes = [];
        if (norm.breaksExcluded) notes.push(`${norm.breaksExcluded} break entr${norm.breaksExcluded === 1 ? 'y' : 'ies'} excluded from work hours.`);
        if (norm.overlapSecondsRemoved) notes.push(`${round2(hours(norm.overlapSecondsRemoved))}h of overlapping sessions not double-counted.`);
        if (kpis.aggregateEntries) notes.push(`${kpis.aggregateEntries} historical monthly aggregate entr${kpis.aggregateEntries === 1 ? 'y is' : 'ies are'} included in hours but not counted as work sessions.`);
        if (!leaves) notes.push('Leave requests could not be loaded – leave days shown as N/A and capacity is not leave-adjusted.');
        if (ctx.officialLeaves == null) notes.push('Official holiday data is unavailable; capacity may change once loaded.');
        notes.push('Days without a check-in and without approved leave are unverified attendance, not confirmed absences.');
        notes.push('Delivery score excludes completions without a recorded deadline or completion time.');
        notes.push('Only saved time logs are reported; an active timer is included after its session is saved.');
        notes.push('Historical task status uses available records; month-end snapshots are not yet available.');
        notes.push(`${periodSundays.length} Sunday${periodSundays.length === 1 ? '' : 's'} excluded (office complete leave).${capOfficialHolidayDays ? ` ${capOfficialHolidayDays} official holiday${capOfficialHolidayDays === 1 ? '' : 's'} excluded from working days.` : ''}`);
        if (period.inProgress) notes.push(`Period in progress – capacity counted up to ${period.capacityToStr}.`);
        if (norm.undated) notes.push(`${norm.undated} time entr${norm.undated === 1 ? 'y' : 'ies'} without any date were skipped.`);
        notes.push('Task category uses structured category data when available, otherwise the task title. QC score uses recorded numeric scores only; creator pass rate and reviewer activity are separate metrics.');
        notes.push('Task counts are employee-task contributions; unassigned or cancelled logged work remains in hours, not assignment counts. Historical aggregate hours are attributed to their recorded date, not evidence of daily attendance.');

        // ── Management Decision Support
        const scByEmail = new Map(scorecardRows.map(r => [r.email, r]));
        const overloaded = [];
        const balanced = [];
        const underutilized = [];
        const noCapacity = [];
        team.forEach(r => {
            const scRow = scByEmail.get(r.email) || {};
            const item = {
                email: r.email,
                employee: r.employee,
                role: r.role,
                utilization: r.utilization,
                utilizationPct: r.utilization !== null ? round2(r.utilization * 100) : null,
                availableHours: round2(hours(r.availableSec)),
                loggedHours: round2(hours(r.loggedSec)),
                overdue: scRow.overdue || 0,
                pending: scRow.pending || 0,
                reworkLoops: scRow.reworkLoops || 0
            };
            if (r.utilization === null || r.availableSec <= 0) noCapacity.push(item);
            else if (r.utilization >= 0.95 || item.overdue >= 2) overloaded.push(item);
            else if (r.utilization >= 0.65) balanced.push(item);
            else underutilized.push(item);
        });
        overloaded.sort((a, b) => (b.utilizationPct || 0) - (a.utilizationPct || 0) || b.overdue - a.overdue);
        underutilized.sort((a, b) => (a.utilizationPct || 0) - (b.utilizationPct || 0));

        const rebalanceSuggestions = [];
        const pairCount = Math.min(overloaded.length, underutilized.length);
        for (let i = 0; i < pairCount; i++) {
            const fromEmp = overloaded[i];
            const toEmp = underutilized[i];
            const spareHours = Math.max(0, round2(toEmp.availableHours - toEmp.loggedHours));
            const candidateTasks = taskDetails
                .filter(t => t.reportEmployeeEmail === fromEmp.email && t.reportCounted && !t.reportCompleted)
                .sort((a, b) => (b.reportOverdue ? 1 : 0) - (a.reportOverdue ? 1 : 0))
                .slice(0, 3)
                .map(t => ({ taskId: t.id, desc: t.desc, client: t.reportClient, overdue: !!t.reportOverdue }));
            rebalanceSuggestions.push({
                fromEmail: fromEmp.email,
                fromEmployee: fromEmp.employee,
                fromUtilPct: fromEmp.utilizationPct,
                fromOverdue: fromEmp.overdue,
                toEmail: toEmp.email,
                toEmployee: toEmp.employee,
                toUtilPct: toEmp.utilizationPct,
                spareHours,
                candidateTasks,
                recommendation: `Shift ${fromEmp.pending > 0 ? 'upcoming/pending' : 'new'} workload from ${fromEmp.employee} (${fromEmp.utilizationPct !== null ? fromEmp.utilizationPct + '% util' : 'N/A'}${fromEmp.overdue ? ', ' + fromEmp.overdue + ' overdue' : ''}) to ${toEmp.employee} (${toEmp.utilizationPct !== null ? toEmp.utilizationPct + '% util' : 'N/A'}, ${spareHours}h spare capacity).`
            });
        }

        const mistakeCounts = new Map();
        summaryQcRows.forEach(r => {
            (r.mistakes || []).forEach(mItem => {
                const label = String(mItem || '').trim();
                if (!label) return;
                mistakeCounts.set(label, (mistakeCounts.get(label) || 0) + 1);
            });
        });
        const totalMistakes = [...mistakeCounts.values()].reduce((a, b) => a + b, 0);
        const topQcMistakes = [...mistakeCounts.entries()]
            .map(([mistake, count]) => ({ mistake, count, sharePct: totalMistakes > 0 ? round2((count / totalMistakes) * 100) : 0 }))
            .sort((a, b) => b.count - a.count || a.mistake.localeCompare(b.mistake))
            .slice(0, 8);

        const clientReworkMap = new Map();
        taskDetails.filter(t => t.reportCounted && t.reportClient && t.reportClient !== INTERNAL_CLIENT).forEach(t => {
            const cur = clientReworkMap.get(t.reportClient) || { reworkLoops: 0, overdue: 0, assigned: 0 };
            cur.reworkLoops += t.reportReworkCount || 0;
            cur.overdue += t.reportOverdue ? 1 : 0;
            cur.assigned += 1;
            clientReworkMap.set(t.reportClient, cur);
        });
        const rawBudgets = ctx.clientBudgets || (typeof window !== 'undefined' && (window.CLIENT_BUDGETS || window.clientBudgets)) || {};
        const canonBudgets = new Map();
        Object.entries(rawBudgets).forEach(([k, v]) => {
            const b = num(v);
            if (b !== null && b > 0) canonBudgets.set(cleanClient(k), b);
        });
        const clientRisks = clients
            .filter(c => c.client !== INTERNAL_CLIENT)
            .map(c => {
                const cr = clientReworkMap.get(c.client) || { reworkLoops: 0, overdue: 0, assigned: 0 };
                const hrsLogged = round2(hours(c.seconds));
                const budgetHours = canonBudgets.get(c.client) ?? null;
                const budgetUtilizationPct = budgetHours ? Math.round((hrsLogged / budgetHours) * 100) : null;
                const budgetExceeded = budgetHours !== null && hrsLogged > budgetHours;
                return {
                    client: c.client,
                    hours: hrsLogged,
                    sharePct: c.share !== null ? round2(c.share * 100) : 0,
                    reworkLoops: cr.reworkLoops,
                    overdue: cr.overdue,
                    budgetHours,
                    budgetUtilizationPct,
                    budgetExceeded,
                    concentrationRisk: c.share !== null && c.share >= 0.35
                };
            })
            .filter(c => c.concentrationRisk || c.reworkLoops >= 2 || c.overdue >= 2 || c.budgetExceeded);

        const decisionAlerts = [];
        if (perfTotals.overdue > 0) {
            decisionAlerts.push({
                id: 'overdue-tasks',
                severity: perfTotals.overdue >= 3 ? 'high' : 'medium',
                category: 'Delivery Risk',
                title: `${perfTotals.overdue} overdue deliverable${perfTotals.overdue === 1 ? '' : 's'} detected`,
                detail: `${perfTotals.overdue} assigned task${perfTotals.overdue === 1 ? ' is' : 's are'} past due date across the scoped period.`,
                action: 'Review overdue items in Task Performance and reprioritize or reassign blockers.'
            });
        }
        if (summaryQc.qcScore !== null && summaryQc.qcScore < 85) {
            decisionAlerts.push({
                id: 'qc-pass-rate',
                severity: summaryQc.qcScore < 70 ? 'high' : 'medium',
                category: 'Quality Bottleneck',
                title: `QC Score at ${summaryQc.qcScore}% (${summaryQc.failed} failed)`,
                detail: topQcMistakes.length ? `Top recurring issue: ${topQcMistakes[0].mistake} (${topQcMistakes[0].count}x).` : `${perfTotals.reworkLoops} total rework loops recorded.`,
                action: 'Conduct a targeted quality briefing on the top recurring QC mistake categories.'
            });
        } else if (perfTotals.reworkLoops >= 3) {
            decisionAlerts.push({
                id: 'rework-loops',
                severity: 'medium',
                category: 'Rework Effort',
                title: `${perfTotals.reworkLoops} rework loops recorded`,
                detail: `Multiple revision cycles are consuming team capacity.`,
                action: 'Clarify creative/client briefs upfront before production starts.'
            });
        }
        if (overloaded.length > 0) {
            decisionAlerts.push({
                id: 'overload-risk',
                severity: 'high',
                category: 'Capacity Overload',
                title: `${overloaded.length} team member${overloaded.length === 1 ? '' : 's'} at high load / overdue risk`,
                detail: overloaded.map(e => `${e.employee} (${e.utilizationPct !== null ? e.utilizationPct + '%' : 'N/A'})`).slice(0, 4).join(', '),
                action: rebalanceSuggestions.length ? rebalanceSuggestions[0].recommendation : 'Redistribute pending tasks to protect delivery deadlines.'
            });
        }
        if (clientRisks.some(c => c.budgetExceeded)) {
            const overBudget = clientRisks.filter(c => c.budgetExceeded).sort((a, b) => (b.budgetUtilizationPct || 0) - (a.budgetUtilizationPct || 0))[0];
            decisionAlerts.push({
                id: 'client-budget',
                severity: 'high',
                category: 'Retainer Over-Servicing',
                title: `${overBudget.client} exceeded monthly budget (${overBudget.hours}h / ${overBudget.budgetHours}h — ${overBudget.budgetUtilizationPct}%)`,
                detail: `Logged hours are ${round2(overBudget.hours - overBudget.budgetHours)}h over the configured retainer cap.`,
                action: 'Review scope creep or billable add-ons with the account lead.'
            });
        }
        if (clientRisks.some(c => c.concentrationRisk)) {
            const topRisk = clientRisks.find(c => c.concentrationRisk);
            decisionAlerts.push({
                id: 'client-concentration',
                severity: 'info',
                category: 'Client Concentration',
                title: `${topRisk.client} accounts for ${topRisk.sharePct}% of total hours`,
                detail: `${topRisk.hours}h logged on a single client in this period.`,
                action: 'Verify retainer scope and margin alignment for high-consumption accounts.'
            });
        }
        const missingCheckoutsTotal = attendanceRows.reduce((s, r) => s + (r.missingCheckout || 0), 0);
        if (missingCheckoutsTotal > 0) {
            decisionAlerts.push({
                id: 'missing-checkouts',
                severity: 'info',
                category: 'Attendance Hygiene',
                title: `${missingCheckoutsTotal} missing check-out event${missingCheckoutsTotal === 1 ? '' : 's'}`,
                detail: 'Some attendance days lack a recorded check-out timestamp, affecting daily active-hour totals.',
                action: 'Remind staff to log end-of-day check-outs consistently.'
            });
        }

        const decisionSupport = {
            periodDelta: {
                prevLoggedHours: round2(hours(sumAgg.prevLoggedSec)),
                currLoggedHours: round2(hours(totalSec)),
                deltaWorkPct: scorecard.summary.comparison.deltaWorkPct,
                prevCompleted: sumAgg.prevCompleted,
                currCompleted: perfTotals.completed,
                deltaCompleted: scorecard.summary.comparison.deltaCompleted,
                completionRatePct: perfTotals.assigned > 0 ? Math.round((perfTotals.completed / perfTotals.assigned) * 100) : null,
                qcScore: summaryQc.qcScore,
                deliveryScore: scorecard.summary.deliveryScore,
                hasPrevData: summaryHasPrev
            },
            workloadBalance: {
                overloaded,
                balanced,
                underutilized,
                noCapacity,
                rebalanceSuggestions
            },
            topQcMistakes,
            clientRisks,
            alerts: decisionAlerts
        };

        // ── Employee Development & Coaching
        const devRows = team.map(r => {
            const scRow = scByEmail.get(r.email) || {};
            const empEntries = entries.filter(l => l.email === r.email);
            const learningSec = empEntries.filter(l => l.category === 'Learning').reduce((s, l) => s + l.seconds, 0);
            const learningHours = round2(hours(learningSec));
            const learningSharePct = r.loggedSec > 0 ? round2((learningSec / r.loggedSec) * 100) : 0;

            const catSecMap = new Map();
            empEntries.forEach(l => {
                catSecMap.set(l.category, (catSecMap.get(l.category) || 0) + l.seconds);
            });
            const skills = [...catSecMap.entries()]
                .map(([category, sec]) => ({
                    category,
                    seconds: sec,
                    hours: round2(hours(sec)),
                    sharePct: r.loggedSec > 0 ? round2((sec / r.loggedSec) * 100) : 0
                }))
                .sort((a, b) => b.seconds - a.seconds);
            const skillBreadth = skills.filter(s => s.seconds >= 1800).length;
            const primarySkill = skills.length ? skills[0].category : '—';

            const empQcRows = summaryQcRows.filter(q => q.creatorEmail === r.email);
            const empMistakes = new Map();
            empQcRows.forEach(q => {
                (q.mistakes || []).forEach(mItem => {
                    const lbl = String(mItem || '').trim();
                    if (lbl) empMistakes.set(lbl, (empMistakes.get(lbl) || 0) + 1);
                });
            });
            const topMistakes = [...empMistakes.entries()]
                .map(([mistake, count]) => ({ mistake, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 3);

            const totalAssigned = scRow.totalAssigned || 0;
            const rework = scRow.rework || 0;
            const firstTimeRightPct = totalAssigned > 0 ? Math.max(0, Math.round(((totalAssigned - rework) / totalAssigned) * 100)) : null;

            const coachingTips = [];
            if (topMistakes.length > 0) {
                coachingTips.push(`Quality focus: Address recurring "${topMistakes[0].mistake}" feedback (${topMistakes[0].count}x in QC).`);
            } else if (scRow.qcScore !== null && scRow.qcScore < 85) {
                coachingTips.push(`Quality focus: QC score is ${scRow.qcScore}%; use a pre-submission self-checklist.`);
            }
            if (scRow.deliveryScore !== null && scRow.deliveryScore < 80) {
                coachingTips.push(`Deadline management: On-time delivery is ${scRow.deliveryScore}%; flag blockers 24h before due date.`);
            }
            if (learningHours < 2 && r.loggedSec > 0) {
                coachingTips.push(`Upskilling: ${learningHours}h logged in Learning; target at least 2–4h/month on skill growth.`);
            } else if (learningHours >= 2) {
                coachingTips.push(`Active learner: ${learningHours}h invested in Learning (${learningSharePct}% of logged time).`);
            }
            if ((scRow.qcScore !== null && scRow.qcScore >= 90) && (scRow.deliveryScore !== null && scRow.deliveryScore >= 90) && (scRow.completed || 0) > 0) {
                coachingTips.push('High performer: Strong quality & on-time delivery — candidate for peer mentoring or stretch tasks.');
            }
            if (coachingTips.length === 0) {
                coachingTips.push('Maintain steady execution and log learning sessions to track skill progression.');
            }

            return {
                email: r.email,
                employee: r.employee,
                role: r.role,
                loggedHours: round2(hours(r.loggedSec)),
                learningSec,
                learningHours,
                learningSharePct,
                skillBreadth,
                primarySkill,
                skills: skills.slice(0, 5),
                firstTimeRightPct,
                qcScore: scRow.qcScore,
                qcRating: scRow.qcRating,
                deliveryScore: scRow.deliveryScore,
                completed: scRow.completed || 0,
                overdue: scRow.overdue || 0,
                rework,
                reworkLoops: scRow.reworkLoops || 0,
                topMistakes,
                growthDelta: scRow.comparison || { deltaCompleted: null, deltaWorkPct: null, hasPrevData: false },
                coachingTips
            };
        });

        // ── Multi-Month Growth Trajectory (last 4 months up to period end)
        const endDateObj = new Date(period.toTs);
        const growthTrend = [];
        for (let offset = 3; offset >= 0; offset--) {
            const md = new Date(endDateObj.getFullYear(), endDateObj.getMonth() - offset, 1);
            const mKey = `${md.getFullYear()}-${String(md.getMonth() + 1).padStart(2, '0')}`;
            const mFrom = new Date(md.getFullYear(), md.getMonth(), 1).getTime();
            const mTo = Math.min(new Date(md.getFullYear(), md.getMonth() + 1, 0, 23, 59, 59, 999).getTime(), nowTs);
            const mLogs = entriesForPeriod(scopedLogs, mFrom, mTo).filter(l =>
                (f.employee === 'all' || l.email === f.employee) &&
                (f.client === 'all' || l.client === f.client) &&
                (f.category === 'all' || l.category === f.category) &&
                (f.source === 'all' || l.source === f.source)
            );
            const mLoggedSec = mLogs.reduce((s, l) => s + l.seconds, 0);
            const mLearnSec = mLogs.filter(l => l.category === 'Learning').reduce((s, l) => s + l.seconds, 0);
            const mQc = buildQc(ctx, scope, f, { fromTs: mFrom, toTs: mTo }, taskMap, dir);
            const mQcRows = mQc.rows.filter(r => r.creatorEmail && inScope(scope, r.creatorEmail) && (f.employee === 'all' || r.creatorEmail === f.employee));
            const mQcSum = summarizeQcRows(mQcRows);
            growthTrend.push({
                month: mKey,
                label: md.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
                loggedHours: round2(hours(mLoggedSec)),
                learningHours: round2(hours(mLearnSec)),
                qcReviews: mQcSum.reviews,
                qcScore: mQcSum.qcScore, qcPassRate: mQcSum.passRate
            });
        }

        const totalLearningSec = devRows.reduce((s, d) => s + d.learningSec, 0);
        const ftrList = devRows.filter(d => d.firstTimeRightPct !== null).map(d => d.firstTimeRightPct);
        const development = {
            summary: {
                totalLearningHours: round2(hours(totalLearningSec)),
                avgLearningHours: devRows.length > 0 ? round2(hours(totalLearningSec) / devRows.length) : 0,
                avgSkillBreadth: devRows.length > 0 ? round2(devRows.reduce((s, d) => s + d.skillBreadth, 0) / devRows.length) : 0,
                avgFirstTimeRightPct: ftrList.length > 0 ? Math.round(ftrList.reduce((a, b) => a + b, 0) / ftrList.length) : null,
                employeesWithLearning: devRows.filter(d => d.learningSec > 0).length,
                totalEmployees: devRows.length
            },
            growthTrend,
            rows: devRows
        };

        // ── Pre-aggregated Daily Rollups (per-employee, per-day)
        const attBreakByEmpDate = new Map();
        team.forEach(r => {
            (r.attendance?.daily || []).forEach(d => {
                attBreakByEmpDate.set(`${r.email}|${d.date}`, d.breakSec || 0);
            });
        });
        const rollupMap = new Map();
        dailyWork.forEach(l => {
            const key = `${l.date}|${l.email}`;
            let row = rollupMap.get(key);
            if (!row) {
                row = {
                    date: l.date,
                    email: l.email,
                    employee: l.employee,
                    workSec: 0,
                    clientSec: 0,
                    internalSec: 0,
                    bdSec: 0,
                    sessions: 0,
                    breakSec: attBreakByEmpDate.get(key) || 0
                };
                rollupMap.set(key, row);
            }
            row.workSec += l.seconds;
            if (l.workType === 'Client') row.clientSec += l.seconds;
            else if (l.workType === 'Business Development') row.bdSec += l.seconds;
            else row.internalSec += l.seconds;
            // A cross-day session is counted once, on its first in-period slice.
            if (l.entryType === 'Session' && l.firstSlice !== false) row.sessions += 1;
        });
        const dailyRollups = [...rollupMap.values()].sort((a, b) => a.date.localeCompare(b.date) || a.employee.localeCompare(b.employee));

        const model = {
            generatedAt: nowTs,
            period,
            settings,
            scope: { level: scope.level, all: scope.emails === null },
            filters: f,
            options,
            kpis,
            team,
            clients,
            matrix: { clients: matrixClients, rows: matrix },
            taskBreakdown,
            categoryTotals,
            entries,
            performance,
            taskDetails, clientDetails, dailyWork, dailyRollups,
            performanceTotals: perfTotals,
            qc: { ...qc, qualityRows: summaryQcRows, quality: summaryQc },
            shoots,
            attendance: { rows: attendanceRows, hasData: attendanceHasData, daily: team.flatMap(r => r.attendance.daily || []) },
            leavesSummary,
            scorecard,
            decisionSupport,
            development,
            notes
        };
        model.reconciliation = auditReconciliation(model);
        if (!model.reconciliation.ok) notes.push('Calculation reconciliation failed: ' + model.reconciliation.issues.join('; ') + '. Review source records before using this report.');
        return model;
    }

    function auditReconciliation(m) {
        const issues = [];
        const sum = (rows, key) => rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
        const eq = (label, actual, expected) => { if (Math.abs(actual - expected) > 1e-7 || !Number.isFinite(actual)) issues.push(`${label}: ${actual} != ${expected}`); };
        const k = m.kpis, p = m.performanceTotals, s = m.scorecard.summary;
        for (const [label, rows, key] of [['entries',m.entries,'seconds'],['team',m.team,'loggedSec'],['clients',m.clients,'seconds'],['matrix',m.matrix.rows,'total'],['categories',m.taskBreakdown,'seconds'],['daily work',m.dailyWork,'seconds'],['daily rollups',m.dailyRollups,'workSec'],['task detail',m.taskDetails,'reportSeconds'],['client detail',m.clientDetails,'totalSeconds'],['scorecard',m.scorecard.rows,'loggedSec']]) eq(label, sum(rows,key), k.totalSec);
        eq('work type partition',k.clientSec+k.internalSec+k.bdSec,k.totalSec);
        eq('capacity',sum(m.team,'availableSec'),k.capacitySec);
        eq('matrix cells',m.matrix.rows.reduce((a,r)=>a+Object.values(r.cells).reduce((x,y)=>x+y,0),0),k.totalSec);
        eq('sessions',sum(m.taskDetails,'reportSessions'),k.timeEntries);
        eq('client sessions',sum(m.clientDetails,'sessionsCount'),k.timeEntries);
        eq('daily rollup sessions',sum(m.dailyRollups,'sessions'),k.timeEntries);
        eq('client aggregate entries',sum(m.clientDetails,'aggregateCount'),k.aggregateEntries);
        const assigned = m.taskDetails.filter(t=>t.reportCounted);
        eq('assigned task rows',assigned.length,p.assigned);
        eq('completed task rows',assigned.filter(t=>t.reportCompleted).length,p.completed);
        eq('assigned status partition',p.completed+p.pending,p.assigned);
        eq('assigned source partition',p.jiraAssigned+p.internalAssigned,p.assigned);
        eq('client assigned',sum(m.clientDetails,'assignedCount'),p.assigned);
        eq('client completed',sum(m.clientDetails,'completedCount'),p.completed);
        eq('rework loops',sum(assigned,'reportReworkCount'),p.reworkLoops);
        eq('in progress task rows',assigned.filter(t=>t.reportInProgress).length,p.inProgress);
        eq('overdue task rows',assigned.filter(t=>t.reportOverdue).length,p.overdue);
        eq('delivery eligible task rows',assigned.filter(t=>t.reportDeliveryEligible).length,p.deliveryEligible);
        eq('on time task rows',assigned.filter(t=>t.reportOnTime).length,p.onTimeCompleted);
        eq('scorecard assigned',sum(m.scorecard.rows,'totalAssigned'),s.totalAssigned);
        eq('scorecard completed',sum(m.scorecard.rows,'completed'),s.completed);
        eq('attendance breaks',sum(m.attendance.daily,'breakSec'),s.breakSec);
        eq('QC creator reviews',sum(m.scorecard.rows,'qcReviews'),s.qcReviews);
        eq('QC creator passed',sum(m.scorecard.rows,'qcPassed'),s.qcPassed);
        eq('QC creator failed',sum(m.scorecard.rows,'qcFailed'),s.qcFailed);
        if (m.shoots.productionSeconds > k.totalSec) issues.push('shoot production exceeds total work');
        return { ok: issues.length === 0, issues };
    }

    window.OneReportEngine = {
        build,
        resolvePeriod,
        resolveScope,
        browserScopeContext,
        resolvePrevPeriod,
        normalizePeriodEntries,
        auditReconciliation,
        contributionKey,
        deriveCategory,
        cleanClient,
        clearCache: () => { _normCache = null; },
        CATEGORIES,
        INTERNAL_CLIENT,
        AGGREGATE_LABEL,
        DEFAULT_SETTINGS,
        _internal: { normalizeLogs, mergedIntervalSeconds, workingDaysBetween, sundaysBetween, officialHolidayIndex, leaveIndex, isJiraKey }
    };
})(typeof window !== 'undefined' ? window : globalThis);
