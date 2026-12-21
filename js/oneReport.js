/**
 * One Report – agency-wide reporting view with Excel / PDF / CSV export.
 *
 * All numbers come from OneReportEngine.build(), which applies role
 * scoping first. Every table, chart and export reads the same model, so the
 * dashboard and downloaded files always agree.
 */
(function (window) {
    'use strict';

    const document = window.document;
    const PANEL_ID = 'view-one-report-panel';
    const BRAND = { name: 'VilPower', product: 'One Desk', primary: '4F46E5', primaryDark: '3730A3', light: 'EEF2FF' };
    const LIBS = {
        exceljs: 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js',
        jspdf: 'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js',
        autotable: 'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js'
    };
    const CHART_COLORS = ['#4F46E5', '#0EA5E9', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#14B8A6', '#64748B', '#84CC16', '#F97316', '#06B6D4'];
    const TABS = [
        ['overview', 'Overview & Charts'],
        ['scorecard', 'Employee Scorecard'],
        ['team', 'Team Summary'],
        ['leaves', 'Leave Summary'],
        ['clients', 'Client Summary'],
        ['matrix', 'Member x Client'],
        ['breakdown', 'Task Breakdown'],
        ['timelog', 'Detailed Time Log'],
        ['performance', 'Task Performance'],
        ['qc', 'QC Report'],
        ['shoots', 'Shoot & Production'],
        ['attendance', 'Attendance'],
        ['decisions', 'Decision Support'],
        ['development', 'Employee Development']
    ];

    const state = {
        period: { mode: 'current_month', month: '', from: '', to: '' },
        filters: { employee: 'all', client: 'all', category: 'all', source: 'all' },
        tab: 'overview',
        logLimit: 200,
        requests: null,
        requestsLoading: false,
        requestsAttempted: false,
        requestsUnsub: null,
        officialLeaves: null,
        officialLeavesLoading: false,
        officialLeavesAttempted: false,
        officialLeavesUnsub: null,
        model: null,
        charts: {},
        rendered: false,
        refreshTimer: null
    };

    // ─────────────────────────────────────────────────────────────
    // Formatting
    // ─────────────────────────────────────────────────────────────

    function esc(v) {
        if (v === null || v === undefined) return '';
        return String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }
    const h2 = sec => (sec / 3600);
    const fmtH = sec => (sec === null || sec === undefined) ? 'N/A' : `${h2(sec).toFixed(2)} h`;
    const fmtHm = sec => {
        const s = Math.max(0, Math.floor(sec || 0));
        return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
    };
    const fmtPct = v => (v === null || v === undefined) ? 'N/A' : `${(v * 100).toFixed(1)}%`;
    const fmtNum = v => (v === null || v === undefined) ? 'N/A' : String(v);
    const fmtTime = ts => ts ? new Date(ts).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }) : '—';
    const fmtDate = s => {
        if (!s) return '—';
        const [y, m, d] = String(s).split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    };
    const $ = id => document.getElementById(id);

    function notify(msg, type) {
        if (typeof window.toast === 'function') window.toast(msg, type || 'info');
        else console[type === 'error' ? 'error' : 'log']('[OneReport]', msg);
    }

    function loadScript(url) {
        loadScript.cache = loadScript.cache || {};
        if (!loadScript.cache[url]) {
            loadScript.cache[url] = new Promise((resolve, reject) => {
                const s = document.createElement('script');
                s.src = url;
                s.async = true;
                s.onload = resolve;
                s.onerror = () => { delete loadScript.cache[url]; reject(new Error('Could not load ' + url)); };
                document.head.appendChild(s);
            });
        }
        return loadScript.cache[url];
    }

    // ─────────────────────────────────────────────────────────────
    // Data
    // ─────────────────────────────────────────────────────────────

    // Official staff list (index.html USERS) – the trusted source for display names.
    function collectStaff() {
        return (Array.isArray(window.USERS) ? window.USERS : []).filter(u => u && u.email);
    }

    // Login profiles from Firebase (names here can be account labels like "Digital Marketing").
    function collectUsers() {
        const list = [];
        if (window.allUsersMap && typeof window.allUsersMap.values === 'function') {
            Array.from(window.allUsersMap.values()).forEach(u => u && u.email && list.push({ email: u.email, name: u.name, role: u.role || u.designation }));
        }
        return list;
    }

    function ensureRequestsLoaded(force = false) {
        if (state.requests && !force) return Promise.resolve(state.requests);
        const rtdb = window.rtdb;
        if (!window.db || !rtdb) return Promise.resolve(null);
        state.requestsLoading = true;
        return new Promise(resolve => {
            let settled = false;
            const timer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    state.requestsLoading = false;
                    resolve(state.requests || null);
                }
            }, 4500);

            const applySnap = snap => {
                const val = (snap && typeof snap.val === 'function' ? snap.val() : snap) || {};
                state.requests = Object.entries(val)
                    .map(([key, r]) => (r && typeof r === 'object' ? { key, ...r } : null))
                    .filter(r => r && (r.type === 'leave' || r.type === 'saturday'));
                state.requestsLoading = false;
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(state.requests);
                } else {
                    refreshReportingViews();
                }
            };

            const handleErr = err => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    console.warn('[OneReport] Leave requests unavailable:', err && err.message);
                    state.requestsLoading = false;
                    resolve(null);
                }
            };

            try {
                if (typeof rtdb.onValue === 'function') {
                    if (state.requestsUnsub) {
                        try { state.requestsUnsub(); } catch (e) { }
                        state.requestsUnsub = null;
                    }
                    state.requestsUnsub = rtdb.onValue(rtdb.ref(window.db, 'worksync/requests'), applySnap, handleErr);
                } else if (typeof rtdb.get === 'function') {
                    rtdb.get(rtdb.ref(window.db, 'worksync/requests'))
                        .then(applySnap)
                        .catch(handleErr);
                } else {
                    handleErr(new Error('No RTDB reader'));
                }
            } catch (e) {
                handleErr(e);
            }
        });
    }

    function ensureOfficialLeavesLoaded(force = false) {
        if (state.officialLeaves && !force) return Promise.resolve(state.officialLeaves);
        const rtdb = window.rtdb;
        if (!window.db || !rtdb) return Promise.resolve(null);
        state.officialLeavesLoading = true;
        return new Promise(resolve => {
            let settled = false;
            const timer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    state.officialLeavesLoading = false;
                    resolve(state.officialLeaves || []);
                }
            }, 4500);

            const applySnap = snap => {
                const val = (snap && typeof snap.val === 'function' ? snap.val() : snap) || {};
                state.officialLeaves = Object.entries(val)
                    .map(([key, h]) => (h && typeof h === 'object' ? { key, ...h } : null))
                    .filter(Boolean);
                state.officialLeavesLoading = false;
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(state.officialLeaves);
                } else {
                    refreshReportingViews();
                }
            };

            const handleErr = err => {
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    console.warn('[OneReport] Official leaves unavailable:', err && err.message);
                    state.officialLeavesLoading = false;
                    resolve([]);
                }
            };

            try {
                if (typeof rtdb.onValue === 'function') {
                    if (state.officialLeavesUnsub) {
                        try { state.officialLeavesUnsub(); } catch (e) { }
                        state.officialLeavesUnsub = null;
                    }
                    state.officialLeavesUnsub = rtdb.onValue(rtdb.ref(window.db, 'worksync/official_leaves'), applySnap, handleErr);
                } else if (typeof rtdb.get === 'function') {
                    rtdb.get(rtdb.ref(window.db, 'worksync/official_leaves'))
                        .then(applySnap)
                        .catch(handleErr);
                } else {
                    handleErr(new Error('No RTDB reader'));
                }
            } catch (e) {
                handleErr(e);
            }
        });
    }

    function loadRequests() {
        if (!window.currentUser?.email) return;
        if (!state.requests && !state.requestsLoading && !state.requestsAttempted && window.db && window.rtdb) {
            state.requestsAttempted = true;
            ensureRequestsLoaded().then(refreshReportingViews);
        }
        if (!state.officialLeaves && !state.officialLeavesLoading && !state.officialLeavesAttempted && window.db && window.rtdb) {
            state.officialLeavesAttempted = true;
            ensureOfficialLeavesLoaded().then(refreshReportingViews);
        }
    }

    function refreshReportingViews() {
        const one = $(PANEL_ID);
        if (one && !one.classList.contains('hidden')) refresh();
        const monthly = $('view-my-monthly-report-panel');
        if (monthly && !monthly.classList.contains('hidden') && window.MyMonthlyReport) window.MyMonthlyReport.refresh();
    }

    function buildModel() {
        const E = window.OneReportEngine;
        if (!E || !window.currentUser) return null;
        const ctx = {
            staff: collectStaff(),
            users: collectUsers(),
            ...E.browserScopeContext(),
            tasks: Array.isArray(window.tasks) ? window.tasks : [],
            timeLogs: Array.isArray(window.allTimeLogs) ? window.allTimeLogs : [],
            attendanceEvents: Array.isArray(window.attendanceEvents) ? window.attendanceEvents : [],
            qcReports: Array.isArray(window.allQcReports) ? window.allQcReports : [],
            jiraProjectMappings: Array.isArray(window.jiraProjectMappings) ? window.jiraProjectMappings : [],
            requests: state.requests,
            officialLeaves: state.officialLeaves
        };
        return E.build(ctx, {
            viewer: { email: window.currentUser.email, role: window.currentUser.role },
            period: state.period,
            filters: state.filters
        });
    }

    // ─────────────────────────────────────────────────────────────
    // Shell
    // ─────────────────────────────────────────────────────────────

    const selectCls = 'w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-sm outline-none focus:ring-4 focus:ring-indigo-500/10';
    const labelCls = 'block text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1';

    function renderShell() {
        const panel = $(PANEL_ID);
        if (!panel) return false;
        const now = new Date();
        const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        if (!state.period.month) state.period.month = thisMonth;

        panel.innerHTML = `
        <div class="bg-white rounded-3xl p-6 border border-slate-200/80 shadow-sm">
            <div class="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div class="flex items-center gap-4">
                    <div class="w-12 h-12 rounded-2xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                        <iconify-icon icon="solar:document-text-bold-duotone" width="28"></iconify-icon>
                    </div>
                    <div>
                        <h3 class="text-xl font-black text-slate-900 tracking-tight">One Report</h3>
                        <p class="text-xs text-slate-500" id="or-subtitle">Agency time, delivery, QC and attendance report</p>
                    </div>
                </div>
                <div class="flex flex-wrap gap-2">
                    <button onclick="OneReport.exportExcel()" id="or-btn-xlsx" class="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold bg-emerald-600 text-white hover:bg-emerald-700 shadow-sm">
                        <iconify-icon icon="vscode-icons:file-type-excel" width="18"></iconify-icon> Excel</button>
                    <button onclick="OneReport.exportPdf()" id="or-btn-pdf" class="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold bg-rose-600 text-white hover:bg-rose-700 shadow-sm">
                        <iconify-icon icon="vscode-icons:file-type-pdf2" width="18"></iconify-icon> PDF</button>
                    <button onclick="OneReport.exportCsv()" class="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold bg-slate-800 text-white hover:bg-slate-900 shadow-sm">
                        <iconify-icon icon="solar:file-text-linear" width="18"></iconify-icon> CSV</button>
                </div>
            </div>

            <div class="mt-5 grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-3 items-end">
                <div>
                    <label class="${labelCls}" for="or-period">Period</label>
                    <select id="or-period" class="${selectCls}" onchange="OneReport.setPeriodMode(this.value)">
                        <option value="current_month">Current month</option>
                        <option value="prev_month">Previous month</option>
                        <option value="month">Month &amp; year</option>
                        <option value="custom">Custom range</option>
                    </select>
                </div>
                <div id="or-month-wrap" class="hidden">
                    <label class="${labelCls}" for="or-month">Month</label>
                    <input type="month" id="or-month" class="${selectCls}" value="${esc(state.period.month)}" onchange="OneReport.setPeriodValue('month', this.value)">
                </div>
                <div id="or-from-wrap" class="hidden">
                    <label class="${labelCls}" for="or-from">From</label>
                    <input type="date" id="or-from" class="${selectCls}" onchange="OneReport.setPeriodValue('from', this.value)">
                </div>
                <div id="or-to-wrap" class="hidden">
                    <label class="${labelCls}" for="or-to">To</label>
                    <input type="date" id="or-to" class="${selectCls}" onchange="OneReport.setPeriodValue('to', this.value)">
                </div>
                <div>
                    <label class="${labelCls}" for="or-employee">Employee</label>
                    <select id="or-employee" class="${selectCls}" onchange="OneReport.setFilter('employee', this.value)"></select>
                </div>
                <div>
                    <label class="${labelCls}" for="or-client">Client</label>
                    <select id="or-client" class="${selectCls}" onchange="OneReport.setFilter('client', this.value)"></select>
                </div>
                <div>
                    <label class="${labelCls}" for="or-category">Task category</label>
                    <select id="or-category" class="${selectCls}" onchange="OneReport.setFilter('category', this.value)"></select>
                </div>
                <div>
                    <label class="${labelCls}" for="or-source">Task source</label>
                    <select id="or-source" class="${selectCls}" onchange="OneReport.setFilter('source', this.value)">
                        <option value="all">Jira + Internal</option>
                        <option value="Jira">Jira</option>
                        <option value="Internal">Internal</option>
                    </select>
                </div>
                <div>
                    <button onclick="OneReport.resetFilters()" class="w-full px-3 py-2 rounded-xl text-sm font-bold border border-slate-200 text-slate-600 hover:bg-slate-50">
                        Reset filters</button>
                </div>
            </div>
            <div id="or-scope" class="mt-3 text-[11px] text-slate-500"></div>
        </div>

        <div id="or-kpis" class="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-7 gap-3"></div>
        <div id="or-notes"></div>

        <div class="bg-white rounded-3xl border border-slate-200/80 shadow-sm">
            <div class="flex gap-1 overflow-x-auto px-4 pt-4 border-b border-slate-100" id="or-tabs">
                ${TABS.map(([id, label]) => `<button data-tab="${id}" onclick="OneReport.switchTab('${id}')"
                    class="or-tab whitespace-nowrap px-4 py-2 text-sm font-semibold rounded-t-xl border-b-2 border-transparent text-slate-500 hover:text-indigo-600">${label}</button>`).join('')}
            </div>
            <div id="or-tab-body" class="p-5"></div>
        </div>`;
        state.rendered = true;
        syncPeriodInputs();
        return true;
    }

    function syncPeriodInputs() {
        const mode = state.period.mode;
        if ($('or-period')) $('or-period').value = mode;
        $('or-month-wrap') && $('or-month-wrap').classList.toggle('hidden', mode !== 'month');
        $('or-from-wrap') && $('or-from-wrap').classList.toggle('hidden', mode !== 'custom');
        $('or-to-wrap') && $('or-to-wrap').classList.toggle('hidden', mode !== 'custom');
        if ($('or-month')) $('or-month').value = state.period.month || '';
        if ($('or-from')) $('or-from').value = state.period.from || '';
        if ($('or-to')) $('or-to').value = state.period.to || '';
    }

    function fillSelect(id, allLabel, items, current) {
        const el = $(id);
        if (!el) return;
        el.innerHTML = (allLabel ? `<option value="all">${esc(allLabel)}</option>` : '') +
            items.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
        el.value = items.some(([v]) => v === current) ? current : 'all';
    }

    // ─────────────────────────────────────────────────────────────
    // Render
    // ─────────────────────────────────────────────────────────────

    function refresh() {
        clearTimeout(state.refreshTimer);
        state.refreshTimer = setTimeout(render, 150);
    }

    function render() {
        if (!$(PANEL_ID)) return;
        if (!state.rendered || !$('or-kpis')) renderShell();
        loadRequests();
        const m = buildModel();
        state.model = m;
        if (!m) {
            $('or-tab-body').innerHTML = '<p class="text-sm text-slate-400 p-8 text-center">Sign in to view reports.</p>';
            return;
        }
        // The engine may have dropped an out-of-scope employee filter.
        state.filters.employee = m.filters.employee;

        const empOptions = m.options.employees.map(e => [e.email, e.name]);
        fillSelect('or-employee', m.scope.level === 'employee' ? null : 'All employees', empOptions, m.filters.employee);
        if (m.scope.level === 'employee' && $('or-employee')) $('or-employee').disabled = true;
        fillSelect('or-client', 'All clients', m.options.clients.map(c => [c, c]), m.filters.client);
        fillSelect('or-category', 'All categories', m.options.categories.map(c => [c, c]), m.filters.category);
        if ($('or-source')) $('or-source').value = m.filters.source;

        const scopeText = {
            admin: 'Admin access – all employees',
            manager: 'Manager access – all team members',
            lead: 'Team lead access – you and your direct reports',
            employee: 'Employee access – your own report only'
        }[m.scope.level] || '';
        $('or-subtitle').textContent = `${m.period.label} · ${fmtDate(m.period.fromStr)} – ${fmtDate(m.period.toStr)}`;
        $('or-scope').innerHTML = `<iconify-icon icon="solar:shield-user-linear" class="align-middle"></iconify-icon> ${esc(scopeText)}`;

        renderKpis(m);
        renderNotes(m);
        renderTab();
    }

    function kpiCard(label, value, sub, icon, color) {
        return `<div class="bg-white rounded-2xl p-4 border border-slate-200/80 shadow-sm">
            <div class="flex items-center justify-between">
                <span class="text-[10px] font-bold uppercase tracking-wider text-slate-400">${esc(label)}</span>
                <iconify-icon icon="${icon}" width="18" class="${color}"></iconify-icon>
            </div>
            <div class="mt-2 text-xl font-black text-slate-900">${esc(value)}</div>
            ${sub ? `<div class="text-[11px] text-slate-400 mt-0.5">${esc(sub)}</div>` : ''}
        </div>`;
    }

    function renderKpis(m) {
        const k = m.kpis;
        const qcSub = k.qcPassRate === null ? 'No decided creator QC outcomes' : `${fmtPct(k.qcPassRate)} creator pass rate`;
        $('or-kpis').innerHTML = [
            kpiCard('Total logged', fmtH(k.totalSec), `${k.timeEntries} sessions`, 'solar:clock-circle-bold-duotone', 'text-indigo-500'),
            kpiCard('Client delivery', fmtH(k.clientSec), fmtPct(k.totalSec ? k.clientSec / k.totalSec : null) + ' of total', 'solar:case-round-bold-duotone', 'text-sky-500'),
            kpiCard('Internal', fmtH(k.internalSec), null, 'solar:home-2-bold-duotone', 'text-slate-500'),
            kpiCard('Business dev.', fmtH(k.bdSec), null, 'solar:graph-up-bold-duotone', 'text-emerald-500'),
            kpiCard('Team capacity', fmtH(k.capacitySec), m.period.inProgress ? `to ${fmtDate(m.period.capacityToStr)}` : `${m.settings.hoursPerDay}h / working day`, 'solar:users-group-rounded-bold-duotone', 'text-violet-500'),
            kpiCard('Utilization', fmtPct(k.utilization), 'logged ÷ capacity', 'solar:chart-2-bold-duotone', 'text-amber-500'),
            kpiCard('Employees', fmtNum(k.employeeCount), null, 'solar:user-id-bold-duotone', 'text-indigo-500'),
            kpiCard('Active clients', fmtNum(k.activeClients), null, 'solar:buildings-2-bold-duotone', 'text-sky-500'),
            kpiCard('Time entries', fmtNum(k.timeEntries), k.aggregateEntries ? `+${k.aggregateEntries} historical aggregate` : null, 'solar:list-check-bold-duotone', 'text-slate-500'),
            kpiCard('Assigned tasks', fmtNum(k.assigned), null, 'solar:clipboard-list-bold-duotone', 'text-violet-500'),
            kpiCard('Completed', fmtNum(k.completed), null, 'solar:check-circle-bold-duotone', 'text-emerald-500'),
            kpiCard('Pending', fmtNum(k.pending), null, 'solar:hourglass-bold-duotone', 'text-amber-500'),
            kpiCard('QC pass / fail', k.qcPassed === null ? 'N/A' : `${k.qcPassed} / ${k.qcFailed}`, qcSub, 'solar:shield-check-bold-duotone', 'text-emerald-500'),
            kpiCard('Rework count', fmtNum(k.reworkCount), 'Tasks needing rework', 'solar:restart-bold-duotone', 'text-rose-500')
        ].join('');
    }

    function renderNotes(m) {
        $('or-notes').innerHTML = m.notes.length ? `<div class="rounded-2xl bg-amber-50 border border-amber-100 px-4 py-3 text-xs text-amber-800 space-y-0.5">
            ${m.notes.map(n => `<div>• ${esc(n)}</div>`).join('')}</div>` : '';
    }

    function table(headers, rows, opts) {
        opts = opts || {};
        if (!rows.length) return `<div class="p-10 text-center text-sm text-slate-400">${esc(opts.empty || 'No data for the selected filters.')}</div>`;
        const th = headers.map((h, i) => `<th class="px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-500 ${opts.right && opts.right.includes(i) ? 'text-right' : 'text-left'} whitespace-nowrap">${esc(h)}</th>`).join('');
        const body = rows.map(r => `<tr class="border-t border-slate-100 hover:bg-slate-50/60">${r.map((c, i) =>
            `<td class="px-3 py-2 text-[13px] text-slate-700 ${opts.right && opts.right.includes(i) ? 'text-right tabular-nums' : ''}">${c}</td>`).join('')}</tr>`).join('');
        const foot = opts.foot ? `<tfoot><tr class="border-t-2 border-slate-200 bg-slate-50 font-bold">${opts.foot.map((c, i) =>
            `<td class="px-3 py-2 text-[13px] text-slate-900 ${opts.right && opts.right.includes(i) ? 'text-right tabular-nums' : ''}">${c}</td>`).join('')}</tr></tfoot>` : '';
        return `<div class="overflow-x-auto rounded-2xl border border-slate-100"><table class="w-full"><thead class="bg-slate-50"><tr>${th}</tr></thead><tbody>${body}</tbody>${foot}</table></div>`;
    }

    function switchTab(tab) {
        state.tab = tab;
        renderTab();
    }

    function renderTab() {
        const m = state.model;
        if (!m) return;
        document.querySelectorAll('#or-tabs .or-tab').forEach(b => {
            const on = b.dataset.tab === state.tab;
            b.classList.toggle('text-indigo-600', on);
            b.classList.toggle('border-indigo-600', on);
            b.classList.toggle('text-slate-500', !on);
        });
        destroyCharts();
        const body = $('or-tab-body');
        const r = {
            overview: renderOverview,
            scorecard: renderScorecard,
            team: renderTeam,
            leaves: renderLeaveSummary,
            clients: renderClients,
            matrix: renderMatrix,
            breakdown: renderBreakdown,
            timelog: renderTimeLog,
            performance: renderPerformance,
            qc: renderQc,
            shoots: renderShoots,
            attendance: renderAttendance,
            decisions: renderDecisionSupport,
            development: renderEmployeeDevelopment
        }[state.tab] || renderOverview;
        body.innerHTML = r(m);
        if (state.tab === 'overview') drawCharts(m);
    }

    function resolvePeriodJiraKey(m) {
        if (m.period.isFullMonth && m.period.fromStr) {
            const [y, mo] = m.period.fromStr.split('-').map(Number);
            const mappings = Array.isArray(window.jiraProjectMappings) ? window.jiraProjectMappings : [];
            const match = mappings.find(mp => Number(mp.month) === mo && (mp.year === 'all' || !mp.year || Number(mp.year) === y) && mp.projectKey);
            if (match) return String(match.projectKey).toUpperCase();
            return new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'short' }).toUpperCase();
        }
        return (window.JIRA && window.JIRA.projectKey) ? String(window.JIRA.projectKey).toUpperCase() : 'ALL';
    }

    function renderScorecard(m) {
        const sc = m.scorecard || { summary: {}, rows: [], periodStatus: 'Reporting Period' };
        const s = sc.summary || {};
        const prev = s.comparison || {};
        const isAll = m.filters.employee === 'all';
        const singleRow = !isAll && sc.rows.length === 1 ? sc.rows[0] : null;
        const empName = singleRow ? singleRow.employee : (isAll ? 'All Employees' : ((m.options.employees.find(e => e.email === m.filters.employee) || {}).name || m.filters.employee));
        const empRole = singleRow ? (singleRow.role || 'Team Member') : `${m.kpis.employeeCount} team member${m.kpis.employeeCount === 1 ? '' : 's'} in scope`;

        const statusBadgeCls = sc.periodStatus === 'Completed Period'
            ? 'bg-purple-50 text-purple-700 border-purple-200'
            : sc.periodStatus === 'In-Progress Period'
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-indigo-50 text-indigo-700 border-indigo-200';

        const lastUpdatedStr = new Date(m.generatedAt || Date.now()).toLocaleString('en-US', {
            day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true
        });
        const jiraKey = resolvePeriodJiraKey(m);

        const banner = `
            <div class="bg-slate-50/90 rounded-2xl px-4 py-3 border border-slate-200/70 flex flex-col xl:flex-row items-start xl:items-center justify-between gap-2.5 text-xs mb-5">
                <div class="flex items-center gap-2.5 flex-wrap">
                    <div class="flex items-center gap-1.5 text-slate-600">
                        <span class="font-bold text-slate-400 uppercase text-[10px] tracking-wider">Reporting Period:</span>
                        <strong class="text-slate-800 font-bold">${esc(m.period.label)} (${esc(m.period.fromStr)} – ${esc(m.period.toStr)})</strong>
                    </div>
                    <span class="text-slate-300 hidden sm:inline">|</span>
                    <div class="flex items-center gap-1.5 text-slate-600">
                        <span class="font-bold text-slate-400 uppercase text-[10px] tracking-wider">Employee:</span>
                        <strong class="text-purple-700 font-bold">${esc(empName)}</strong>
                        <span class="text-slate-500 text-[11px]">(${esc(empRole)})</span>
                    </div>
                    <span class="text-slate-300 hidden sm:inline">|</span>
                    <span class="px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider border ${statusBadgeCls}">
                        ${esc(sc.periodStatus || 'Reporting Period')}
                    </span>
                </div>
                <div class="flex items-center gap-3 flex-wrap text-slate-500 text-[11px]">
                    <span class="flex items-center gap-1 font-medium">
                        <iconify-icon icon="solar:clock-circle-linear" width="13" class="text-slate-400"></iconify-icon>
                        Last Updated: ${esc(lastUpdatedStr)} (Asia/Kolkata)
                    </span>
                    <span class="flex items-center gap-1.5 text-emerald-700 font-semibold bg-emerald-50 px-2.5 py-0.5 rounded-lg border border-emerald-200/80">
                        <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                        Jira Synced: ${esc(jiraKey)}
                    </span>
                </div>
            </div>`;

        const compCompletedSub = prev.hasPrevData && prev.deltaCompleted !== null
            ? `${prev.deltaCompleted >= 0 ? '+' : ''}${prev.deltaCompleted} vs comparable period`
            : 'Completed in period';
        const compWorkSub = prev.hasPrevData && prev.deltaWorkPct !== null
            ? `${prev.deltaWorkPct >= 0 ? '+' : ''}${prev.deltaWorkPct}% vs comparable period`
            : `${m.kpis.timeEntries} work sessions`;
        const attSub = m.period.inProgress
            ? `${s.absentDays} unverified so far, ${s.lateArrivals} late`
            : `${s.absentDays} unverified, ${s.lateArrivals} late`;
        const qcSub = s.qcRating !== null
            ? `Avg rating: ${Number(s.qcRating).toFixed(1)}/5.0`
            : (s.qcReviews ? `${s.qcPassed} pass / ${s.qcFailed} fail` : 'No QC evaluations');

        const cards = [
            { label: 'Total Assigned Tasks', val: fmtNum(s.totalAssigned || 0), sub: `${s.jiraAssigned || 0} Jira + ${s.internalAssigned || 0} Internal`, icon: 'solar:clipboard-list-bold-duotone', color: 'text-purple-600 bg-purple-50' },
            { label: 'Jira Assigned Tasks', val: fmtNum(s.jiraAssigned || 0), sub: 'Client deliverables', icon: 'solar:widget-bold-duotone', color: 'text-indigo-600 bg-indigo-50' },
            { label: 'Internal Assigned Tasks', val: fmtNum(s.internalAssigned || 0), sub: 'Learning, meetings, admin', icon: 'solar:document-text-bold-duotone', color: 'text-fuchsia-600 bg-fuchsia-50' },
            { label: 'Completed Tasks', val: fmtNum(s.completed || 0), sub: compCompletedSub, icon: 'solar:check-circle-bold-duotone', color: 'text-emerald-600 bg-emerald-50' },
            { label: 'Pending Tasks', val: fmtNum(s.pending || 0), sub: `${s.inProgress || 0} currently in-progress`, icon: 'solar:hourglass-bold-duotone', color: 'text-amber-600 bg-amber-50' },
            { label: 'In-Progress Tasks', val: fmtNum(s.inProgress || 0), sub: 'Active work in pipeline', icon: 'solar:stopwatch-play-bold-duotone', color: 'text-blue-600 bg-blue-50' },
            { label: 'Rework Tasks', val: fmtNum(s.rework || 0), sub: `${s.reworkLoops || 0} total rework loops`, icon: 'solar:refresh-circle-bold-duotone', color: 'text-rose-600 bg-rose-50' },
            { label: 'Total Working Hours', val: `${Number(s.loggedHours || 0).toFixed(1)}h`, sub: compWorkSub, icon: 'solar:clock-circle-bold-duotone', color: 'text-purple-600 bg-purple-50' },
            { label: 'Attendance Days', val: `${s.presentDays || 0} / ${s.workingDays || 0}`, sub: attSub, icon: 'solar:calendar-check-bold-duotone', color: 'text-teal-600 bg-teal-50' },
            { label: 'Total Break Time', val: fmtHm(s.breakSec || 0), sub: `Avg ${s.avgDailyBreakMins || 0}m / present day`, icon: 'solar:cup-bold-duotone', color: 'text-orange-600 bg-orange-50' },
            { label: 'QC Score', val: s.qcScore !== null && s.qcScore !== undefined ? `${s.qcScore}%` : 'N/A', sub: qcSub, icon: 'solar:shield-check-bold-duotone', color: 'text-violet-600 bg-violet-50' },
            { label: 'Delivery Score', val: s.deliveryScore !== null && s.deliveryScore !== undefined ? `${s.deliveryScore}%` : 'N/A', sub: s.deliveryEligible ? `${s.deliveryEligible} completions with recorded deadlines` : 'No verifiable deadlines', icon: 'solar:rocket-bold-duotone', color: 'text-emerald-600 bg-emerald-50' }
        ];

        const cardsHtml = `
            <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-3.5 mb-6">
                ${cards.map(c => `
                    <div class="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm hover:shadow-md transition-all flex flex-col justify-between">
                        <div class="flex items-center justify-between gap-2">
                            <span class="text-xs font-semibold text-slate-500 leading-snug">${esc(c.label)}</span>
                            <div class="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 ${c.color}">
                                <iconify-icon icon="${c.icon}" width="18"></iconify-icon>
                            </div>
                        </div>
                        <div class="mt-3">
                            <p class="text-2xl font-black text-slate-900 tracking-tight">${esc(c.val)}</p>
                            <p class="text-[11px] font-medium text-slate-400 mt-0.5 truncate" title="${esc(c.sub)}">${esc(c.sub)}</p>
                        </div>
                    </div>`).join('')}
            </div>`;

        if (!isAll) {
            const backBtn = m.scope.level !== 'employee'
                ? `<div class="mb-4 flex items-center justify-between">
                        <h4 class="text-xs font-black uppercase tracking-wider text-slate-500">Individual Employee Breakdown</h4>
                        <button type="button" onclick="OneReport.setFilter('employee', 'all')"
                            class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-100 hover:bg-indigo-50 text-slate-700 hover:text-indigo-700 transition-all cursor-pointer">
                            <iconify-icon icon="solar:users-group-rounded-bold" width="14"></iconify-icon>
                            Show All Employees
                        </button>
                   </div>`
                : '';

            const teamRow = m.team[0];
            const topClientsHtml = m.clients.length
                ? m.clients.slice(0, 6).map(c => `
                    <div class="flex items-center justify-between py-2 border-b border-slate-100 last:border-0 text-xs">
                        <span class="font-semibold text-slate-800 truncate pr-2">${esc(c.client)}</span>
                        <span class="font-bold text-slate-600 tabular-nums whitespace-nowrap">${esc(fmtH(c.seconds))} <span class="text-slate-400 font-normal">(${esc(fmtPct(c.share))})</span></span>
                    </div>`).join('')
                : '<p class="text-xs text-slate-400 py-4 text-center">No client hours logged in this period.</p>';

            const detailSplit = `
                ${backBtn}
                <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
                    <div class="rounded-2xl border border-slate-100 p-4 bg-slate-50/40">
                        <h4 class="text-xs font-black uppercase tracking-wider text-slate-500 mb-3">Client & Work-Type Time Allocation</h4>
                        <div class="grid grid-cols-3 gap-2.5 mb-3">
                            <div class="rounded-xl bg-white p-2.5 border border-slate-100">
                                <div class="text-[10px] font-bold uppercase text-slate-400">Client</div>
                                <div class="text-sm font-black text-indigo-600">${esc(fmtH(m.kpis.clientSec))}</div>
                            </div>
                            <div class="rounded-xl bg-white p-2.5 border border-slate-100">
                                <div class="text-[10px] font-bold uppercase text-slate-400">Internal</div>
                                <div class="text-sm font-black text-slate-700">${esc(fmtH(m.kpis.internalSec))}</div>
                            </div>
                            <div class="rounded-xl bg-white p-2.5 border border-slate-100">
                                <div class="text-[10px] font-bold uppercase text-slate-400">Business Dev.</div>
                                <div class="text-sm font-black text-emerald-600">${esc(fmtH(m.kpis.bdSec))}</div>
                            </div>
                        </div>
                        <div class="bg-white rounded-xl border border-slate-100 px-3 py-1">${topClientsHtml}</div>
                    </div>
                    <div class="rounded-2xl border border-slate-100 p-4 bg-slate-50/40">
                        <h4 class="text-xs font-black uppercase tracking-wider text-slate-500 mb-3">Delivery, Quality & Capacity Snapshot</h4>
                        <div class="grid grid-cols-2 gap-2.5">
                            <div class="rounded-xl bg-white p-3 border border-slate-100">
                                <div class="text-[10px] font-bold uppercase text-slate-400">On-Time Completions</div>
                                <div class="text-sm font-black text-emerald-700">${esc(s.deliveryEligible ? `${s.onTimeCompleted || 0} / ${s.deliveryEligible}` : 'N/A')}</div>
                            </div>
                            <div class="rounded-xl bg-white p-3 border border-slate-100">
                                <div class="text-[10px] font-bold uppercase text-slate-400">Overdue Open Tasks</div>
                                <div class="text-sm font-black text-rose-600">${esc(fmtNum(s.overdue || 0))}</div>
                            </div>
                            <div class="rounded-xl bg-white p-3 border border-slate-100">
                                <div class="text-[10px] font-bold uppercase text-slate-400">QC Pass / Fail</div>
                                <div class="text-sm font-black text-slate-800">${esc(s.qcReviews ? `${s.qcPassed} / ${s.qcFailed}` : 'N/A')}</div>
                            </div>
                            <div class="rounded-xl bg-white p-3 border border-slate-100">
                                <div class="text-[10px] font-bold uppercase text-slate-400">Leave Days / Capacity</div>
                                <div class="text-sm font-black text-slate-800">${esc(teamRow ? `${fmtNum(teamRow.leaveDays)}d · ${fmtH(teamRow.availableSec)}` : 'N/A')}</div>
                            </div>
                        </div>
                    </div>
                </div>`;
            return banner + cardsHtml + detailSplit;
        }

        const rowsHtml = sc.rows.map(r => {
            const qcLabel = r.qcScore !== null ? `${r.qcScore}%${r.qcRating !== null ? ` (${r.qcRating.toFixed(1)}★)` : ''}` : 'N/A';
            const delLabel = r.deliveryScore !== null ? `${r.deliveryScore}%` : 'N/A';
            const attLabel = `${r.presentDays} / ${r.workingDays}${r.lateArrivals ? ` (${r.lateArrivals}L)` : ''}`;
            return [
                `<div class="font-semibold text-slate-900">${esc(r.employee)}</div><div class="text-[11px] text-slate-400">${esc(r.role)}</div>`,
                r.totalAssigned,
                r.jiraAssigned,
                r.internalAssigned,
                r.completed,
                r.pending,
                r.inProgress,
                `${r.rework} (${r.reworkLoops})`,
                `${r.loggedHours.toFixed(1)}h`,
                attLabel,
                fmtHm(r.breakSec),
                qcLabel,
                delLabel,
                `<div class="flex flex-wrap gap-1"><button type="button" onclick="OneReport.setFilter('employee', '${esc(r.email)}')" class="px-2.5 py-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-[11px] font-bold cursor-pointer">View</button><button type="button" data-email="${esc(r.email)}" onclick="OneReport.openMonthlyReport(this.dataset.email)" class="px-2.5 py-1 rounded-lg border border-indigo-200 text-indigo-700 text-[11px] font-bold cursor-pointer">Monthly Report</button></div>`
            ];
        });

        const foot = [
            'Total / Avg',
            s.totalAssigned || 0,
            s.jiraAssigned || 0,
            s.internalAssigned || 0,
            s.completed || 0,
            s.pending || 0,
            s.inProgress || 0,
            `${s.rework || 0} (${s.reworkLoops || 0})`,
            `${Number(s.loggedHours || 0).toFixed(1)}h`,
            `${s.presentDays || 0} / ${s.workingDays || 0}`,
            fmtHm(s.breakSec || 0),
            s.qcScore !== null && s.qcScore !== undefined ? `${s.qcScore}%` : 'N/A',
            s.deliveryScore !== null && s.deliveryScore !== undefined ? `${s.deliveryScore}%` : 'N/A',
            ''
        ];

        const tbl = `
            <div class="mt-2">
                <div class="flex items-center justify-between mb-3">
                    <h4 class="text-xs font-black uppercase tracking-wider text-slate-500">Employee Monthly Scorecard Breakdown (${sc.rows.length})</h4>
                    <span class="text-[11px] text-slate-400">Click "View" on any employee to inspect their individual 12-card scorecard</span>
                </div>
                ${table(
                    ['Employee', 'Total', 'Jira', 'Internal', 'Completed', 'Pending', 'In Prog.', 'Rework (Loops)', 'Hours', 'Attendance', 'Break Time', 'QC Score', 'Delivery', 'Action'],
                    rowsHtml,
                    { right: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], foot }
                )}
            </div>`;

        return banner + cardsHtml + tbl;
    }

    function canManageOneReportLeaves() {
        return (typeof window.isAdmin === 'function' && window.isAdmin()) ||
            (typeof window.isManager === 'function' && window.isManager()) ||
            (typeof window.isLeaveOrganiser === 'function' && window.isLeaveOrganiser());
    }

    function renderLeaveSummary(m) {
        const ls = m.leavesSummary || { sundays: [], officialLeaves: [], entries: [], perEmployee: [] };
        const canManage = canManageOneReportLeaves();
        const totalLeaveDays = ls.perEmployee.reduce((s, r) => s + (r.leaveDays || 0), 0);
        const totalSatOff = ls.perEmployee.reduce((s, r) => s + (r.saturdayOffDays || 0), 0);
        const periodFrom = esc(m.period.fromStr || '');
        const periodTo = esc(m.period.toStr || '');

        const actionBar = canManage ? `
            <div class="flex flex-wrap items-center gap-2">
                <button type="button" onclick="window.openTeamLeaveModal && window.openTeamLeaveModal({ defaultDate: '${periodFrom}', periodStart: '${periodFrom}', periodEnd: '${periodTo}' })"
                    class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-700 shadow-sm cursor-pointer">
                    <iconify-icon icon="solar:user-plus-bold" width="15"></iconify-icon> Add Team Leave
                </button>
                <button type="button" onclick="window.openOfficialLeaveModal && window.openOfficialLeaveModal({ defaultDate: '${periodFrom}' })"
                    class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-violet-600 text-white hover:bg-violet-700 shadow-sm cursor-pointer">
                    <iconify-icon icon="solar:calendar-add-bold" width="15"></iconify-icon> Add Official Leave
                </button>
            </div>` : '';

        const headerBanner = `
            <div class="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-5 p-4 rounded-2xl bg-slate-50 border border-slate-200/70">
                <div class="flex flex-wrap items-center gap-3">
                    <div class="px-3 py-2 rounded-xl bg-white border border-rose-200/80">
                        <div class="text-[10px] font-bold uppercase tracking-wider text-rose-500">Sundays (Office Complete Leave)</div>
                        <div class="text-sm font-black text-slate-900">${ls.sundays.length} Sunday${ls.sundays.length === 1 ? '' : 's'} · Always Off</div>
                    </div>
                    <div class="px-3 py-2 rounded-xl bg-white border border-violet-200/80">
                        <div class="text-[10px] font-bold uppercase tracking-wider text-violet-600">Official Leaves</div>
                        <div class="text-sm font-black text-slate-900">${ls.officialLeaves.length} holiday${ls.officialLeaves.length === 1 ? '' : 's'} (${ls.capOfficialHolidayDays || 0} working day${(ls.capOfficialHolidayDays || 0) === 1 ? '' : 's'})</div>
                    </div>
                    <div class="px-3 py-2 rounded-xl bg-white border border-amber-200/80">
                        <div class="text-[10px] font-bold uppercase tracking-wider text-amber-600">Team Leave Days</div>
                        <div class="text-sm font-black text-slate-900">${totalLeaveDays} day${totalLeaveDays === 1 ? '' : 's'}${totalSatOff ? ` · ${totalSatOff} Sat Off` : ''}</div>
                    </div>
                </div>
                ${actionBar}
            </div>`;

        const officialListHtml = ls.officialLeaves.length
            ? `<div class="mb-5 rounded-2xl border border-violet-100 bg-violet-50/40 p-4">
                <div class="flex items-center justify-between mb-2">
                    <h4 class="text-xs font-black uppercase tracking-wider text-violet-700">Official Leaves in ${esc(m.period.label)}</h4>
                    <span class="text-[11px] text-violet-600">Excluded from team working days &amp; available hours</span>
                </div>
                <div class="flex flex-wrap gap-2">
                    ${ls.officialLeaves.map(h => {
                        const dateLabel = h.endDate && h.endDate !== h.date ? `${fmtDate(h.date)} – ${fmtDate(h.endDate)}` : fmtDate(h.date);
                        const editBtn = canManage && h.key
                            ? `<button type="button" onclick="window.openOfficialLeaveModal && window.openOfficialLeaveModal({ key: '${esc(h.key)}' })" class="ml-1 text-violet-600 hover:text-violet-900 cursor-pointer" title="Edit Official Leave">✏️</button>`
                            : '';
                        return `<span class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-violet-200 text-xs font-semibold text-violet-900 shadow-2xs">
                            <span class="w-2 h-2 rounded-full bg-violet-500"></span>
                            <span>${esc(h.title)}</span>
                            <span class="text-violet-500 font-normal">(${esc(dateLabel)})</span>
                            ${editBtn}
                        </span>`;
                    }).join('')}
                </div>
            </div>`
            : `<div class="mb-5 rounded-2xl border border-slate-100 bg-slate-50/50 px-4 py-3 text-xs text-slate-500 flex items-center justify-between">
                <span>No official leaves added for ${esc(m.period.label)}. Every Sunday (${ls.sundays.map(s => fmtDate(s)).join(', ') || 'none'}) is automatically marked as office complete leave.</span>
            </div>`;

        const empRows = ls.perEmployee.map(r => {
            const details = r.entries.length
                ? r.entries.map(e => {
                    const dr = e.toDate && e.toDate !== e.fromDate ? `${fmtDate(e.fromDate)}–${fmtDate(e.toDate)}` : fmtDate(e.fromDate);
                    return `<span class="inline-block mr-1.5 mb-1 px-2 py-0.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200/70 text-[11px]">${esc(dr)} · ${esc(e.leaveType)} (${e.days}d)</span>`;
                }).join('')
                : '<span class="text-slate-300">–</span>';
            return [
                `<div class="font-semibold text-slate-900">${esc(r.employee)}</div><div class="text-[11px] text-slate-400">${esc(r.role)}</div>`,
                r.workingDays,
                r.officialLeaveDays || 0,
                r.saturdayOffDays || 0,
                fmtNum(r.leaveDays),
                fmtH(r.availableSec),
                details
            ];
        });
        const totalAvail = ls.perEmployee.reduce((s, r) => s + r.availableSec, 0);
        const empSummaryTable = table(
            ['Employee', 'Working days', 'Official leaves', 'Saturday off', 'Leave days', 'Available hours', 'Approved leave breakdown'],
            empRows,
            {
                right: [1, 2, 3, 4, 5],
                foot: ['Total', '', '', '', totalLeaveDays, fmtH(totalAvail), '']
            }
        );

        const entriesRows = ls.entries.map(e => {
            const dr = e.toDate && e.toDate !== e.fromDate ? `${fmtDate(e.fromDate)} – ${fmtDate(e.toDate)}` : fmtDate(e.fromDate);
            const statusCls = e.status === 'approved' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700';
            const editCell = canManage && e.key
                ? `<button type="button" onclick="window.openEditLeaveOrgModal && window.openEditLeaveOrgModal('${esc(e.key)}')" class="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-indigo-50 hover:text-indigo-700 text-[11px] font-bold cursor-pointer">Edit</button>`
                : '–';
            return [
                esc(dr),
                esc(e.employee),
                esc(e.leaveType),
                esc(e.durationLabel),
                e.days,
                `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold capitalize ${statusCls}">${esc(e.status)}</span>`,
                `<div class="max-w-[260px] text-[12px] text-slate-600">${esc(e.reason || '–')}</div>`,
                editCell
            ];
        });

        const entriesBlock = `
            <div class="mt-6">
                <h4 class="text-xs font-black uppercase tracking-wider text-slate-500 mb-3">Team Leave Entries (${ls.entries.length})</h4>
                ${table(
                    ['Date(s)', 'Employee', 'Type', 'Duration', 'Working days', 'Status', 'Reason', 'Action'],
                    entriesRows,
                    { right: [4], empty: 'No team leaves recorded for this period. Click "Add Team Leave" above to add leaves for last month or any date.' }
                )}
            </div>`;

        return headerBanner + officialListHtml + empSummaryTable + entriesBlock;
    }

    function renderTeam(m) {
        const t = m.team;
        const tot = t.reduce((a, r) => ({ av: a.av + r.availableSec, lg: a.lg + r.loggedSec, cl: a.cl + r.clientSec, in: a.in + r.internalSec, bd: a.bd + r.bdSec, lv: a.lv === null || r.leaveDays === null ? null : a.lv + r.leaveDays }), { av: 0, lg: 0, cl: 0, in: 0, bd: 0, lv: 0 });
        return table(['Employee', 'Available', 'Logged', 'Client', 'Internal', 'Business dev.', 'Leave days', 'Utilization'],
            t.map(r => [`<div class="font-semibold text-slate-900">${esc(r.employee)}</div><div class="text-[11px] text-slate-400">${esc(r.role)}</div>`,
                fmtH(r.availableSec), fmtH(r.loggedSec), fmtH(r.clientSec), fmtH(r.internalSec), fmtH(r.bdSec), fmtNum(r.leaveDays), utilBadge(r.utilization)]),
            { right: [1, 2, 3, 4, 5, 6, 7], foot: ['Total', fmtH(tot.av), fmtH(tot.lg), fmtH(tot.cl), fmtH(tot.in), fmtH(tot.bd), fmtNum(tot.lv), fmtPct(tot.av > 0 ? tot.lg / tot.av : null)] });
    }

    function utilBadge(u) {
        if (u === null) return '<span class="text-slate-400">N/A</span>';
        const c = u >= 0.85 ? 'bg-emerald-50 text-emerald-700' : u >= 0.6 ? 'bg-amber-50 text-amber-700' : 'bg-rose-50 text-rose-700';
        return `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold ${c}">${fmtPct(u)}</span>`;
    }

    function renderClients(m) {
        return table(['Client', 'Total hours', '% of team hours', 'Employees', 'Top task category'],
            m.clients.map(c => [esc(c.client), fmtH(c.seconds), fmtPct(c.share), c.employeeCount, esc(c.topCategory)]),
            { right: [1, 2, 3], foot: ['Total', fmtH(m.kpis.totalSec), m.kpis.totalSec ? '100.0%' : 'N/A', '', ''] });
    }

    function renderMatrix(m) {
        const cols = m.matrix.clients;
        const colTot = cols.map(c => m.matrix.rows.reduce((s, r) => s + r.cells[c], 0));
        const cell = s => s ? h2(s).toFixed(2) : '<span class="text-slate-300">–</span>';
        return table(['Employee', ...cols, 'Total'],
            m.matrix.rows.map(r => [esc(r.employee), ...cols.map(c => cell(r.cells[c])), `<b>${h2(r.total).toFixed(2)}</b>`]),
            { right: cols.map((_, i) => i + 1).concat([cols.length + 1]), foot: ['Total', ...colTot.map(s => h2(s).toFixed(2)), h2(m.kpis.totalSec).toFixed(2)], empty: 'No time logged for the selected filters.' }) +
            '<p class="text-[11px] text-slate-400 mt-2">Values in hours.</p>';
    }

    function renderBreakdown(m) {
        const cats = Object.entries(m.categoryTotals).sort((a, b) => b[1] - a[1]);
        const summary = cats.length ? `<div class="flex flex-wrap gap-2 mb-4">${cats.map(([c, s]) =>
            `<span class="px-3 py-1 rounded-full bg-indigo-50 text-indigo-700 text-xs font-semibold">${esc(c)} · ${fmtH(s)} · ${fmtPct(m.kpis.totalSec ? s / m.kpis.totalSec : null)}</span>`).join('')}</div>` : '';
        return summary + table(['Task category', 'Employee', 'Client', 'Total hours', '% of total'],
            m.taskBreakdown.map(r => [esc(r.category), esc(r.employee), esc(r.client), fmtH(r.seconds), fmtPct(r.share)]),
            { right: [3, 4], foot: ['Total', '', '', fmtH(m.kpis.totalSec), m.kpis.totalSec ? '100.0%' : 'N/A'] });
    }

    function attendanceByEmailDate(m) {
        const map = new Map();
        ((m.attendance && m.attendance.daily) || []).forEach(d => {
            if (d && d.email && d.date) map.set(`${d.email}|${d.date}`, d);
        });
        return map;
    }

    function renderTimeLog(m) {
        const rows = m.entries.slice(0, state.logLimit);
        const attMap = attendanceByEmailDate(m);
        const more = m.entries.length > rows.length
            ? `<div class="text-center mt-3"><button onclick="OneReport.showMoreLogs()" class="px-4 py-2 rounded-xl text-sm font-semibold border border-slate-200 hover:bg-slate-50">Show more (${rows.length} of ${m.entries.length})</button></div>` : '';
        return table(['Date', 'Employee', 'Client', 'Task ID', 'Source', 'Category', 'Description', 'Check-In', 'Check-Out', 'Start', 'End', 'Duration', 'Remarks'],
            rows.map(l => {
                const att = attMap.get(`${l.email}|${l.date}`);
                return [fmtDate(l.date), esc(l.employee), esc(l.client), `<span class="font-mono text-xs">${esc(l.taskId)}</span>`,
                    `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold ${l.source === 'Jira' ? 'bg-sky-50 text-sky-700' : 'bg-violet-50 text-violet-700'}">${l.source}</span>`,
                    esc(l.category), `<div class="max-w-[280px] truncate" title="${esc(l.description)}">${esc(l.description)}</div>`,
                    fmtTime(att && att.firstIn), fmtTime(att && att.lastOut),
                    fmtTime(l.start), fmtTime(l.end), fmtH(l.seconds),
                    l.remarks ? `<span class="text-[11px] ${l.entryType === 'Session' ? 'text-amber-600' : 'text-slate-500 italic'}">${esc(l.remarks)}</span>` : ''];
            }),
            { right: [11], foot: ['Total', '', '', '', '', '', `${m.entries.length} entries`, '', '', '', '', fmtH(m.kpis.totalSec), ''] }) + more;
    }

    function renderPerformance(m) {
        const t = m.performanceTotals;
        return table(['Employee', 'Assigned', 'Completed', 'Pending', 'In progress', 'Overdue', 'Rework'],
            m.performance.map(r => [esc(r.employee), r.assigned, r.completed, r.pending, r.inProgress, r.overdue, r.rework]),
            { right: [1, 2, 3, 4, 5, 6], foot: ['Total', t.assigned, t.completed, t.pending, t.inProgress, t.overdue, t.rework] }) +
            '<p class="text-[11px] text-slate-400 mt-2">Completed = finished in this period. Pending = open at the end of the period. Overdue = open and past due date.</p>';
    }

    function renderQc(m) {
        const q = m.qc;
        const canEditQc = canManageOneReportLeaves() || (typeof window.hasUserFeatureAccess === 'function' && window.currentUser?.email && window.hasUserFeatureAccess(window.currentUser.email, 'qc'));
        const head = `<div class="grid grid-cols-2 md:grid-cols-5 gap-3 mb-4">
            ${[['Reviews', q.reviews], ['Passed', q.passed], ['Failed', q.failed], ['Pass rate', fmtPct(q.passRate)], ['QC time', fmtH(q.qcSeconds)]]
                .map(([l, v]) => `<div class="rounded-2xl bg-slate-50 p-3"><div class="text-[10px] font-bold uppercase text-slate-400">${l}</div><div class="text-lg font-black text-slate-900">${esc(v)}</div></div>`).join('')}</div>`;
        const cols = ['Content writer / creator', 'QC reviewer', 'Submission ID', 'Client', 'Date', 'Review status', 'Pass/fail', 'Failure reason', 'Rework rounds', 'QC time'];
        if (canEditQc) cols.push('Action');
        return head + table(cols,
            q.rows.map(r => {
                const isMissingReason = r.result === 'Fail' && r.failureReason === 'Not recorded';
                const reasonHtml = isMissingReason
                    ? `<div class="max-w-[260px] text-[12px] text-amber-700 font-semibold">${esc(r.failureReason)}</div>`
                    : `<div class="max-w-[260px] text-[12px]">${esc(r.failureReason)}</div>`;
                const row = [esc(r.creator), esc(r.reviewer), `<span class="font-mono text-xs">${esc(r.submissionId)}</span>`, esc(r.client), fmtDate(r.date), esc(r.reviewStatus),
                    r.result === 'Pass' ? '<span class="text-emerald-600 font-bold">Pass</span>' : r.result === 'Fail' ? '<span class="text-rose-600 font-bold">Fail</span>' : 'N/A',
                    reasonHtml, r.reworkRounds, fmtH(r.qcSeconds)];
                if (canEditQc) {
                    row.push(r.id
                        ? `<button type="button" onclick="window.openEditQcReportModal && window.openEditQcReportModal('${esc(r.id)}')" class="px-2.5 py-1 rounded-lg ${isMissingReason ? 'bg-amber-50 text-amber-700 hover:bg-amber-100' : 'bg-slate-100 text-slate-600 hover:bg-indigo-50 hover:text-indigo-700'} text-[11px] font-bold cursor-pointer">${isMissingReason ? 'Add Reason' : 'Edit'}</button>`
                        : '–');
                }
                return row;
            }),
            { right: [8, 9], empty: 'No QC reviews recorded in this period.' });
    }

    function renderShoots(m) {
        return table(['Shoot ID', 'Title', 'Client', 'Shoot date', 'Assigned', 'Shoot duration', 'Production hours', 'Editing hours', 'Status'],
            m.shoots.rows.map(r => [`<span class="font-mono text-xs">${esc(r.shootId)}</span>`, esc(r.title), esc(r.client), fmtDate(r.date), esc(r.assignees),
                fmtH(r.shootSeconds), fmtH(r.productionSeconds), 'N/A', esc(r.status)]),
            { right: [5, 6, 7], empty: 'No shoots scheduled in this period.' }) +
            '<p class="text-[11px] text-slate-400 mt-2">Shoot duration counts overlapping crew time once. Production hours = total person-hours logged on the shoot. Editing hours are N/A because edit tasks are not linked to shoots in the data.</p>';
    }

    function renderAttendance(m) {
        const a = m.attendance;
        if (!a.hasData) return '<div class="p-10 text-center text-sm text-slate-400">No attendance check-ins recorded for this period.</div>';
        return table(['Employee', 'Working days', 'Present days', 'Leave days', 'Late arrivals', 'Break duration', 'Working hours', 'Missing check-outs'],
            a.rows.map(r => [esc(r.employee), r.workingDays, r.presentDays, fmtNum(r.leaveDays), r.lateArrivals, fmtH(r.breakSec), fmtH(r.workSec), r.missingCheckout || '–']),
            { right: [1, 2, 3, 4, 5, 6, 7] }) +
            `<p class="text-[11px] text-slate-400 mt-2">Late = first check-in after 9:45 AM. Working hours = first check-in to last check-out minus breaks; days with a missing check-out are not counted. Client, category and source filters do not apply to attendance.</p>`;
    }

    function renderDecisionSupport(m) {
        const ds = m.decisionSupport;
        if (!ds) return '<div class="p-10 text-center text-sm text-slate-400">Decision support data unavailable.</div>';
        const pd = ds.periodDelta || {};
        const wb = ds.workloadBalance || { overloaded: [], balanced: [], underutilized: [], noCapacity: [], rebalanceSuggestions: [] };
        const sevStyles = {
            high: { box: 'bg-rose-50/70 border-rose-200', badge: 'bg-rose-100 text-rose-700', icon: 'solar:danger-triangle-bold-duotone', iconColor: 'text-rose-600' },
            medium: { box: 'bg-amber-50/70 border-amber-200', badge: 'bg-amber-100 text-amber-800', icon: 'solar:shield-warning-bold-duotone', iconColor: 'text-amber-600' },
            info: { box: 'bg-indigo-50/60 border-indigo-200', badge: 'bg-indigo-100 text-indigo-700', icon: 'solar:info-circle-bold-duotone', iconColor: 'text-indigo-600' }
        };

        const summaryCards = `
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-3.5 mb-6">
                <div class="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm">
                    <div class="text-xs font-semibold text-slate-500">Period Hours vs Prior</div>
                    <div class="text-2xl font-black text-slate-900 mt-2">${pd.currLoggedHours ?? 0}h</div>
                    <div class="text-[11px] font-medium mt-0.5 ${pd.deltaWorkPct > 0 ? 'text-emerald-600' : pd.deltaWorkPct < 0 ? 'text-amber-600' : 'text-slate-400'}">
                        ${pd.hasPrevData && pd.deltaWorkPct !== null ? `${pd.deltaWorkPct >= 0 ? '+' : ''}${pd.deltaWorkPct}% vs ${pd.prevLoggedHours}h prior` : 'No prior baseline'}
                    </div>
                </div>
                <div class="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm">
                    <div class="text-xs font-semibold text-slate-500">Overloaded Staff</div>
                    <div class="text-2xl font-black ${wb.overloaded.length ? 'text-rose-600' : 'text-emerald-600'} mt-2">${wb.overloaded.length}</div>
                    <div class="text-[11px] font-medium text-slate-400 mt-0.5">&ge; 95% utilization or &ge; 2 overdue</div>
                </div>
                <div class="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm">
                    <div class="text-xs font-semibold text-slate-500">Available Capacity Pool</div>
                    <div class="text-2xl font-black text-indigo-600 mt-2">${wb.underutilized.length}</div>
                    <div class="text-[11px] font-medium text-slate-400 mt-0.5">&lt; 65% utilization with spare hours</div>
                </div>
                <div class="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm">
                    <div class="text-xs font-semibold text-slate-500">Active Risk Alerts</div>
                    <div class="text-2xl font-black ${ds.alerts.some(a => a.severity === 'high') ? 'text-rose-600' : 'text-slate-900'} mt-2">${ds.alerts.length}</div>
                    <div class="text-[11px] font-medium text-slate-400 mt-0.5">${ds.topQcMistakes.length ? `Top QC issue: ${esc(ds.topQcMistakes[0].mistake)}` : 'Delivery, quality & capacity checks'}</div>
                </div>
            </div>`;

        const alertsHtml = ds.alerts.length
            ? `<div class="space-y-3">${ds.alerts.map(a => {
                const st = sevStyles[a.severity] || sevStyles.info;
                return `<div class="rounded-2xl border p-4 ${st.box} flex items-start gap-3">
                    <iconify-icon icon="${st.icon}" width="20" class="${st.iconColor} shrink-0 mt-0.5"></iconify-icon>
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center gap-2 flex-wrap">
                            <span class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${st.badge}">${esc(a.severity)}</span>
                            <span class="text-[10px] font-bold uppercase tracking-wider text-slate-500">${esc(a.category)}</span>
                        </div>
                        <div class="text-sm font-bold text-slate-900 mt-1">${esc(a.title)}</div>
                        <p class="text-xs text-slate-600 mt-0.5">${esc(a.detail)}</p>
                        <p class="text-xs font-semibold text-slate-800 mt-1.5">Recommended action: ${esc(a.action)}</p>
                    </div>
                </div>`;
            }).join('')}</div>`
            : '<div class="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-5 text-xs font-semibold text-emerald-700">No critical delivery, quality, or capacity bottlenecks detected in this period.</div>';

        const rebalanceHtml = wb.rebalanceSuggestions.length
            ? `<div class="space-y-2.5">${wb.rebalanceSuggestions.map(s => `
                <div class="rounded-xl border border-slate-200/80 bg-white p-3.5 text-xs">
                    <div class="font-bold text-slate-800">${esc(s.fromEmployee)} &rarr; ${esc(s.toEmployee)}</div>
                    <p class="text-slate-600 mt-1">${esc(s.recommendation)}</p>
                    ${Array.isArray(s.candidateTasks) && s.candidateTasks.length ? `
                        <div class="mt-2 pt-2 border-t border-slate-100 space-y-1">
                            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Candidate tasks to reassign:</div>
                            ${s.candidateTasks.map(ct => `<div class="flex items-center justify-between gap-2 text-[11px]">
                                <span class="truncate text-slate-700"><strong class="font-mono text-indigo-700">${esc(ct.taskId)}</strong> ${esc(ct.desc)}</span>
                                ${ct.overdue ? '<span class="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-bold text-[10px] shrink-0">Overdue</span>' : ''}
                            </div>`).join('')}
                        </div>` : ''}
                </div>`).join('')}</div>`
            : '<p class="text-xs text-slate-400 py-4 text-center">Workload is balanced across available capacity (no overload + spare-capacity pairs).</p>';

        const mistakesTable = ds.topQcMistakes.length
            ? table(['QC Mistake / Root Cause', 'Occurrences', 'Share'], ds.topQcMistakes.map(x => [esc(x.mistake), x.count, `${x.sharePct}%`]), { right: [1, 2] })
            : '<p class="text-xs text-slate-400 py-4 text-center">No QC mistake items recorded in this period.</p>';

        const clientRisksHtml = ds.clientRisks.length
            ? table(['Client', 'Hours', 'Team Share', 'Budget', 'Rework Loops', 'Overdue', 'Risk Flag'],
                ds.clientRisks.map(c => [
                    esc(c.client),
                    `${c.hours}h`,
                    `${c.sharePct}%`,
                    c.budgetHours !== null && c.budgetHours !== undefined ? `${c.budgetHours}h (${c.budgetUtilizationPct}%)` : '—',
                    c.reworkLoops,
                    c.overdue,
                    c.budgetExceeded ? 'Over Retainer Budget' : (c.concentrationRisk ? 'High Concentration (>35%)' : 'Elevated Rework / Overdue')
                ]),
                { right: [1, 2, 4, 5] })
            : '<p class="text-xs text-slate-400 py-4 text-center">No client concentration or rework risk flags.</p>';

        return summaryCards + `
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-5 mb-6">
                <div class="rounded-2xl border border-slate-100 p-4 bg-slate-50/40">
                    <h4 class="text-xs font-black uppercase tracking-wider text-slate-500 mb-3">Executive Risk & Bottleneck Alerts</h4>
                    ${alertsHtml}
                </div>
                <div class="rounded-2xl border border-slate-100 p-4 bg-slate-50/40">
                    <h4 class="text-xs font-black uppercase tracking-wider text-slate-500 mb-3">Workload Rebalancing Recommendations</h4>
                    ${rebalanceHtml}
                </div>
            </div>
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div class="rounded-2xl border border-slate-100 p-4 bg-white">
                    <h4 class="text-xs font-black uppercase tracking-wider text-slate-500 mb-3">Top QC Failure Root Causes</h4>
                    ${mistakesTable}
                </div>
                <div class="rounded-2xl border border-slate-100 p-4 bg-white">
                    <h4 class="text-xs font-black uppercase tracking-wider text-slate-500 mb-3">Client Effort & Delivery Risk Watchlist</h4>
                    ${clientRisksHtml}
                </div>
            </div>`;
    }

    function renderEmployeeDevelopment(m) {
        const dev = m.development;
        if (!dev) return '<div class="p-10 text-center text-sm text-slate-400">Employee development data unavailable.</div>';
        const s = dev.summary || {};

        const summaryCards = `
            <div class="grid grid-cols-2 lg:grid-cols-4 gap-3.5 mb-6">
                <div class="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm">
                    <div class="text-xs font-semibold text-slate-500">Total Learning Hours</div>
                    <div class="text-2xl font-black text-indigo-600 mt-2">${s.totalLearningHours ?? 0}h</div>
                    <div class="text-[11px] font-medium text-slate-400 mt-0.5">${s.employeesWithLearning || 0} / ${s.totalEmployees || 0} staff logged learning</div>
                </div>
                <div class="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm">
                    <div class="text-xs font-semibold text-slate-500">Avg Learning / Person</div>
                    <div class="text-2xl font-black text-slate-900 mt-2">${s.avgLearningHours ?? 0}h</div>
                    <div class="text-[11px] font-medium text-slate-400 mt-0.5">Benchmark: 2–4h / month</div>
                </div>
                <div class="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm">
                    <div class="text-xs font-semibold text-slate-500">Avg Skill Breadth</div>
                    <div class="text-2xl font-black text-purple-600 mt-2">${s.avgSkillBreadth ?? 0}</div>
                    <div class="text-[11px] font-medium text-slate-400 mt-0.5">Active task categories (&ge;30m)</div>
                </div>
                <div class="bg-white rounded-2xl p-4 border border-slate-100 shadow-sm">
                    <div class="text-xs font-semibold text-slate-500">First-Time-Right Rate</div>
                    <div class="text-2xl font-black text-emerald-600 mt-2">${s.avgFirstTimeRightPct !== null && s.avgFirstTimeRightPct !== undefined ? `${s.avgFirstTimeRightPct}%` : 'N/A'}</div>
                    <div class="text-[11px] font-medium text-slate-400 mt-0.5">Tasks completed without rework</div>
                </div>
            </div>`;

        const devTable = table(
            ['Employee', 'Primary Skill', 'Skill Breadth', 'Learning Hours', 'First-Time-Right', 'QC Score', 'Delivery Score', 'Top Coaching Focus'],
            dev.rows.map(r => [
                esc(r.employee),
                esc(r.primarySkill),
                r.skillBreadth,
                `${r.learningHours}h (${r.learningSharePct}%)`,
                r.firstTimeRightPct !== null ? `${r.firstTimeRightPct}%` : 'N/A',
                r.qcScore !== null ? `${r.qcScore}%` : 'N/A',
                r.deliveryScore !== null ? `${r.deliveryScore}%` : 'N/A',
                esc(r.coachingTips[0] || '—')
            ]),
            { right: [2, 3, 4, 5, 6], empty: 'No employee development records in this period.' }
        );

        const cardsHtml = dev.rows.length ? `
            <div class="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-4">
                ${dev.rows.map(r => `
                    <div class="rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                        <div class="flex items-center justify-between gap-2 mb-2.5">
                            <div>
                                <div class="text-sm font-bold text-slate-900">${esc(r.employee)}</div>
                                <div class="text-[11px] text-slate-400">${esc(r.role || 'Team Member')} &bull; Primary: ${esc(r.primarySkill)}</div>
                            </div>
                            <span class="px-2.5 py-1 rounded-xl text-[11px] font-bold bg-indigo-50 text-indigo-700">${r.learningHours}h Learning</span>
                        </div>
                        <div class="flex flex-wrap gap-1.5 mb-3">
                            ${r.skills.length ? r.skills.map(sk => `<span class="px-2 py-0.5 rounded-lg text-[10px] font-semibold bg-slate-100 text-slate-700">${esc(sk.category)}: ${sk.hours}h (${sk.sharePct}%)</span>`).join('') : '<span class="text-[11px] text-slate-400">No logged skill hours</span>'}
                        </div>
                        <div class="space-y-1.5 text-xs text-slate-700">
                            ${r.coachingTips.map(tip => `<div class="flex items-start gap-2"><span class="text-purple-600 font-bold">&bull;</span><span>${esc(tip)}</span></div>`).join('')}
                        </div>
                    </div>`).join('')}
            </div>` : '';

        const trendHtml = Array.isArray(dev.growthTrend) && dev.growthTrend.length ? `
            <div class="mb-6 rounded-2xl border border-slate-100 bg-white p-4 shadow-sm">
                <h4 class="text-xs font-black uppercase tracking-wider text-slate-500 mb-3">4-Month Growth &amp; Learning Trajectory</h4>
                ${table(
                    ['Month', 'Logged Hours', 'Learning Hours', 'QC Reviews', 'QC Pass Rate'],
                    dev.growthTrend.map(g => [
                        esc(g.label),
                        `${g.loggedHours}h`,
                        `${g.learningHours}h`,
                        g.qcReviews,
                        g.qcPassRate !== null ? fmtPct(g.qcPassRate) : 'N/A'
                    ]),
                    { right: [1, 2, 3, 4] }
                )}
            </div>` : '';

        return summaryCards + trendHtml + devTable + cardsHtml;
    }

    // ─────────────────────────────────────────────────────────────
    // Charts
    // ─────────────────────────────────────────────────────────────

    const CHARTS = [
        ['employee', 'Employee-wise hours'],
        ['client', 'Client-wise allocation'],
        ['category', 'Task-category distribution'],
        ['utilization', 'Utilization by employee'],
        ['tasks', 'Completed vs pending tasks'],
        ['qc', 'QC pass / fail'],
        ['shoot', 'Shoot vs editing time'],
        ['attendance', 'Attendance summary']
    ];

    function renderOverview(m) {
        const ds = m && m.decisionSupport;
        const topAlert = ds && ds.alerts && ds.alerts[0];
        const topRebalance = ds && ds.workloadBalance && ds.workloadBalance.rebalanceSuggestions && ds.workloadBalance.rebalanceSuggestions[0];
        const decisionStrip = (topAlert || topRebalance) ? `
            <div class="mb-5 rounded-2xl border border-indigo-200/80 bg-indigo-50/50 px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div class="text-xs text-slate-700 space-y-1">
                    ${topAlert ? `<div><span class="font-black uppercase text-[10px] tracking-wider text-indigo-700 mr-1.5">Priority Alert:</span><strong>${esc(topAlert.title)}</strong> — ${esc(topAlert.action)}</div>` : ''}
                    ${topRebalance ? `<div><span class="font-black uppercase text-[10px] tracking-wider text-purple-700 mr-1.5">Rebalance Tip:</span>${esc(topRebalance.recommendation)}</div>` : ''}
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    <button type="button" onclick="OneReport.switchTab('decisions')" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-700 transition-colors cursor-pointer">Open Decision Support</button>
                    <button type="button" onclick="OneReport.switchTab('development')" class="px-3 py-1.5 rounded-xl text-xs font-bold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer">Employee Development</button>
                </div>
            </div>` : '';
        return decisionStrip + `<div class="grid grid-cols-1 lg:grid-cols-2 gap-5">${CHARTS.map(([id, title]) => `
            <div class="rounded-2xl border border-slate-100 p-4">
                <h4 class="text-sm font-bold text-slate-800 mb-3">${title}</h4>
                <div class="relative h-64"><canvas id="or-chart-${id}"></canvas></div>
                <p id="or-chart-${id}-empty" class="hidden text-xs text-slate-400 text-center -mt-36 mb-32">No data</p>
            </div>`).join('')}</div>`;
    }

    function destroyCharts() {
        Object.values(state.charts).forEach(c => { try { c.destroy(); } catch (e) { /* ignore */ } });
        state.charts = {};
    }

    function chartConfigs(m) {
        const hrs = s => +h2(s).toFixed(2);
        const team = m.team.filter(r => r.loggedSec > 0 || r.availableSec > 0);
        const topClients = m.clients.slice(0, 10);
        const cats = Object.entries(m.categoryTotals).sort((a, b) => b[1] - a[1]);
        const k = m.kpis;
        const shootSec = m.categoryTotals['Shoot'] || 0;
        const editSec = m.categoryTotals['Video Editing'] || 0;
        const att = m.attendance.rows;
        const base = { responsive: true, maintainAspectRatio: false, animation: false, plugins: { legend: { labels: { boxWidth: 12, font: { size: 11 } } } } };
        const noLegend = Object.assign({}, base, { plugins: { legend: { display: false } } });
        return {
            employee: team.some(r => r.loggedSec) && {
                type: 'bar',
                data: { labels: team.map(r => r.employee), datasets: [
                    { label: 'Client', data: team.map(r => hrs(r.clientSec)), backgroundColor: '#4F46E5' },
                    { label: 'Internal', data: team.map(r => hrs(r.internalSec)), backgroundColor: '#94A3B8' },
                    { label: 'Business dev.', data: team.map(r => hrs(r.bdSec)), backgroundColor: '#10B981' }] },
                options: Object.assign({}, base, { scales: { x: { stacked: true }, y: { stacked: true, title: { display: true, text: 'Hours' } } } })
            },
            client: topClients.length && {
                type: 'doughnut',
                data: { labels: topClients.map(c => c.client), datasets: [{ data: topClients.map(c => hrs(c.seconds)), backgroundColor: CHART_COLORS }] },
                options: Object.assign({}, base, { plugins: { legend: { position: 'right', labels: { boxWidth: 10, font: { size: 10 } } } } })
            },
            category: cats.length && {
                type: 'bar',
                data: { labels: cats.map(c => c[0]), datasets: [{ label: 'Hours', data: cats.map(c => hrs(c[1])), backgroundColor: '#0EA5E9' }] },
                options: Object.assign({}, noLegend, { indexAxis: 'y' })
            },
            utilization: team.some(r => r.utilization !== null) && {
                type: 'bar',
                data: { labels: team.map(r => r.employee), datasets: [{ label: 'Utilization %', data: team.map(r => r.utilization === null ? null : +(r.utilization * 100).toFixed(1)), backgroundColor: team.map(r => r.utilization === null ? '#CBD5E1' : r.utilization >= 0.85 ? '#10B981' : r.utilization >= 0.6 ? '#F59E0B' : '#EF4444') }] },
                options: Object.assign({}, noLegend, { scales: { y: { beginAtZero: true, suggestedMax: 100, title: { display: true, text: '%' } } } })
            },
            tasks: (k.completed + k.pending) > 0 && {
                type: 'doughnut',
                data: { labels: ['Completed', 'Pending'], datasets: [{ data: [k.completed, k.pending], backgroundColor: ['#10B981', '#F59E0B'] }] },
                options: base
            },
            qc: m.qc.quality.reviews > 0 && {
                type: 'doughnut',
                data: { labels: ['Pass', 'Fail'], datasets: [{ data: [m.qc.quality.passed, m.qc.quality.failed], backgroundColor: ['#10B981', '#EF4444'] }] },
                options: base
            },
            shoot: (shootSec + editSec) > 0 && {
                type: 'bar',
                data: { labels: ['Shoot', 'Video editing'], datasets: [{ label: 'Hours', data: [hrs(shootSec), hrs(editSec)], backgroundColor: ['#8B5CF6', '#EC4899'] }] },
                options: noLegend
            },
            attendance: m.attendance.hasData && {
                type: 'bar',
                data: { labels: att.map(r => r.employee), datasets: [
                    { label: 'Present', data: att.map(r => r.presentDays), backgroundColor: '#10B981' },
                    { label: 'Leave', data: att.map(r => r.leaveDays || 0), backgroundColor: '#F59E0B' },
                    { label: 'Late', data: att.map(r => r.lateArrivals), backgroundColor: '#EF4444' }] },
                options: Object.assign({}, base, { scales: { y: { beginAtZero: true, ticks: { precision: 0 }, title: { display: true, text: 'Days' } } } })
            }
        };
    }

    function drawCharts(m) {
        if (typeof window.Chart !== 'function') return;
        const cfgs = chartConfigs(m);
        CHARTS.forEach(([id]) => {
            const canvas = $(`or-chart-${id}`);
            const empty = $(`or-chart-${id}-empty`);
            if (!canvas) return;
            if (!cfgs[id]) { empty && empty.classList.remove('hidden'); return; }
            state.charts[id] = new window.Chart(canvas.getContext('2d'), cfgs[id]);
        });
    }

    // Renders charts on an off-screen canvas for the PDF, independent of the active tab.
    // Charts are drawn at the size they print (in pt) with a high pixel ratio, so labels stay
    // readable (~7 pt) and lines stay crisp.
    function chartImages(m, opts) {
        if (typeof window.Chart !== 'function') return {};
        opts = Object.assign({ w: 240, h: 136, font: 7, dpr: 4 }, opts || {});
        const cfgs = chartConfigs(m);
        const out = {};
        const D = window.Chart.defaults;
        const prev = { size: D.font.size, family: D.font.family, color: D.color, border: D.borderColor };
        D.font.size = opts.font;
        D.font.family = 'Helvetica, Arial, sans-serif';
        D.color = '#64748B';
        D.borderColor = '#EEF2F7';
        const holder = document.createElement('div');
        holder.style.cssText = `position:fixed;left:-10000px;top:0;width:${opts.w}px;height:${opts.h}px;`;
        document.body.appendChild(holder);
        try {
            CHARTS.forEach(([id]) => {
                if (!cfgs[id]) return;
                const canvas = document.createElement('canvas');
                canvas.width = opts.w; canvas.height = opts.h;
                canvas.style.width = opts.w + 'px'; canvas.style.height = opts.h + 'px';
                holder.appendChild(canvas);
                const cfg = JSON.parse(JSON.stringify(cfgs[id])
                    .replace(/"size":\d+(\.\d+)?/g, `"size":${opts.font}`)
                    .replace(/"boxWidth":\d+/g, '"boxWidth":7'));
                cfg.options = Object.assign({}, cfg.options, { responsive: false, maintainAspectRatio: false, animation: false, devicePixelRatio: opts.dpr });
                const ch = new window.Chart(canvas.getContext('2d'), cfg);
                // White background so the image is not transparent in the PDF
                const ctx = canvas.getContext('2d');
                ctx.save(); ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.restore();
                out[id] = canvas.toDataURL('image/png'); // flat colours: PNG is small and keeps text sharp
                ch.destroy();
            });
        } finally {
            holder.remove();
            D.font.size = prev.size; D.font.family = prev.family; D.color = prev.color; D.borderColor = prev.border;
        }
        return out;
    }

    // ─────────────────────────────────────────────────────────────
    // Shared export helpers
    // ─────────────────────────────────────────────────────────────

    function fileBase(m) {
        const p = m.period;
        const label = p.isFullMonth ? p.label.replace(/\s+/g, '_') : `${p.fromStr}_to_${p.toStr}`;
        return `VilPower_One_Report_${label}`;
    }

    function filterSummary(m) {
        const f = m.filters;
        const emp = f.employee === 'all' ? 'All employees' : ((m.options.employees.find(e => e.email === f.employee) || {}).name || f.employee);
        return [
            ['Period', `${m.period.label} (${fmtDate(m.period.fromStr)} – ${fmtDate(m.period.toStr)})`],
            ['Employee', emp],
            ['Client', f.client === 'all' ? 'All clients' : f.client],
            ['Task category', f.category === 'all' ? 'All categories' : f.category],
            ['Task source', f.source === 'all' ? 'Jira + Internal' : f.source]
        ];
    }

    function download(blob, name) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    }

    // Excel stores dates without a time zone; shift so local times appear unchanged.
    function xlDate(ts) {
        if (!ts) return null;
        const d = new Date(ts);
        return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()));
    }
    function xlDay(dateStr) {
        const [y, mo, d] = String(dateStr).split('-').map(Number);
        return new Date(Date.UTC(y, mo - 1, d));
    }

    function setBusy(id, busy, label) {
        const b = $(id);
        if (!b) return;
        b.disabled = busy;
        b.style.opacity = busy ? '0.6' : '';
        if (busy) { b.dataset.label = b.innerHTML; b.innerHTML = label; } else if (b.dataset.label) b.innerHTML = b.dataset.label;
    }

    // ─────────────────────────────────────────────────────────────
    // CSV
    // ─────────────────────────────────────────────────────────────

    function ensureLeaveDataLoaded() {
        return Promise.all([
            !state.requests ? ensureRequestsLoaded() : Promise.resolve(state.requests),
            !state.officialLeaves ? ensureOfficialLeavesLoaded() : Promise.resolve(state.officialLeaves)
        ]);
    }

    async function exportCsv() {
        if (!state.requests || !state.officialLeaves) await ensureLeaveDataLoaded();
        const m = buildModel();
        if (!m) return;
        const q = v => {
            let s = v === null || v === undefined ? '' : String(v);
            // Text such as "=cmd" would run as a formula when the CSV is opened in Excel.
            if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
            return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const attMap = attendanceByEmailDate(m);
        const head = ['Date', 'Employee', 'Employee Email', 'Client', 'Task ID', 'Task Source', 'Task Category', 'Work Type', 'Task Description', 'Check-In', 'Check-Out', 'Start Time', 'End Time', 'Duration (h)', 'Duration (hh:mm)', 'Entry Type', 'Remarks'];
        const hm = s => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
        const lines = [head.map(q).join(',')].concat(m.entries.map(l => {
            const att = attMap.get(`${l.email}|${l.date}`);
            return [
                l.date, l.employee, l.email, l.client, l.taskId, l.source, l.category, l.workType, l.description,
                att && att.firstIn ? fmtTime(att.firstIn) : '', att && att.lastOut ? fmtTime(att.lastOut) : '',
                l.start ? fmtTime(l.start) : '', l.end ? fmtTime(l.end) : '', h2(l.seconds).toFixed(2), hm(l.seconds), l.entryType, l.remarks
            ].map(q).join(',');
        }));
        lines.push(['TOTAL', '', '', '', '', '', '', '', '', '', '', '', '', h2(m.kpis.totalSec).toFixed(2), hm(m.kpis.totalSec), '', ''].map(q).join(','));
        download(new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }), `${fileBase(m)}_Time_Log.csv`);
        notify(`CSV exported (${m.entries.length} entries)`, 'success');
    }

    // ─────────────────────────────────────────────────────────────
    // Excel
    // ─────────────────────────────────────────────────────────────

    async function exportExcel() {
        if (!state.requests || !state.officialLeaves) {
            setBusy('or-btn-xlsx', true, 'Loading leaves…');
            await ensureLeaveDataLoaded();
        }
        const m = buildModel();
        if (!m) {
            setBusy('or-btn-xlsx', false);
            return;
        }
        setBusy('or-btn-xlsx', true, 'Building…');
        try {
            await loadScript(LIBS.exceljs);
            const wb = buildWorkbook(m, window.ExcelJS);
            const buf = await wb.xlsx.writeBuffer();
            download(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${fileBase(m)}.xlsx`);
            notify('Excel report downloaded', 'success');
        } catch (e) {
            console.error('[OneReport] Excel export failed', e);
            notify('Excel export failed: ' + e.message, 'error');
        } finally {
            setBusy('or-btn-xlsx', false);
        }
    }

    function buildWorkbook(m, ExcelJS) {
        const wb = new ExcelJS.Workbook();
        wb.creator = `${BRAND.product} – ${BRAND.name}`;
        wb.created = new Date();
        // Excel recalculates on open, so the formulas stay authoritative if the file is edited.
        wb.calcProperties.fullCalcOnLoad = true;

        const FMT_H = '#,##0.00';
        const FMT_PCT = '0.0%';
        const thin = { style: 'thin', color: { argb: 'FFE2E8F0' } };
        const border = { top: thin, left: thin, bottom: thin, right: thin };

        const title = (ws, text, sub, span) => {
            ws.mergeCells(1, 1, 1, span);
            const c = ws.getCell(1, 1);
            c.value = text;
            c.font = { bold: true, size: 15, color: { argb: 'FFFFFFFF' } };
            c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + BRAND.primaryDark } };
            c.alignment = { vertical: 'middle', indent: 1 };
            ws.getRow(1).height = 28;
            ws.mergeCells(2, 1, 2, span);
            const s = ws.getCell(2, 1);
            s.value = sub;
            s.font = { italic: true, size: 10, color: { argb: 'FF475569' } };
            s.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + BRAND.light } };
            s.alignment = { indent: 1 };
        };
        const header = (ws, rowIdx, labels, widths) => {
            const row = ws.getRow(rowIdx);
            labels.forEach((l, i) => {
                const c = row.getCell(i + 1);
                c.value = l;
                c.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + BRAND.primary } };
                c.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
                c.border = border;
            });
            row.height = 22;
            (widths || []).forEach((w, i) => { ws.getColumn(i + 1).width = w; });
            ws.views = [{ state: 'frozen', ySplit: rowIdx }];
        };
        const styleBody = (ws, from, to, cols) => {
            for (let r = from; r <= to; r++) {
                for (let c = 1; c <= cols; c++) {
                    const cell = ws.getCell(r, c);
                    cell.border = border;
                    if ((r - from) % 2 === 1) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
                }
            }
        };
        const totalRow = (ws, r, cols) => {
            for (let c = 1; c <= cols; c++) {
                const cell = ws.getCell(r, c);
                cell.font = { bold: true };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E7FF' } };
                cell.border = { top: { style: 'medium', color: { argb: 'FF' + BRAND.primary } }, bottom: thin, left: thin, right: thin };
            }
        };
        const f = (formula, result) => ({ formula, result });
        const subtitle = `${BRAND.name} · ${m.period.label} · ${fmtDate(m.period.fromStr)} – ${fmtDate(m.period.toStr)} · Generated ${new Date(m.generatedAt).toLocaleString('en-GB')}`;
        const hrs = s => s / 3600;

        // Sheet order matches the familiar workbook; content is filled after the data sheets exist.
        const wsOverview = wb.addWorksheet('Report Overview', { properties: { tabColor: { argb: 'FF' + BRAND.primary } } });
        const wsHow = wb.addWorksheet('How to Use');
        const wsSetup = wb.addWorksheet('Setup');
        const wsLog = wb.addWorksheet('Time Log');
        const wsTeam = wb.addWorksheet('Team Summary');
        const wsClient = wb.addWorksheet('Client Summary');
        const wsMatrix = wb.addWorksheet('Member x Client');
        const wsBreak = wb.addWorksheet('Task Breakdown');
        const wsAtt = wb.addWorksheet('Attendance');
        const wsLeaves = wb.addWorksheet('Leave Summary');
        const wsPerf = wb.addWorksheet('Task Performance');
        const wsQc = wb.addWorksheet('QC Report');
        const wsShoot = wb.addWorksheet('Shoot Report');
        const wsScorecard = wb.addWorksheet('Employee Scorecard');

        // ── Setup
        title(wsSetup, 'Report Setup', subtitle, 7);
        const setupRows = [
            ['Period start', xlDay(m.period.fromStr)],
            ['Period end', xlDay(m.period.toStr)],
            ['Capacity counted through', m.period.capacityToStr ? xlDay(m.period.capacityToStr) : 'N/A'],
            ['Standard hours per working day', m.settings.hoursPerDay],
            ['Working week', 'Monday – Saturday'],
            ['Late arrival after', '9:45 AM']
        ];
        setupRows.forEach((r, i) => {
            const row = wsSetup.getRow(4 + i);
            row.getCell(1).value = r[0];
            row.getCell(1).font = { bold: true };
            row.getCell(2).value = r[1];
            if (r[1] instanceof Date) row.getCell(2).numFmt = 'dd-mmm-yyyy';
        });
        wsSetup.getCell('B7').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
        wsSetup.getCell('C7').value = '← change to recalculate available hours';
        wsSetup.getCell('C7').font = { italic: true, color: { argb: 'FF92400E' }, size: 9 };
        const HPD = "Setup!$B$7";
        const empHeaderRow = 12;
        wsSetup.getCell(empHeaderRow - 1, 1).value = 'Employees & capacity';
        wsSetup.getCell(empHeaderRow - 1, 1).font = { bold: true, size: 12, color: { argb: 'FF' + BRAND.primaryDark } };
        header(wsSetup, empHeaderRow, ['Employee', 'Email', 'Role', 'Working days', 'Leave days', 'Available days', 'Available hours'], [26, 32, 34, 14, 12, 15, 16]);
        wsSetup.views = [];
        const setupRowOf = {};
        m.team.forEach((r, i) => {
            const rr = empHeaderRow + 1 + i;
            setupRowOf[r.email] = rr;
            const row = wsSetup.getRow(rr);
            row.getCell(1).value = r.employee;
            row.getCell(2).value = r.email;
            row.getCell(3).value = r.role;
            row.getCell(4).value = r.workingDays;
            row.getCell(5).value = r.leaveDays === null ? 'N/A' : r.leaveDays;
            const availDays = r.workingDays - (r.leaveDays || 0);
            row.getCell(6).value = f(`D${rr}-IF(ISNUMBER(E${rr}),E${rr},0)`, availDays);
            row.getCell(7).value = f(`F${rr}*${HPD}`, hrs(r.availableSec));
            row.getCell(7).numFmt = FMT_H;
        });
        styleBody(wsSetup, empHeaderRow + 1, empHeaderRow + Math.max(1, m.team.length), 7);

        // ── Time Log (source data for the summary formulas)
        title(wsLog, 'Detailed Time Log', subtitle, 16);
        const LOG_HEAD = 4;
        const attMap = attendanceByEmailDate(m);
        header(wsLog, LOG_HEAD, ['Date', 'Employee', 'Employee Email', 'Client', 'Task ID', 'Task Source', 'Task Category', 'Work Type', 'Task Description', 'Start Time', 'End Time', 'Duration (h)', 'Entry Type', 'Remarks', 'Check-In', 'Check-Out'],
            [13, 22, 28, 24, 16, 12, 22, 20, 48, 11, 11, 13, 28, 40, 11, 11]);
        m.entries.forEach((l, i) => {
            const row = wsLog.getRow(LOG_HEAD + 1 + i);
            const att = attMap.get(`${l.email}|${l.date}`);
            row.values = [xlDay(l.date), l.employee, l.email, l.client, l.taskId, l.source, l.category, l.workType, l.description,
                l.start ? xlDate(l.start) : '', l.end ? xlDate(l.end) : '', hrs(l.seconds), l.entryType, l.remarks,
                att && att.firstIn ? xlDate(att.firstIn) : '', att && att.lastOut ? xlDate(att.lastOut) : ''];
            row.getCell(1).numFmt = 'dd-mmm-yyyy';
            row.getCell(10).numFmt = 'hh:mm AM/PM';
            row.getCell(11).numFmt = 'hh:mm AM/PM';
            row.getCell(12).numFmt = FMT_H;
            row.getCell(15).numFmt = 'hh:mm AM/PM';
            row.getCell(16).numFmt = 'hh:mm AM/PM';
            if (l.entryType !== 'Session') row.getCell(13).font = { italic: true, color: { argb: 'FF64748B' } };
        });
        const logFirst = LOG_HEAD + 1;
        const logLast = LOG_HEAD + Math.max(1, m.entries.length);
        styleBody(wsLog, logFirst, logLast, 16);
        if (m.entries.length) wsLog.autoFilter = { from: { row: LOG_HEAD, column: 1 }, to: { row: logLast, column: 16 } };
        const logTotalRow = logLast + 1;
        wsLog.getCell(logTotalRow, 1).value = 'TOTAL';
        wsLog.getCell(logTotalRow, 12).value = f(`SUBTOTAL(9,L${logFirst}:L${logLast})`, hrs(m.kpis.totalSec));
        wsLog.getCell(logTotalRow, 12).numFmt = FMT_H;
        totalRow(wsLog, logTotalRow, 16);

        const R = col => `'Time Log'!$${col}$${logFirst}:$${col}$${logLast}`;
        const HOURS = R('L'), EMAIL = R('C'), CLIENT = R('D'), CAT = R('G'), WTYPE = R('H');
        // Client names are free text: SUMIFS would read * ? ~ < > = in them as wildcards/operators,
        // so client lookups use SUMPRODUCT with a plain (exact, case-insensitive) comparison.
        const sumWhere = (...conds) => `SUMPRODUCT(${conds.map(([range, ref]) => `(${range}=${ref})`).join('*')}*${HOURS})`;

        // ── Team Summary
        title(wsTeam, 'Team Summary', subtitle, 10);
        const T_HEAD = 4;
        header(wsTeam, T_HEAD, ['Employee', 'Email', 'Available Hours', 'Logged Hours', 'Client Hours', 'Internal Hours', 'Business Dev. Hours', 'Leave Days', 'Utilization', 'Sessions'],
            [24, 30, 15, 14, 14, 14, 18, 12, 13, 11]);
        m.team.forEach((r, i) => {
            const rr = T_HEAD + 1 + i;
            const sr = setupRowOf[r.email];
            const row = wsTeam.getRow(rr);
            row.getCell(1).value = r.employee;
            row.getCell(2).value = r.email;
            row.getCell(3).value = f(`Setup!G${sr}`, hrs(r.availableSec));
            row.getCell(4).value = f(`SUMIFS(${HOURS},${EMAIL},B${rr})`, hrs(r.loggedSec));
            row.getCell(5).value = f(`SUMIFS(${HOURS},${EMAIL},B${rr},${WTYPE},"Client")`, hrs(r.clientSec));
            row.getCell(6).value = f(`SUMIFS(${HOURS},${EMAIL},B${rr},${WTYPE},"Internal")`, hrs(r.internalSec));
            row.getCell(7).value = f(`SUMIFS(${HOURS},${EMAIL},B${rr},${WTYPE},"Business Development")`, hrs(r.bdSec));
            row.getCell(8).value = f(`Setup!E${sr}`, r.leaveDays === null ? 'N/A' : r.leaveDays);
            row.getCell(9).value = f(`IF(IF(ISNUMBER(C${rr}),C${rr},0)=0,"N/A",D${rr}/C${rr})`, r.utilization === null ? 'N/A' : r.utilization);
            row.getCell(10).value = r.entries;
            [3, 4, 5, 6, 7].forEach(c => { row.getCell(c).numFmt = FMT_H; });
            row.getCell(9).numFmt = FMT_PCT;
        });
        const tFirst = T_HEAD + 1, tLast = T_HEAD + Math.max(1, m.team.length), tTot = tLast + 1;
        styleBody(wsTeam, tFirst, tLast, 10);
        const teamTot = m.team.reduce((a, r) => ({ av: a.av + r.availableSec, lg: a.lg + r.loggedSec, cl: a.cl + r.clientSec, in: a.in + r.internalSec, bd: a.bd + r.bdSec, lv: a.lv + (r.leaveDays || 0), s: a.s + r.entries }), { av: 0, lg: 0, cl: 0, in: 0, bd: 0, lv: 0, s: 0 });
        wsTeam.getCell(tTot, 1).value = 'TOTAL';
        [['C', teamTot.av], ['D', teamTot.lg], ['E', teamTot.cl], ['F', teamTot.in], ['G', teamTot.bd]].forEach(([col, v]) => {
            wsTeam.getCell(`${col}${tTot}`).value = f(`SUM(${col}${tFirst}:${col}${tLast})`, hrs(v));
            wsTeam.getCell(`${col}${tTot}`).numFmt = FMT_H;
        });
        wsTeam.getCell(`H${tTot}`).value = f(`SUM(H${tFirst}:H${tLast})`, teamTot.lv);
        wsTeam.getCell(`I${tTot}`).value = f(`IF(IF(ISNUMBER(C${tTot}),C${tTot},0)=0,"N/A",D${tTot}/C${tTot})`, m.kpis.utilization === null ? 'N/A' : m.kpis.utilization);
        wsTeam.getCell(`I${tTot}`).numFmt = FMT_PCT;
        wsTeam.getCell(`J${tTot}`).value = f(`SUM(J${tFirst}:J${tLast})`, teamTot.s);
        totalRow(wsTeam, tTot, 10);

        // ── Client Summary
        title(wsClient, 'Client Summary', subtitle, 5);
        const C_HEAD = 4;
        header(wsClient, C_HEAD, ['Client', 'Total Hours', '% of Team Hours', 'Employees', 'Top Task Category'], [32, 14, 16, 12, 26]);
        const cFirst = C_HEAD + 1, cLast = C_HEAD + Math.max(1, m.clients.length), cTot = cLast + 1;
        m.clients.forEach((c, i) => {
            const rr = C_HEAD + 1 + i;
            const row = wsClient.getRow(rr);
            row.getCell(1).value = c.client;
            row.getCell(2).value = f(sumWhere([CLIENT, `A${rr}`]), hrs(c.seconds));
            row.getCell(2).numFmt = FMT_H;
            row.getCell(3).value = f(`IF(IF(ISNUMBER($B$${cTot}),$B$${cTot},0)=0,"N/A",B${rr}/$B$${cTot})`, c.share === null ? 'N/A' : c.share);
            row.getCell(3).numFmt = FMT_PCT;
            row.getCell(4).value = c.employeeCount;
            row.getCell(5).value = c.topCategory;
        });
        styleBody(wsClient, cFirst, cLast, 5);
        wsClient.getCell(cTot, 1).value = 'TOTAL';
        wsClient.getCell(cTot, 2).value = f(`SUM(B${cFirst}:B${cLast})`, hrs(m.kpis.totalSec));
        wsClient.getCell(cTot, 2).numFmt = FMT_H;
        wsClient.getCell(cTot, 3).value = f(`IF(IF(ISNUMBER(B${cTot}),B${cTot},0)=0,"N/A",1)`, m.kpis.totalSec ? 1 : 'N/A');
        wsClient.getCell(cTot, 3).numFmt = FMT_PCT;
        totalRow(wsClient, cTot, 5);

        // ── Member x Client
        const mc = m.matrix.clients;
        const mCols = mc.length + 3;
        title(wsMatrix, 'Member x Client (hours)', subtitle, Math.max(mCols, 4));
        const M_HEAD = 4;
        header(wsMatrix, M_HEAD, ['Employee', 'Email', ...mc, 'Total'], [24, 28, ...mc.map(c => Math.min(22, Math.max(11, c.length + 2))), 12]);
        wsMatrix.views = [{ state: 'frozen', xSplit: 2, ySplit: M_HEAD }];
        const colL = n => { let s = ''; n++; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
        const mFirst = M_HEAD + 1, mLast = M_HEAD + Math.max(1, m.matrix.rows.length), mTot = mLast + 1;
        m.matrix.rows.forEach((r, i) => {
            const rr = M_HEAD + 1 + i;
            const row = wsMatrix.getRow(rr);
            row.getCell(1).value = r.employee;
            row.getCell(2).value = r.email;
            mc.forEach((c, j) => {
                const cl = colL(2 + j);
                row.getCell(3 + j).value = f(sumWhere([EMAIL, `$B${rr}`], [CLIENT, `${cl}$${M_HEAD}`]), hrs(r.cells[c]));
                row.getCell(3 + j).numFmt = '#,##0.00;-#,##0.00;"–"';
            });

            row.getCell(3 + mc.length).value = mc.length ? f(`SUM(C${rr}:${colL(1 + mc.length)}${rr})`, hrs(r.total)) : 0;
            row.getCell(3 + mc.length).numFmt = FMT_H;
        });
        styleBody(wsMatrix, mFirst, mLast, mCols);
        wsMatrix.getCell(mTot, 1).value = 'TOTAL';
        for (let j = 0; j <= mc.length; j++) {
            const cl = colL(2 + j);
            const v = j < mc.length ? m.matrix.rows.reduce((s, r) => s + r.cells[mc[j]], 0) : m.kpis.totalSec;
            wsMatrix.getCell(mTot, 3 + j).value = f(`SUM(${cl}${mFirst}:${cl}${mLast})`, hrs(v));
            wsMatrix.getCell(mTot, 3 + j).numFmt = FMT_H;
        }
        totalRow(wsMatrix, mTot, mCols);

        // ── Task Breakdown
        title(wsBreak, 'Task Breakdown', subtitle, 6);
        const B_HEAD = 4;
        header(wsBreak, B_HEAD, ['Task Category', 'Employee', 'Email', 'Client', 'Total Hours', '% of Total'], [24, 22, 28, 28, 13, 12]);
        const bFirst = B_HEAD + 1, bLast = B_HEAD + Math.max(1, m.taskBreakdown.length), bTot = bLast + 1;
        m.taskBreakdown.forEach((r, i) => {
            const rr = B_HEAD + 1 + i;
            const row = wsBreak.getRow(rr);
            row.getCell(1).value = r.category;
            row.getCell(2).value = r.employee;
            row.getCell(3).value = r.email;
            row.getCell(4).value = r.client;
            row.getCell(5).value = f(sumWhere([CAT, `A${rr}`], [EMAIL, `C${rr}`], [CLIENT, `D${rr}`]), hrs(r.seconds));
            row.getCell(5).numFmt = FMT_H;
            row.getCell(6).value = f(`IF(IF(ISNUMBER($E$${bTot}),$E$${bTot},0)=0,"N/A",E${rr}/$E$${bTot})`, r.share === null ? 'N/A' : r.share);
            row.getCell(6).numFmt = FMT_PCT;
        });
        styleBody(wsBreak, bFirst, bLast, 6);
        wsBreak.getCell(bTot, 1).value = 'TOTAL';
        wsBreak.getCell(bTot, 5).value = f(`SUM(E${bFirst}:E${bLast})`, hrs(m.kpis.totalSec));
        wsBreak.getCell(bTot, 5).numFmt = FMT_H;
        wsBreak.getCell(bTot, 6).value = f(`IF(IF(ISNUMBER(E${bTot}),E${bTot},0)=0,"N/A",1)`, m.kpis.totalSec ? 1 : 'N/A');
        wsBreak.getCell(bTot, 6).numFmt = FMT_PCT;
        totalRow(wsBreak, bTot, 6);
        if (m.taskBreakdown.length) wsBreak.autoFilter = { from: { row: B_HEAD, column: 1 }, to: { row: bLast, column: 6 } };

        // ── Attendance
        title(wsAtt, 'Attendance', subtitle, 8);
        header(wsAtt, 4, ['Employee', 'Working Days', 'Present Days', 'Leave Days', 'Late Arrivals', 'Break Duration (h)', 'Working Hours (h)', 'Missing Check-outs'], [24, 14, 14, 12, 13, 17, 17, 17]);
        if (m.attendance.hasData) {
            m.attendance.rows.forEach((r, i) => {
                const row = wsAtt.getRow(5 + i);
                row.values = [r.employee, r.workingDays, r.presentDays, r.leaveDays === null ? 'N/A' : r.leaveDays, r.lateArrivals, hrs(r.breakSec), hrs(r.workSec), r.missingCheckout];
                row.getCell(6).numFmt = FMT_H;
                row.getCell(7).numFmt = FMT_H;
            });
            const aLast = 4 + m.attendance.rows.length;
            styleBody(wsAtt, 5, aLast, 8);
            const attTot = m.attendance.rows.reduce((a, r) => ({
                p: a.p + r.presentDays,
                l: a.l + (r.leaveDays || 0),
                lt: a.lt + r.lateArrivals,
                br: a.br + r.breakSec,
                wk: a.wk + r.workSec,
                mc: a.mc + r.missingCheckout
            }), { p: 0, l: 0, lt: 0, br: 0, wk: 0, mc: 0 });
            wsAtt.getCell(aLast + 1, 1).value = 'TOTAL';
            [['C', attTot.p], ['D', attTot.l], ['E', attTot.lt], ['F', hrs(attTot.br)], ['G', hrs(attTot.wk)], ['H', attTot.mc]].forEach(([col, val]) => {
                wsAtt.getCell(`${col}${aLast + 1}`).value = f(`SUM(${col}5:${col}${aLast})`, val);
                if (col === 'F' || col === 'G') wsAtt.getCell(`${col}${aLast + 1}`).numFmt = FMT_H;
            });
            totalRow(wsAtt, aLast + 1, 8);
        } else {
            wsAtt.getCell('A5').value = 'No attendance check-ins recorded for this period.';
        }
        wsAtt.getCell(`A${7 + m.attendance.rows.length}`).value = 'Late = first check-in after 9:45 AM. Working hours exclude breaks; days with a missing check-out are not counted.';
        wsAtt.getCell(`A${7 + m.attendance.rows.length}`).font = { italic: true, size: 9, color: { argb: 'FF64748B' } };

        // ── Leave Summary
        const ls = m.leavesSummary || { sundays: [], officialLeaves: [], entries: [], perEmployee: [] };
        title(wsLeaves, 'Leave Summary', subtitle, 7);
        header(wsLeaves, 4, ['Employee', 'Working Days', 'Official Leaves', 'Saturday Off', 'Leave Days', 'Available Hours', 'Approved Leave Breakdown'], [24, 14, 15, 13, 12, 16, 46]);
        ls.perEmployee.forEach((r, i) => {
            const row = wsLeaves.getRow(5 + i);
            const breakdown = r.entries.map(e => `${e.fromDate}${e.toDate && e.toDate !== e.fromDate ? ' to ' + e.toDate : ''} (${e.leaveType}, ${e.days}d)`).join('; ');
            row.values = [r.employee, r.workingDays, r.officialLeaveDays || 0, r.saturdayOffDays || 0, r.leaveDays === null ? 'N/A' : r.leaveDays, hrs(r.availableSec), breakdown || '—'];
            row.getCell(6).numFmt = FMT_H;
            row.getCell(7).alignment = { wrapText: true, vertical: 'top' };
        });
        const lLast = 4 + Math.max(1, ls.perEmployee.length);
        styleBody(wsLeaves, 5, lLast, 7);
        wsLeaves.getCell(lLast + 1, 1).value = 'TOTAL';
        wsLeaves.getCell(lLast + 1, 5).value = f(`SUM(E5:E${lLast})`, ls.perEmployee.reduce((s, r) => s + (r.leaveDays || 0), 0));
        wsLeaves.getCell(lLast + 1, 6).value = f(`SUM(F5:F${lLast})`, hrs(ls.perEmployee.reduce((s, r) => s + r.availableSec, 0)));
        wsLeaves.getCell(lLast + 1, 6).numFmt = FMT_H;
        totalRow(wsLeaves, lLast + 1, 7);
        const lMetaRow = lLast + 3;
        wsLeaves.getCell(lMetaRow, 1).value = 'Sundays (Office Complete Leave)';
        wsLeaves.getCell(lMetaRow, 1).font = { bold: true };
        wsLeaves.getCell(lMetaRow, 2).value = `${ls.sundays.length} (${ls.sundays.join(', ') || 'None'})`;
        wsLeaves.getCell(lMetaRow + 1, 1).value = 'Official Leaves in Period';
        wsLeaves.getCell(lMetaRow + 1, 1).font = { bold: true };
        wsLeaves.getCell(lMetaRow + 1, 2).value = ls.officialLeaves.length
            ? ls.officialLeaves.map(h => `${h.date}${h.endDate && h.endDate !== h.date ? '–' + h.endDate : ''}: ${h.title}`).join('; ')
            : 'None';

        // ── Task Performance
        title(wsPerf, 'Task Performance', subtitle, 7);
        header(wsPerf, 4, ['Employee', 'Assigned', 'Completed', 'Pending', 'In Progress', 'Overdue', 'Rework'], [24, 12, 12, 12, 12, 12, 12]);
        m.performance.forEach((r, i) => { wsPerf.getRow(5 + i).values = [r.employee, r.assigned, r.completed, r.pending, r.inProgress, r.overdue, r.rework]; });
        const pLast = 4 + Math.max(1, m.performance.length);
        styleBody(wsPerf, 5, pLast, 7);
        wsPerf.getCell(pLast + 1, 1).value = 'TOTAL';
        ['B', 'C', 'D', 'E', 'F', 'G'].forEach((col, i) => {
            const key = ['assigned', 'completed', 'pending', 'inProgress', 'overdue', 'rework'][i];
            wsPerf.getCell(`${col}${pLast + 1}`).value = f(`SUM(${col}5:${col}${pLast})`, m.performanceTotals[key]);
        });
        totalRow(wsPerf, pLast + 1, 7);

        // ── QC Report
        title(wsQc, 'QC Report', subtitle, 11);
        header(wsQc, 4, ['Content Writer / Creator', 'QC Reviewer', 'Submission ID', 'Task', 'Client', 'Submission Date', 'Review Status', 'Pass/Fail', 'Failure Reason', 'Rework Rounds', 'QC Time (h)'],
            [22, 20, 16, 40, 22, 14, 14, 10, 44, 13, 12]);
        if (m.qc.rows.length) {
            m.qc.rows.forEach((r, i) => {
                const row = wsQc.getRow(5 + i);
                row.values = [r.creator, r.reviewer, r.submissionId, r.description, r.client, xlDay(r.date), r.reviewStatus, r.result, r.failureReason, r.reworkRounds, hrs(r.qcSeconds)];
                row.getCell(6).numFmt = 'dd-mmm-yyyy';
                row.getCell(11).numFmt = FMT_H;
                row.getCell(8).font = { bold: true, color: { argb: r.result === 'Pass' ? 'FF059669' : r.result === 'Fail' ? 'FFDC2626' : 'FF64748B' } };
                row.getCell(9).alignment = { wrapText: true, vertical: 'top' };
            });
            const qLast = 4 + m.qc.rows.length;
            styleBody(wsQc, 5, qLast, 11);
            const q = qLast + 2;
            [['Reviews', f(`COUNTA(H5:H${qLast})`, m.qc.reviews)], ['Passed', f(`COUNTIF(H5:H${qLast},"Pass")`, m.qc.passed)],
                ['Failed', f(`COUNTIF(H5:H${qLast},"Fail")`, m.qc.failed)],
                ['Pass rate', f(`IF((B${q + 1}+B${q + 2})=0,"N/A",B${q + 1}/(B${q + 1}+B${q + 2}))`, m.qc.passRate === null ? 'N/A' : m.qc.passRate)],
                ['Total QC time (h)', f(`SUM(K5:K${qLast})`, hrs(m.qc.qcSeconds))]].forEach(([l, v], i) => {
                wsQc.getCell(q + i, 1).value = l;
                wsQc.getCell(q + i, 1).font = { bold: true };
                wsQc.getCell(q + i, 2).value = v;
            });
            wsQc.getCell(q + 3, 2).numFmt = FMT_PCT;
            wsQc.getCell(q + 4, 2).numFmt = FMT_H;
        } else {
            wsQc.getCell('A5').value = 'No QC reviews recorded in this period.';
        }

        // ── Shoot Report
        title(wsShoot, 'Shoot & Production Report', subtitle, 9);
        header(wsShoot, 4, ['Shoot ID', 'Title', 'Client', 'Shoot Date', 'Assigned Employees', 'Shoot Duration (h)', 'Production Hours', 'Editing Hours', 'Completion Status'], [20, 32, 22, 13, 36, 17, 16, 14, 18]);
        if (m.shoots.rows.length) {
            m.shoots.rows.forEach((r, i) => {
                const row = wsShoot.getRow(5 + i);
                row.values = [r.shootId, r.title, r.client, xlDay(r.date), r.assignees, r.shootSeconds === null ? 'N/A' : hrs(r.shootSeconds), r.productionSeconds === null ? 'N/A' : hrs(r.productionSeconds), 'N/A', r.status];
                row.getCell(4).numFmt = 'dd-mmm-yyyy';
                row.getCell(6).numFmt = FMT_H;
                row.getCell(7).numFmt = FMT_H;
            });
            styleBody(wsShoot, 5, 4 + m.shoots.rows.length, 9);
        } else {
            wsShoot.getCell('A5').value = 'No shoots scheduled in this period.';
        }
        const sNote = 6 + m.shoots.rows.length;
        wsShoot.getCell(`A${sNote}`).value = 'Shoot duration counts overlapping crew time once. Production hours = person-hours logged on the shoot. Editing hours are N/A: edit tasks are not linked to shoots in the source data.';
        wsShoot.getCell(`A${sNote}`).font = { italic: true, size: 9, color: { argb: 'FF64748B' } };

        // ── Employee Scorecard
        const sc = m.scorecard || { summary: {}, rows: [] };
        const scRows = sc.rows || [];
        title(wsScorecard, 'Employee Scorecard', subtitle, 21);
        header(wsScorecard, 4, [
            'Employee', 'Email', 'Role', 'Total Assigned', 'Jira Assigned', 'Internal Assigned',
            'Completed', 'Pending', 'In Progress', 'Rework Tasks', 'Rework Loops',
            'Working Hours (h)', 'Present Days', 'Working Days', 'Unverified Days', 'Late Arrivals',
            'Break Time (h)', 'Avg Break (m/day)', 'QC Score (%)', 'QC Rating', 'Delivery Score (%)'
        ], [24, 28, 28, 13, 13, 15, 11, 10, 11, 13, 13, 16, 12, 13, 12, 12, 14, 16, 13, 11, 15]);
        if (scRows.length) {
            scRows.forEach((sr, i) => {
                const rr = 5 + i;
                const row = wsScorecard.getRow(rr);
                row.values = [
                    sr.employee, sr.email, sr.role, sr.totalAssigned, sr.jiraAssigned, sr.internalAssigned,
                    sr.completed, sr.pending, sr.inProgress, sr.rework, sr.reworkLoops,
                    hrs(sr.loggedSec), sr.presentDays, sr.workingDays, sr.absentDays, sr.lateArrivals,
                    hrs(sr.breakSec), sr.avgDailyBreakMins,
                    sr.qcScore === null ? 'N/A' : sr.qcScore,
                    sr.qcRating === null ? 'N/A' : sr.qcRating,
                    sr.deliveryScore === null ? 'N/A' : sr.deliveryScore
                ];
                row.getCell(12).numFmt = FMT_H;
                row.getCell(17).numFmt = FMT_H;
            });
            const scLast = 4 + scRows.length;
            styleBody(wsScorecard, 5, scLast, 21);
            const scTot = scLast + 1;
            const scSum = sc.summary || {};
            wsScorecard.getCell(scTot, 1).value = 'TOTAL / AVG';
            [['D', scSum.totalAssigned || 0], ['E', scSum.jiraAssigned || 0], ['F', scSum.internalAssigned || 0],
                ['G', scSum.completed || 0], ['H', scSum.pending || 0], ['I', scSum.inProgress || 0],
                ['J', scSum.rework || 0], ['K', scSum.reworkLoops || 0], ['L', hrs(scSum.loggedSec || 0)],
                ['M', scSum.presentDays || 0], ['N', scSum.workingDays || 0], ['O', scSum.absentDays || 0],
                ['P', scSum.lateArrivals || 0], ['Q', hrs(scSum.breakSec || 0)]].forEach(([col, val]) => {
                wsScorecard.getCell(`${col}${scTot}`).value = f(`SUM(${col}5:${col}${scLast})`, val);
                if (col === 'L' || col === 'Q') wsScorecard.getCell(`${col}${scTot}`).numFmt = FMT_H;
            });
            wsScorecard.getCell(`R${scTot}`).value = scSum.avgDailyBreakMins || 0;
            wsScorecard.getCell(`S${scTot}`).value = scSum.qcScore === null || scSum.qcScore === undefined ? 'N/A' : scSum.qcScore;
            wsScorecard.getCell(`T${scTot}`).value = scSum.qcRating === null || scSum.qcRating === undefined ? 'N/A' : scSum.qcRating;
            wsScorecard.getCell(`U${scTot}`).value = scSum.deliveryScore === null || scSum.deliveryScore === undefined ? 'N/A' : scSum.deliveryScore;
            totalRow(wsScorecard, scTot, 21);
        } else {
            wsScorecard.getCell('A5').value = 'No scorecard data for the selected filters.';
        }

        // ── Report Overview
        title(wsOverview, `${BRAND.name} – One Report`, subtitle, 4);
        wsOverview.getColumn(1).width = 34;
        wsOverview.getColumn(2).width = 22;
        wsOverview.getColumn(3).width = 52;
        wsOverview.getColumn(4).width = 4;
        let r = 4;
        const section = text => {
            wsOverview.getCell(r, 1).value = text;
            wsOverview.getCell(r, 1).font = { bold: true, size: 12, color: { argb: 'FF' + BRAND.primaryDark } };
            r++;
        };
        section('Report filters');
        filterSummary(m).concat([['Access level', { admin: 'Admin – all employees', manager: 'Manager – all team members', lead: 'Team lead – self & direct reports', employee: 'Employee – own report' }[m.scope.level]],
            ['Generated by', (window.currentUser && (window.currentUser.name || window.currentUser.email)) || '']]).forEach(([k, v]) => {
            wsOverview.getCell(r, 1).value = k;
            wsOverview.getCell(r, 1).font = { bold: true };
            wsOverview.getCell(r, 2).value = v;
            r++;
        });
        r++;
        section('Key metrics');
        header(wsOverview, r, ['Metric', 'Value', 'Source / note'], [34, 22, 52]);
        wsOverview.views = [];
        r++;
        const kp = m.kpis;
        const tsRef = col => `'Team Summary'!${col}${tTot}`;
        const kpiRows = [
            ['Total logged hours', f(tsRef('D'), hrs(kp.totalSec)), FMT_H, 'Sum of Time Log duration'],
            ['Client delivery hours', f(tsRef('E'), hrs(kp.clientSec)), FMT_H, 'Work tagged to a client'],
            ['Internal hours', f(tsRef('F'), hrs(kp.internalSec)), FMT_H, 'Work not tagged to a client'],
            ['Business development hours', f(tsRef('G'), hrs(kp.bdSec)), FMT_H, 'Sales / BD tasks'],
            ['Team capacity (hours)', f(tsRef('C'), hrs(kp.capacitySec)), FMT_H, `(Working days − leave) × ${m.settings.hoursPerDay}h${m.period.inProgress ? `, through ${m.period.capacityToStr}` : ''}`],
            ['Team utilization', f(tsRef('I'), kp.utilization === null ? 'N/A' : kp.utilization), FMT_PCT, 'Logged ÷ capacity (N/A when capacity is 0)'],
            ['Employee count', kp.employeeCount, null, ''],
            ['Active clients', kp.activeClients, null, 'Clients with logged hours'],
            ['Total time entries', kp.timeEntries, null, kp.aggregateEntries ? `Excludes ${kp.aggregateEntries} historical monthly aggregate entries` : 'Work sessions'],
            ['Assigned tasks', kp.assigned, null, 'See Task Performance'],
            ['Completed tasks', kp.completed, null, ''],
            ['Pending tasks', kp.pending, null, ''],
            ['QC passed', kp.qcPassed === null ? 'N/A' : kp.qcPassed, null, 'Creator outcomes; QC detail also includes reviewer activity'],
            ['QC failed', kp.qcFailed === null ? 'N/A' : kp.qcFailed, null, ''],
            ['QC pass rate', kp.qcPassRate === null ? 'N/A' : kp.qcPassRate, FMT_PCT, ''],
            ['Rework count', kp.reworkCount === null ? 'N/A' : kp.reworkCount, null, 'Employee-task contributions needing rework']
        ];
        const kFirst = r;
        kpiRows.forEach(([label, val, fmt, note]) => {
            wsOverview.getCell(r, 1).value = label;
            wsOverview.getCell(r, 2).value = val;
            if (fmt) wsOverview.getCell(r, 2).numFmt = fmt;
            wsOverview.getCell(r, 2).alignment = { horizontal: 'right' };
            wsOverview.getCell(r, 3).value = note;
            wsOverview.getCell(r, 3).font = { size: 9, color: { argb: 'FF64748B' } };
            r++;
        });
        styleBody(wsOverview, kFirst, r - 1, 3);
        r++;
        if (m.notes.length) {
            section('Data notes');
            m.notes.forEach(n => { wsOverview.getCell(r, 1).value = '• ' + n; wsOverview.mergeCells(r, 1, r, 3); r++; });
        }

        // ── How to Use
        title(wsHow, 'How to Use This Workbook', subtitle, 2);
        wsHow.getColumn(1).width = 22;
        wsHow.getColumn(2).width = 100;
        [
            ['Report Overview', 'Headline KPIs and the filters used for this export. Hour KPIs link to the Team Summary totals.'],
            ['Setup', 'Period, standard hours per day and each employee\'s working days, leave days and available hours. Change the hours-per-day cell (yellow) to recalculate capacity and utilization.'],
            ['Time Log', 'Every work entry in the report. All hour totals in the other sheets are formulas (SUMIFS / SUMPRODUCT) over this sheet, so editing a duration here updates every summary.'],
            ['Team Summary', 'Available vs logged hours per employee, split into client, internal and business development work. Utilization shows N/A when available hours are zero.'],
            ['Client Summary', 'Hours per client with share of total team hours. "Internal (VilPower)" collects work not tagged to a client.'],
            ['Member x Client', 'Hours per employee per client with row and column totals.'],
            ['Task Breakdown', 'Hours by task category, employee and client. Task category is derived from the task title.'],
            ['Attendance', 'Working, present and leave days, late arrivals, breaks and working hours from check-in/check-out records.'],
            ['Task Performance', 'Assigned, completed, pending, in-progress, overdue and rework task counts per employee.'],
            ['QC Report', 'Every QC review in the period with pass/fail result, failure reasons, rework rounds and QC time.'],
            ['Shoot Report', 'Shoots scheduled in the period. Shoot duration counts overlapping crew time once.'],
            ['Employee Scorecard', 'Per-employee executive scorecard: Jira vs Internal task counts, rework loops, hours, attendance days, break time, QC score and on-time delivery score.'],
            ['Entry Type', `"${window.OneReportEngine.AGGREGATE_LABEL}" rows are imported monthly totals, not individual work sessions. They count towards hours but have no start/end time.`],
            ['Breaks', 'Breaks are never counted as work hours.']
        ].forEach(([k, v], i) => {
            const row = wsHow.getRow(4 + i);
            row.getCell(1).value = k;
            row.getCell(1).font = { bold: true, color: { argb: 'FF' + BRAND.primaryDark } };
            row.getCell(2).value = v;
            row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
            row.getCell(1).alignment = { vertical: 'top' };
        });

        // Print setup for all sheets
        wb.eachSheet(ws => {
            ws.pageSetup = Object.assign({}, ws.pageSetup, { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 });
            ws.headerFooter = { oddFooter: `&L${BRAND.name} – ${m.period.label}&RPage &P of &N` };
        });
        return wb;
    }

    // ─────────────────────────────────────────────────────────────
    // PDF
    // ─────────────────────────────────────────────────────────────

    async function imageToDataUrl(src) {
        try {
            const res = await fetch(src);
            if (!res.ok) return null;
            const blob = await res.blob();
            return await new Promise(resolve => {
                const fr = new FileReader();
                fr.onload = () => resolve(fr.result);
                fr.onerror = () => resolve(null);
                fr.readAsDataURL(blob);
            });
        } catch (e) { return null; }
    }

    // PDF design tokens (RGB). A4 portrait, units in pt.
    const PDF = {
        ink: [15, 23, 42],        // headings, values
        body: [51, 65, 85],       // table text
        muted: [100, 116, 139],   // labels, descriptions
        faint: [148, 163, 184],   // footers, hints
        line: [226, 232, 240],    // dividers, card borders
        soft: [248, 250, 252],    // table header, info boxes
        tint: [238, 242, 255],    // totals row
        accent: [79, 70, 229],    // brand indigo, used sparingly
        good: [5, 150, 105],
        bad: [225, 29, 72],
        white: [255, 255, 255]
    };

    async function exportPdf() {
        if (!state.requests || !state.officialLeaves) {
            setBusy('or-btn-pdf', true, 'Loading leaves…');
            await ensureLeaveDataLoaded();
        }
        const m = buildModel();
        if (!m) {
            setBusy('or-btn-pdf', false);
            return;
        }
        setBusy('or-btn-pdf', true, 'Building…');
        try {
            await loadScript(LIBS.jspdf);
            await loadScript(LIBS.autotable);
            const { jsPDF } = window.jspdf;
            const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4', compress: true });
            // Built-in PDF fonts only cover Latin-1, so swap dashes and drop other symbols.
            const pdfSafe = t => String(t === null || t === undefined ? '' : t).replace(/[–—]/g, '-').replace(/•/g, '-').replace(/[^\x00-\xFF]/g, '');
            const rawText = doc.text.bind(doc);
            doc.text = (t, ...rest) => rawText(Array.isArray(t) ? t.map(pdfSafe) : pdfSafe(t), ...rest);

            const W = doc.internal.pageSize.getWidth();   // 595
            const H = doc.internal.pageSize.getHeight();  // 842
            const M = 44;                                  // side margin
            const TOP = 66;                                // content top below the running header
            const BOTTOM = H - 54;                         // content bottom above the footer
            const CW = W - 2 * M;                          // content width
            const k = m.kpis;
            const viewer = (window.currentUser && (window.currentUser.name || window.currentUser.email)) || '';
            const generated = new Date(m.generatedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
            const periodTitle = m.period.isFullMonth ? m.period.label : `${fmtDate(m.period.fromStr)} – ${fmtDate(m.period.toStr)}`;
            const icon = await imageToDataUrl('img/favicon-192.png');

            // ── Drawing helpers
            const setColor = (kind, c) => doc['set' + kind](c[0], c[1], c[2]);
            const text = (str, x, y, o = {}) => {
                doc.setFont('helvetica', o.bold ? 'bold' : 'normal');
                doc.setFontSize(o.size || 9);
                setColor('TextColor', o.color || PDF.body);
                const opt = {};
                if (o.align) opt.align = o.align;
                if (o.charSpace) opt.charSpace = o.charSpace;
                doc.text(String(str), x, y, opt);
            };
            // Small letter-spaced caps. jsPDF mis-measures right-aligned text with charSpace,
            // so right alignment is done by measuring the width ourselves.
            const label = (str, x, y, o = {}) => {
                const s = String(str).toUpperCase(), size = o.size || 6.5, cs = 0.6;
                let lx = x;
                if (o.align === 'right') {
                    doc.setFont('helvetica', 'bold'); doc.setFontSize(size);
                    lx = x - (doc.getTextWidth(s) + cs * (s.length - 1));
                }
                text(s, lx, y, { size, bold: true, color: o.color || PDF.muted, charSpace: cs });
            };
            const hline = (yy, c = PDF.line, w = 0.6, x1 = M, x2 = W - M) => { setColor('DrawColor', c); doc.setLineWidth(w); doc.line(x1, yy, x2, yy); };
            const fit = (str, width, size, bold) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(size); const l = doc.splitTextToSize(pdfSafe(str), width); return l.length > 1 ? l[0].replace(/\s*\S{0,3}$/, '') + '…' : (l[0] || ''); };
            const card = (x, yy, w, h, fill = PDF.white) => { setColor('FillColor', fill); setColor('DrawColor', PDF.line); doc.setLineWidth(0.7); doc.roundedRect(x, yy, w, h, 4, 4, fill === PDF.white ? 'FD' : 'F'); };

            let y = 0;
            const newPage = () => { doc.addPage(); y = TOP; };
            const ensure = need => { if (y + need > BOTTOM) newPage(); };

            const section = (title, desc) => {
                ensure(110);
                setColor('FillColor', PDF.accent);
                doc.rect(M, y - 10, 3, 14, 'F');
                text(title, M + 11, y + 1, { size: 12.5, bold: true, color: PDF.ink });
                if (desc) text(desc, M + 11, y + 15, { size: 8, color: PDF.muted });
                y += desc ? 28 : 18;
            };

            const table = ({ head, body, foot, numeric = [], widths = {}, empty, tone }) => {
                if (!body.length) {
                    card(M, y, CW, 32, PDF.soft);
                    text(empty || 'No data for the selected filters.', M + 12, y + 19.5, { size: 8.5, color: PDF.muted });
                    y += 32 + 30;
                    return;
                }
                const columnStyles = {};
                numeric.forEach(i => { columnStyles[i] = { halign: 'right' }; });
                Object.entries(widths).forEach(([i, w]) => { columnStyles[i] = Object.assign(columnStyles[i] || {}, { cellWidth: w }); });
                doc.autoTable({
                    head: [head], body, foot: foot ? [foot] : undefined, showFoot: 'lastPage', showHead: 'everyPage',
                    startY: y, margin: { left: M, right: M, top: TOP, bottom: H - BOTTOM },
                    theme: 'plain',
                    styles: { font: 'helvetica', fontSize: 8, textColor: PDF.body, cellPadding: { top: 5.5, bottom: 5.5, left: 6, right: 6 }, overflow: 'linebreak', valign: 'middle', lineWidth: 0 },
                    headStyles: { fillColor: PDF.soft, textColor: PDF.muted, fontStyle: 'bold', fontSize: 6.6, cellPadding: { top: 6, bottom: 6, left: 6, right: 6 } },
                    footStyles: { fillColor: PDF.tint, textColor: PDF.ink, fontStyle: 'bold' },
                    columnStyles,
                    didParseCell: d => {
                        d.cell.text = (d.cell.text || []).map(pdfSafe);
                        if (d.section === 'head') {
                            d.cell.text = d.cell.text.map(s => s.toUpperCase());
                            if (numeric.includes(d.column.index)) d.cell.styles.halign = 'right';
                        }
                        if (d.section === 'foot' && numeric.includes(d.column.index)) d.cell.styles.halign = 'right';
                        if (d.section === 'body') {
                            if (d.column.index === 0) { d.cell.styles.textColor = PDF.ink; d.cell.styles.fontStyle = 'bold'; }
                            const c = tone ? tone(d.cell.raw, d.column.index) : null;
                            if (c) { d.cell.styles.textColor = c; d.cell.styles.fontStyle = 'bold'; }
                        }
                    },
                    didDrawCell: d => {
                        const c = d.cell;
                        if (d.section === 'body' || d.section === 'head') hline(c.y + c.height, PDF.line, 0.5, c.x, c.x + c.width);
                        if (d.section === 'foot') hline(c.y, PDF.accent, 0.8, c.x, c.x + c.width);
                    }
                });
                y = doc.lastAutoTable.finalY + 30;
            };

            // ════════════════ Page 1 – summary ════════════════
            y = 50;
            if (icon) { try { doc.addImage(icon, 'PNG', M, y - 15, 20, 20); } catch (e) { /* ignore bad image */ } }
            text(BRAND.name, M + (icon ? 27 : 0), y, { size: 11, bold: true, color: PDF.ink });
            label('One Report', W - M, y, { align: 'right', color: PDF.accent, size: 7 });
            y += 14;
            hline(y);

            y += 44;
            label('Monthly agency report', M, y, { size: 7.5, color: PDF.accent });
            y += 30;
            text(periodTitle, M, y, { size: 28, bold: true, color: PDF.ink });
            y += 19;
            const range = `${fmtDate(m.period.fromStr)} – ${fmtDate(m.period.toStr)}` +
                (m.period.inProgress && m.period.capacityToStr ? `   ·   In progress, figures up to ${fmtDate(m.period.capacityToStr)}` : '');
            text(range, M, y, { size: 10, color: PDF.muted });
            y += 26;

            // Details: scope · filters · generated
            const scopeText = { admin: 'All employees (admin view)', manager: 'All team members (manager view)', lead: 'You and your direct reports', employee: 'Own report' }[m.scope.level] || '—';
            const activeFilters = filterSummary(m).slice(1).filter(([, v]) => !/^All /.test(v) && v !== 'Jira + Internal').map(([kk, v]) => `${kk}: ${v}`);
            const details = [['Scope', scopeText], ['Filters', activeFilters.join(' · ') || 'None – all data'], ['Generated', `${generated}${viewer ? ' by ' + viewer : ''}`]];
            const colW = CW / 3;
            doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
            const detailLines = details.map(([, v]) => doc.splitTextToSize(pdfSafe(v), colW - 24).slice(0, 3));
            const detailH = 30 + Math.max(...detailLines.map(l => l.length)) * 11;
            card(M, y, CW, detailH, PDF.soft);
            details.forEach(([kk], i) => {
                const x = M + 14 + i * colW;
                label(kk, x, y + 16);
                detailLines[i].forEach((ln, j) => text(ln, x, y + 30 + j * 11, { size: 8.5, color: PDF.ink }));
            });
            y += detailH + 32;

            // Key figures – four groups of four cards
            text('Key figures', M, y, { size: 12.5, bold: true, color: PDF.ink });
            y += 16;
            const share = s => (k.totalSec ? `${fmtPct(s / k.totalSec)} of logged time` : '');
            const groups = [
                ['Time', [
                    ['Total logged', fmtH(k.totalSec), `${k.timeEntries} work sessions`],
                    ['Client delivery', fmtH(k.clientSec), share(k.clientSec)],
                    ['Internal', fmtH(k.internalSec), share(k.internalSec)],
                    ['Business development', fmtH(k.bdSec), share(k.bdSec)]]],
                ['Capacity', [
                    ['Team capacity', fmtH(k.capacitySec), `${m.settings.hoursPerDay} h per working day`],
                    ['Utilization', fmtPct(k.utilization), 'logged ÷ capacity'],
                    ['Employees', fmtNum(k.employeeCount), 'in this report'],
                    ['Active clients', fmtNum(k.activeClients), 'with logged hours']]],
                ['Delivery', [
                    ['Assigned tasks', fmtNum(k.assigned), 'in this period'],
                    ['Completed', fmtNum(k.completed), k.assigned ? `${fmtPct(k.completed / k.assigned)} of assigned` : ''],
                    ['Pending', fmtNum(k.pending), 'open at period end'],
                    ['Overdue', fmtNum(m.performanceTotals.overdue), 'open and past due']]],
                ['Quality', [
                    ['QC reviews', k.qcPassed === null ? 'N/A' : fmtNum(k.qcPassed + k.qcFailed), 'in this period'],
                    ['Passed', fmtNum(k.qcPassed), 'first or later round'],
                    ['Pass rate', fmtPct(k.qcPassRate), 'passed ÷ reviewed'],
                    ['Rework', fmtNum(k.reworkCount), 'tasks needing rework']]]
            ];
            const gap = 8, cardW = (CW - gap * 3) / 4, cardH = 52;
            groups.forEach(([g, cards]) => {
                label(g, M, y);
                y += 7;
                cards.forEach(([lbl, val, sub], i) => {
                    const x = M + i * (cardW + gap);
                    card(x, y, cardW, cardH);
                    text(fit(lbl, cardW - 20, 7.5, false), x + 10, y + 15, { size: 7.5, color: PDF.muted });
                    text(String(val), x + 10, y + 34, { size: 15, bold: true, color: PDF.ink });
                    if (sub) text(fit(sub, cardW - 20, 6.5, false), x + 10, y + 45, { size: 6.5, color: PDF.faint });
                });
                y += cardH + 16;
            });

            // At a glance – top clients and employees with proportion bars
            y += 6;
            const half = (CW - 24) / 2;
            const miniList = (title, rows, x, y0) => {
                label(title, x, y0);
                let yy = y0 + 14;
                if (!rows.length) { text('No time logged', x, yy + 8, { size: 8.5, color: PDF.muted }); return yy + 22; }
                rows.forEach(([name, val, frac]) => {
                    text(fit(name, half - 110, 8.5, true), x, yy + 8, { size: 8.5, bold: true, color: PDF.ink });
                    text(val, x + half, yy + 8, { size: 8, color: PDF.body, align: 'right' });
                    setColor('FillColor', PDF.soft); doc.roundedRect(x, yy + 13, half, 3, 1.5, 1.5, 'F');
                    setColor('FillColor', PDF.accent); doc.roundedRect(x, yy + 13, Math.max(3, half * Math.min(1, frac)), 3, 1.5, 1.5, 'F');
                    yy += 23;
                });
                return yy;
            };
            const topClients = m.clients.slice(0, 5).map(c => [c.client, `${fmtH(c.seconds)}  ·  ${fmtPct(c.share)}`, k.totalSec ? c.seconds / k.totalSec : 0]);
            const teamSorted = m.team.filter(r => r.loggedSec > 0).sort((a, b) => b.loggedSec - a.loggedSec).slice(0, 5);
            const maxLogged = Math.max(1, ...teamSorted.map(r => r.loggedSec));
            const topTeam = teamSorted.map(r => [r.employee, `${fmtH(r.loggedSec)}  ·  ${fmtPct(r.utilization)} utilized`, r.loggedSec / maxLogged]);
            ensure(150);
            text('At a glance', M, y, { size: 12.5, bold: true, color: PDF.ink });
            y += 18;
            const yA = miniList('Top clients by hours', topClients, M, y);
            const yB = miniList('Hours by employee', topTeam, M + half + 24, y);
            y = Math.max(yA, yB) + 14;

            // Notes
            if (m.notes.length) {
                doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
                const lines = m.notes.flatMap(n => doc.splitTextToSize(pdfSafe('–  ' + n), CW - 28));
                const h = 26 + lines.length * 10.5;
                ensure(h);
                card(M, y, CW, h, PDF.soft);
                label('Notes', M + 14, y + 15);
                lines.forEach((ln, i) => text(ln, M + 14, y + 28 + i * 10.5, { size: 7.5, color: PDF.muted }));
                y += h + 10;
            }

            // ════════════════ Charts ════════════════
            const chartW = (CW - 14) / 2, chartH = 178;
            const imgs = chartImages(m, { w: Math.round(chartW - 22), h: Math.round(chartH - 40), font: 6.5 });
            const charted = CHARTS.filter(([id]) => imgs[id]);
            if (charted.length) {
                newPage();
                section('Charts', 'Visual summary of the figures in this report.');
                for (let i = 0; i < charted.length; i += 2) {
                    ensure(chartH);
                    charted.slice(i, i + 2).forEach(([id, title], j) => {
                        const x = M + j * (chartW + 14);
                        card(x, y, chartW, chartH);
                        text(title, x + 12, y + 18, { size: 9, bold: true, color: PDF.ink });
                        doc.addImage(imgs[id], 'PNG', x + 11, y + 28, chartW - 22, chartH - 40, undefined, 'FAST');
                    });
                    y += chartH + 14;
                }
            }

            // ════════════════ Detail sections ════════════════
            newPage();
            const tt = m.team.reduce((a, r) => ({ av: a.av + r.availableSec, lg: a.lg + r.loggedSec, cl: a.cl + r.clientSec, in: a.in + r.internalSec, bd: a.bd + r.bdSec, lv: a.lv === null || r.leaveDays === null ? null : a.lv + r.leaveDays }), { av: 0, lg: 0, cl: 0, in: 0, bd: 0, lv: 0 });
            section('Team summary', 'Available versus logged hours per employee, split by type of work.');
            table({
                head: ['Employee', 'Available', 'Logged', 'Client', 'Internal', 'Bus. dev.', 'Leave', 'Utilization'],
                body: m.team.map(r => [r.employee, fmtH(r.availableSec), fmtH(r.loggedSec), fmtH(r.clientSec), fmtH(r.internalSec), fmtH(r.bdSec), fmtNum(r.leaveDays), fmtPct(r.utilization)]),
                foot: ['Total', fmtH(tt.av), fmtH(tt.lg), fmtH(tt.cl), fmtH(tt.in), fmtH(tt.bd), fmtNum(tt.lv), fmtPct(k.utilization)],
                numeric: [1, 2, 3, 4, 5, 6, 7], widths: { 0: 110 }
            });

            section('Client summary', 'Hours per client and their share of the team\'s logged time.');
            table({
                head: ['Client', 'Hours', 'Share', 'Employees', 'Main task category'],
                body: m.clients.map(c => [c.client, fmtH(c.seconds), fmtPct(c.share), c.employeeCount, c.topCategory]),
                foot: ['Total', fmtH(k.totalSec), k.totalSec ? '100.0%' : 'N/A', '', ''],
                numeric: [1, 2, 3], widths: { 0: 150 }
            });

            const cats = Object.entries(m.categoryTotals).sort((a, b) => b[1] - a[1]);
            section('Task categories', 'Where the time went, by type of task.');
            table({
                head: ['Task category', 'Hours', 'Share'],
                body: cats.map(([c, s]) => [c, fmtH(s), fmtPct(k.totalSec ? s / k.totalSec : null)]),
                foot: ['Total', fmtH(k.totalSec), k.totalSec ? '100.0%' : 'N/A'],
                numeric: [1, 2]
            });

            const pt = m.performanceTotals;
            section('Task performance', 'Completed = finished in the period · Pending = open at period end · Overdue = open and past due.');
            table({
                head: ['Employee', 'Assigned', 'Completed', 'Pending', 'In progress', 'Overdue', 'Rework'],
                body: m.performance.map(r => [r.employee, r.assigned, r.completed, r.pending, r.inProgress, r.overdue, r.rework]),
                foot: ['Total', pt.assigned, pt.completed, pt.pending, pt.inProgress, pt.overdue, pt.rework],
                numeric: [1, 2, 3, 4, 5, 6], widths: { 0: 120 }
            });

            section('Quality checks', `${m.qc.reviews} review${m.qc.reviews === 1 ? '' : 's'} · ${m.qc.passed} passed · ${m.qc.failed} sent to rework · pass rate ${fmtPct(m.qc.passRate)}`);
            table({
                head: ['Creator', 'Reviewer', 'Task', 'Date', 'Result', 'Failure reason', 'Round', 'QC time'],
                body: m.qc.rows.map(r => [r.creator, r.reviewer, r.description || r.submissionId, fmtDate(r.date), r.result, r.failureReason || '–', r.reworkRounds, fmtH(r.qcSeconds)]),
                foot: m.qc.rows.length ? ['Total', '', `${m.qc.reviews} reviews`, '', '', '', '', fmtH(m.qc.qcSeconds)] : null,
                numeric: [6, 7], widths: { 0: 58, 1: 54, 3: 62, 4: 44, 6: 42, 7: 46 },
                tone: (v, col) => col === 4 ? (v === 'Pass' ? PDF.good : v === 'Fail' ? PDF.bad : null) : null,
                empty: 'No QC reviews recorded in this period.'
            });

            section('Shoots & production', 'Shoot duration counts overlapping crew time once; production hours are total person-hours.');
            table({
                head: ['Shoot', 'Client', 'Date', 'Crew', 'Duration', 'Person-hours', 'Status'],
                body: m.shoots.rows.map(r => [r.title || r.shootId, r.client, fmtDate(r.date), r.assignees, fmtH(r.shootSeconds), fmtH(r.productionSeconds), r.status]),
                numeric: [4, 5], widths: { 0: 110, 2: 58 },
                empty: 'No shoots scheduled in this period.'
            });

            section('Attendance', 'Late = first check-in after 9:45 AM · working hours exclude breaks.');
            table({
                head: ['Employee', 'Working days', 'Present', 'Leave', 'Late', 'Breaks', 'Working hours', 'No check-out'],
                body: m.attendance.hasData ? m.attendance.rows.map(r => [r.employee, r.workingDays, r.presentDays, fmtNum(r.leaveDays), r.lateArrivals, fmtH(r.breakSec), fmtH(r.workSec), r.missingCheckout || '–']) : [],
                numeric: [1, 2, 3, 4, 5, 6, 7], widths: { 0: 110 },
                empty: 'No attendance check-ins recorded for this period.'
            });

            const lsPdf = m.leavesSummary || { sundays: [], officialLeaves: [], perEmployee: [] };
            const officialTxt = lsPdf.officialLeaves.length
                ? ` · Official leaves: ${lsPdf.officialLeaves.map(h => `${h.title} (${fmtDate(h.date)})`).join(', ')}`
                : '';
            section('Leave summary', `${lsPdf.sundays.length} Sundays (office complete leave)${officialTxt}`);
            table({
                head: ['Employee', 'Working days', 'Official leaves', 'Sat. off', 'Leave days', 'Available'],
                body: lsPdf.perEmployee.map(r => [r.employee, r.workingDays, r.officialLeaveDays || 0, r.saturdayOffDays || 0, fmtNum(r.leaveDays), fmtH(r.availableSec)]),
                numeric: [1, 2, 3, 4, 5], widths: { 0: 140 }
            });

            const scPdf = m.scorecard || { summary: {}, rows: [] };
            const scSumPdf = scPdf.summary || {};
            section('Employee scorecard', 'Task mix (Jira vs Internal), rework loops, attendance, breaks, QC score and on-time delivery.');
            table({
                head: ['Employee', 'Tasks (J/I)', 'Done / Pend', 'Rework', 'Hours', 'Attendance', 'Break', 'QC', 'Delivery'],
                body: (scPdf.rows || []).map(sr => [
                    sr.employee,
                    `${sr.totalAssigned} (${sr.jiraAssigned}/${sr.internalAssigned})`,
                    `${sr.completed} / ${sr.pending}`,
                    `${sr.rework} (${sr.reworkLoops})`,
                    `${sr.loggedHours.toFixed(1)}h`,
                    `${sr.presentDays}/${sr.workingDays}`,
                    fmtHm(sr.breakSec),
                    sr.qcScore === null ? 'N/A' : `${sr.qcScore}%`,
                    sr.deliveryScore === null ? 'N/A' : `${sr.deliveryScore}%`
                ]),
                foot: (scPdf.rows || []).length ? [
                    'Total / Avg',
                    `${scSumPdf.totalAssigned || 0} (${scSumPdf.jiraAssigned || 0}/${scSumPdf.internalAssigned || 0})`,
                    `${scSumPdf.completed || 0} / ${scSumPdf.pending || 0}`,
                    `${scSumPdf.rework || 0} (${scSumPdf.reworkLoops || 0})`,
                    `${Number(scSumPdf.loggedHours || 0).toFixed(1)}h`,
                    `${scSumPdf.presentDays || 0}/${scSumPdf.workingDays || 0}`,
                    fmtHm(scSumPdf.breakSec || 0),
                    scSumPdf.qcScore === null || scSumPdf.qcScore === undefined ? 'N/A' : `${scSumPdf.qcScore}%`,
                    scSumPdf.deliveryScore === null || scSumPdf.deliveryScore === undefined ? 'N/A' : `${scSumPdf.deliveryScore}%`
                ] : null,
                numeric: [1, 2, 3, 4, 5, 6, 7, 8],
                widths: { 0: 95 },
                empty: 'No employee scorecard data for this period.'
            });

            // ════════════════ Running header & footer ════════════════
            const pages = doc.internal.getNumberOfPages();
            for (let p = 1; p <= pages; p++) {
                doc.setPage(p);
                if (p > 1) {
                    text(`One Report  ·  ${periodTitle}`, M, 36, { size: 7.5, color: PDF.muted });
                    text(BRAND.name, W - M, 36, { size: 7.5, bold: true, color: PDF.ink, align: 'right' });
                    hline(44);
                }
                hline(H - 40);
                text(`Confidential  ·  Generated ${generated}`, M, H - 27, { size: 7, color: PDF.faint });
                text(`Page ${p} of ${pages}`, W - M, H - 27, { size: 7, color: PDF.faint, align: 'right' });
            }
            doc.save(`${fileBase(m)}.pdf`);
            notify('PDF report downloaded', 'success');
        } catch (e) {
            console.error('[OneReport] PDF export failed', e);
            notify('PDF export failed: ' + e.message, 'error');
        } finally {
            setBusy('or-btn-pdf', false);
        }
    }

    // ─────────────────────────────────────────────────────────────
    // Public API
    // ─────────────────────────────────────────────────────────────

    window.OneReport = {
        init() {
            if (typeof window.loadAllTimeLogs === 'function') window.loadAllTimeLogs();
            if (typeof window.loadAttendanceEvents === 'function') window.loadAttendanceEvents();
            if (typeof window.loadQcReports === 'function') window.loadQcReports();
            loadRequests();
            render();
        },
        refresh() { if ($(PANEL_ID) && !$(PANEL_ID).classList.contains('hidden')) refresh(); },
        reloadLeaves() {
            return Promise.all([ensureRequestsLoaded(true), ensureOfficialLeavesLoaded(true)]).then(() => {
                refresh();
            });
        },
        setPeriodMode(mode) {
            state.period.mode = mode;
            if (mode === 'custom' && (!state.period.from || !state.period.to)) {
                const r = window.OneReportEngine.resolvePeriod({ mode: 'current_month' });
                state.period.from = r.fromStr;
                state.period.to = r.toStr;
            }
            syncPeriodInputs();
            render();
        },
        setPeriodValue(key, val) { state.period[key] = val; render(); },
        setFilter(key, val) { state.filters[key] = val; state.logLimit = 200; render(); },
        openMonthlyReport(email) {
            const row = state.model?.scorecard?.rows?.find(r => r.email === email);
            if (!row || !window.MyMonthlyReport || typeof window.switchView !== 'function') return;
            if (window.MyMonthlyReport.openFromOneReport(email, state.model.period)) {
                window.switchView('my-monthly-report');
            }
        },
        resetFilters() {
            state.period = { mode: 'current_month', month: '', from: '', to: '' };
            state.filters = { employee: 'all', client: 'all', category: 'all', source: 'all' };
            state.logLimit = 200;
            renderShell();
            render();
        },
        switchTab,
        showMoreLogs() { state.logLimit += 500; renderTab(); },
        exportExcel,
        exportPdf,
        exportCsv,
        getModel: () => state.model,
        getCalendarData: () => {
            const E = window.OneReportEngine;
            const scope = E.resolveScope(window.currentUser, E.browserScopeContext());
            const normalize = e => window.OneDeskReportingEngine?.normalizeEmail(e) || String(e || '').trim().toLowerCase();
            return { requests: state.requests ? state.requests.filter(r => scope.emails === null || scope.emails.has(normalize(r.userId || r.userEmail || r.email))) : null,
                officialLeaves: scope.level === 'none' ? null : state.officialLeaves };
        },
        loadCalendarData: loadRequests,
        _buildWorkbook: buildWorkbook
    };
})(window);
