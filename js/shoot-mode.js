/**
 * OneDesk Shoot Mode - Shared Field Production Module
 * Powers both standalone `shoot.html` and the integrated Shoot Mode in `index.html` / Android APK.
 * Features: Live Shoot Timer (Start / Pause with reason / Resume / Complete),
 * Mobile Agenda & Month Calendar, Add/Edit Shoot, Field Notes with GPS tags,
 * Interactive To-Do / Shot-List & Gear Checklists with templates, and Offline Queue.
 */
(function (global) {
    'use strict';

    const SHOOT_STATUSES = ['Shoot Needed', 'Shoot Planned', 'Shoot In Progress', 'Shoot Completed', 'Shoot Cancelled'];
    const PAUSE_REASONS = [
        'Travel / Transit',
        'Lighting / Setup',
        'Client Waiting',
        'Lunch / Break',
        'Weather / Power',
        'Other'
    ];
    const NOTE_CATEGORIES = [
        'Shot Update',
        'Audio / Lighting',
        'Client Feedback',
        'Retake Needed',
        'Travel / Expense'
    ];
    const TODO_TEMPLATES = {
        outdoor_reel: {
            label: 'Outdoor Reel Shoot',
            items: [
                { text: 'Check camera batteries, ND filter & SD cards', section: 'gear' },
                { text: 'Test wireless mic & wind muff audio levels', section: 'gear' },
                { text: 'Capture location establishing wide shots', section: 'shots' },
                { text: 'Film main A-roll / hook lines (3 takes)', section: 'shots' },
                { text: 'Shoot B-roll close-ups & movement transitions', section: 'shots' },
                { text: 'Verify footage playback & audio sync before wrap', section: 'wrap' },
                { text: 'Back up cards & pack all gear', section: 'wrap' }
            ]
        },
        testimonial: {
            label: 'Client Testimonial',
            items: [
                { text: 'Set tripod, framing & key/fill lighting', section: 'gear' },
                { text: 'Clip lapel mic & record 10s room tone', section: 'gear' },
                { text: 'Record intro & client problem/solution story', section: 'shots' },
                { text: 'Capture reaction & candid office B-roll', section: 'shots' },
                { text: 'Get client approval on key talking points', section: 'wrap' }
            ]
        },
        product_shoot: {
            label: 'Product / Studio Shoot',
            items: [
                { text: 'Clean product surface & prepare props/backdrop', section: 'gear' },
                { text: 'Shoot hero angles (front, 45-deg, macro details)', section: 'shots' },
                { text: 'Shoot lifestyle / in-use demo clips', section: 'shots' },
                { text: 'Capture vertical & horizontal framing variants', section: 'shots' },
                { text: 'Confirm shot list complete with client/lead', section: 'wrap' }
            ]
        }
    };

    const OFFLINE_QUEUE_KEY = 'worksync_shoot_offline_queue';
    const ACTIVE_TASK_STORAGE_KEY = 'worksync_active_task';

    const state = {
        initialized: false,
        bridge: null,
        containerId: 'shoot-mode-root',
        rawManualTasks: {},
        shootDetails: {},
        shootGroups: [],
        viewMode: 'agenda', // 'agenda' | 'calendar'
        scope: 'all', // 'mine' | 'all'
        statusFilter: 'active', // 'all' | 'active' | 'planned' | 'completed'
        searchQuery: '',
        calendarDate: new Date(),
        selectedDateStr: '',
        activeWorkspaceGroupId: null,
        workspaceTab: 'todos', // 'todos' | 'notes' | 'crew'
        todoSectionFilter: 'all', // 'all' | 'gear' | 'shots' | 'wrap'
        editingGroupId: null,
        pausePickerGroupId: null,
        pendingNoteGps: null,
        unsubs: [],
        offlineQueue: [],
        // Standalone timer state (used when hostTimer is not supplied)
        standaloneTimer: {
            activeTaskId: null,
            taskSeconds: 0,
            taskBaseSeconds: 0,
            taskStartTime: null,
            taskOnHold: false,
            activeTaskSnapshot: null,
            timerRef: null,
            lastSyncSec: 0
        },
        liveClockInterval: null
    };

    function todayYmd() {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function esc(v) {
        return String(v ?? '').replace(/[&<>"']/g, ch => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }

    function formatDuration(sec) {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        const h = Math.floor(s / 3600);
        const m = Math.floor((s % 3600) / 60);
        const r = s % 60;
        return [h, m, r].map(n => String(n).padStart(2, '0')).join(':');
    }

    function formatTime12h(timeStr) {
        if (!timeStr) return '';
        const parts = String(timeStr).split(':');
        if (parts.length < 2) return timeStr;
        let h = parseInt(parts[0], 10);
        const m = parts[1].slice(0, 2);
        if (Number.isNaN(h)) return timeStr;
        const ampm = h >= 12 ? 'PM' : 'AM';
        h = h % 12 || 12;
        return `${h}:${m} ${ampm}`;
    }

    function formatShortDate(dateStr) {
        if (!dateStr) return 'No date';
        const parts = String(dateStr).slice(0, 10).split('-').map(Number);
        if (parts.length !== 3 || parts.some(Number.isNaN)) return dateStr;
        const d = new Date(parts[0], parts[1] - 1, parts[2]);
        const today = todayYmd();
        const tmr = new Date();
        tmr.setDate(tmr.getDate() + 1);
        const tmrStr = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, '0')}-${String(tmr.getDate()).padStart(2, '0')}`;
        if (dateStr === today) return 'Today · ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
        if (dateStr === tmrStr) return 'Tomorrow · ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
        return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    }

    function formatTimeAgo(ts) {
        if (!ts) return '';
        const d = new Date(Number(ts));
        if (Number.isNaN(d.getTime())) return '';
        return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ' · ' + d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    }

    function getBridge() {
        return state.bridge || {};
    }

    function getUser() {
        const b = getBridge();
        return typeof b.getCurrentUser === 'function' ? b.getCurrentUser() : (global.currentUser || null);
    }

    function getUsersList() {
        const b = getBridge();
        const map = typeof b.getUsersMap === 'function' ? b.getUsersMap() : global.allUsersMap;
        if (map && typeof map.values === 'function') {
            return Array.from(map.values()).filter(u => u && u.email && u.email !== '123');
        }
        return [];
    }

    function getClientsList() {
        const b = getBridge();
        const list = typeof b.getClients === 'function' ? b.getClients() : (global.customClients || global.CLIENTS || []);
        return Array.isArray(list) ? list : [];
    }

    function emailKey(email) {
        const b = getBridge();
        if (typeof b.eKey === 'function') return b.eKey(email);
        return String(email || '').toLowerCase().trim().replace(/[@.]/g, '_');
    }

    function notify(msg, type = 'info') {
        const b = getBridge();
        if (typeof b.toast === 'function') b.toast(msg, type);
        else if (typeof global.toast === 'function') global.toast(msg, type);
        else console.log(`[ShootMode:${type}] ${msg}`);
    }

    function isAdminUser() {
        const b = getBridge();
        if (typeof b.isAdmin === 'function') return !!b.isAdmin();
        const u = getUser();
        const role = String(u?.role || '').toLowerCase();
        return role.includes('admin') || role.includes('head of operations');
    }

    function isShootTaskItem(t) {
        if (!t || typeof t !== 'object') return false;
        if (t.shootPlan === true) return true;
        return SHOOT_STATUSES.includes(t.status);
    }

    // ── Offline Queue ────────────────────────────────────────────────────────
    function loadOfflineQueue() {
        try {
            const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            state.offlineQueue = Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            state.offlineQueue = [];
        }
    }

    function saveOfflineQueue() {
        try {
            localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(state.offlineQueue));
        } catch (e) { }
    }

    async function dbWrite(op, path, data = null) {
        const b = getBridge();
        if (!b.db || !b.ref) throw new Error('Database unavailable');
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            state.offlineQueue.push({ op, path, data, queuedAt: Date.now() });
            saveOfflineQueue();
            render();
            return { queued: true };
        }
        try {
            const targetRef = b.ref(b.db, path);
            if (op === 'set') await b.set(targetRef, data);
            else if (op === 'update') await b.update(targetRef, data);
            else if (op === 'remove') await b.remove(targetRef);
            else if (op === 'push') await b.push(targetRef, data);
            return { queued: false };
        } catch (err) {
            if (typeof navigator !== 'undefined' && !navigator.onLine) {
                state.offlineQueue.push({ op, path, data, queuedAt: Date.now() });
                saveOfflineQueue();
                render();
                return { queued: true };
            }
            throw err;
        }
    }

    async function flushOfflineQueue() {
        if (!state.offlineQueue.length) return;
        const b = getBridge();
        if (!b.db || !b.ref || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
        const pending = [...state.offlineQueue];
        const remaining = [];
        let syncedCount = 0;
        for (const item of pending) {
            try {
                const targetRef = b.ref(b.db, item.path);
                if (item.op === 'set') await b.set(targetRef, item.data);
                else if (item.op === 'update') await b.update(targetRef, item.data);
                else if (item.op === 'remove') await b.remove(targetRef);
                else if (item.op === 'push') await b.push(targetRef, item.data);
                syncedCount++;
            } catch (e) {
                remaining.push(item);
            }
        }
        state.offlineQueue = remaining;
        saveOfflineQueue();
        if (syncedCount > 0) {
            notify(`Synced ${syncedCount} offline shoot update${syncedCount === 1 ? '' : 's'}`, 'success');
        }
        render();
    }

    // ── Timer Integration (Host or Standalone) ───────────────────────────────
    function getActiveTimerInfo() {
        const b = getBridge();
        if (b.hostTimer && typeof b.hostTimer.getActiveState === 'function') {
            return b.hostTimer.getActiveState();
        }
        const st = state.standaloneTimer;
        let sec = st.taskSeconds || 0;
        if (!st.taskOnHold && st.taskStartTime) {
            sec = (st.taskBaseSeconds || 0) + Math.max(0, Math.floor((Date.now() - st.taskStartTime) / 1000));
        }
        return {
            activeTaskId: st.activeTaskId,
            taskOnHold: st.taskOnHold,
            taskSeconds: sec,
            activeTaskSnapshot: st.activeTaskSnapshot
        };
    }

    function restoreStandaloneTimer() {
        try {
            const raw = localStorage.getItem(ACTIVE_TASK_STORAGE_KEY);
            if (!raw) return;
            const data = JSON.parse(raw);
            if (!data || !data.taskId) return;
            const st = state.standaloneTimer;
            const lastUpdated = data.updatedAt || Date.now();
            const elapsed = Math.max(0, Math.floor((Date.now() - lastUpdated) / 1000));
            const savedSeconds = data.currentSeconds || 0;
            st.activeTaskId = String(data.taskId);
            st.taskOnHold = data.state === 'on_hold' || elapsed > 43200;
            st.taskBaseSeconds = data.baseSeconds || (st.taskOnHold ? savedSeconds : 0);
            st.activeTaskSnapshot = {
                id: st.activeTaskId,
                desc: data.taskDesc || '',
                client: data.client || '',
                status: data.status || 'Shoot In Progress'
            };
            if (st.taskOnHold) {
                st.taskSeconds = st.taskBaseSeconds || savedSeconds;
                st.taskStartTime = null;
            } else {
                st.taskSeconds = savedSeconds + elapsed;
                const curSeg = Math.max(0, st.taskSeconds - st.taskBaseSeconds);
                st.taskStartTime = Date.now() - curSeg * 1000;
                startStandaloneInterval();
            }
        } catch (e) { }
    }

    async function syncStandaloneCurrentTask(stateStr) {
        const b = getBridge();
        const user = getUser();
        const st = state.standaloneTimer;
        if (!user || !st.activeTaskId) return;
        const isWorking = stateStr === 'working' && !st.taskOnHold;
        const segSec = (isWorking && st.taskStartTime) ? Math.max(0, Math.floor((Date.now() - st.taskStartTime) / 1000)) : 0;
        const curSec = isWorking ? (st.taskBaseSeconds + segSec) : (st.taskSeconds || st.taskBaseSeconds || 0);
        const snap = st.activeTaskSnapshot || {};
        const payload = {
            taskId: st.activeTaskId,
            taskDesc: snap.desc || 'Shoot Task',
            status: snap.status || 'Shoot In Progress',
            client: snap.client || '',
            priority: snap.priority || 'High',
            state: stateStr,
            startedAt: Date.now() - curSec * 1000,
            currentSeconds: curSec,
            baseSeconds: st.taskBaseSeconds || 0,
            workDetails: snap.workDetails || '',
            updatedAt: Date.now(),
            timerSessionId: ''
        };
        try { localStorage.setItem(ACTIVE_TASK_STORAGE_KEY, JSON.stringify(payload)); } catch (e) { }
        if (b.db) {
            await dbWrite('set', `worksync/users/${emailKey(user.email)}/currentTask`, payload).catch(() => {});
        }
    }

    function startStandaloneInterval() {
        const st = state.standaloneTimer;
        if (st.timerRef) clearInterval(st.timerRef);
        st.timerRef = setInterval(() => {
            if (!st.taskOnHold && st.taskStartTime) {
                st.taskSeconds = (st.taskBaseSeconds || 0) + Math.max(0, Math.floor((Date.now() - st.taskStartTime) / 1000));
                if (st.taskSeconds > 0 && st.taskSeconds % 5 === 0) {
                    try {
                        const raw = localStorage.getItem(ACTIVE_TASK_STORAGE_KEY);
                        if (raw) {
                            const parsed = JSON.parse(raw);
                            parsed.currentSeconds = st.taskSeconds;
                            parsed.baseSeconds = st.taskBaseSeconds || 0;
                            parsed.updatedAt = Date.now();
                            localStorage.setItem(ACTIVE_TASK_STORAGE_KEY, JSON.stringify(parsed));
                        }
                    } catch (e) { }
                }
                if (st.taskSeconds > 0 && (st.taskSeconds - st.lastSyncSec >= 30)) {
                    st.lastSyncSec = st.taskSeconds;
                    syncStandaloneCurrentTask('working').catch(() => {});
                }
            }
            updateLiveClocksDom();
        }, 1000);
    }

    function stopStandaloneInterval() {
        const st = state.standaloneTimer;
        if (st.timerRef) {
            clearInterval(st.timerRef);
            st.timerRef = null;
        }
    }

    async function standaloneStartTask(task) {
        const st = state.standaloneTimer;
        const user = getUser();
        if (!user) return notify('Please sign in first', 'error');

        if (st.activeTaskId && st.activeTaskId !== task.id && !st.taskOnHold && st.taskStartTime) {
            await standaloneHoldTask('Switched to another shoot');
        }

        st.activeTaskId = task.id;
        st.taskOnHold = false;
        st.taskBaseSeconds = 0;
        st.taskSeconds = 0;
        st.taskStartTime = Date.now();
        st.activeTaskSnapshot = {
            id: task.id,
            desc: task.desc,
            client: task.client || '',
            status: 'Shoot In Progress',
            priority: task.priority || 'High'
        };
        startStandaloneInterval();
        await dbWrite('update', `worksync/manual_tasks/${task.ownerKey || emailKey(user.email)}/${task.id}`, {
            status: 'Shoot In Progress',
            isOnHold: false,
            updatedAt: Date.now()
        });
        await syncStandaloneCurrentTask('working');
        notify(`Shoot started: ${task.desc}`, 'success');
    }

    async function standaloneHoldTask() {
        const st = state.standaloneTimer;
        const user = getUser();
        if (!st.activeTaskId || st.taskOnHold || !user) return;
        const segSec = st.taskStartTime ? Math.max(0, Math.floor((Date.now() - st.taskStartTime) / 1000)) : 0;
        if (segSec > 0) {
            await dbWrite('push', 'worksync/timelogs', {
                taskId: st.activeTaskId,
                taskDesc: st.activeTaskSnapshot?.desc || 'Shoot Task',
                client: st.activeTaskSnapshot?.client || '',
                userId: user.email,
                userName: user.name || user.email,
                startTime: st.taskStartTime,
                endTime: Date.now(),
                durationSeconds: segSec,
                durationFormatted: formatDuration(segSec),
                timerSessionId: null
            });
        }
        st.taskBaseSeconds = (st.taskBaseSeconds || 0) + segSec;
        st.taskSeconds = st.taskBaseSeconds;
        st.taskStartTime = null;
        st.taskOnHold = true;
        stopStandaloneInterval();
        await syncStandaloneCurrentTask('on_hold');
        notify('Shoot paused', 'info');
    }

    async function standaloneResumeTask(task) {
        const st = state.standaloneTimer;
        if (!st.activeTaskId || !st.taskOnHold) return;
        st.taskOnHold = false;
        st.taskStartTime = Date.now();
        if (task) {
            await dbWrite('update', `worksync/manual_tasks/${task.ownerKey || emailKey(getUser()?.email)}/${task.id}`, {
                status: 'Shoot In Progress',
                isOnHold: false,
                updatedAt: Date.now()
            });
        }
        startStandaloneInterval();
        await syncStandaloneCurrentTask('working');
        notify('Shoot resumed', 'success');
    }

    async function standaloneEndTask(task) {
        const st = state.standaloneTimer;
        const user = getUser();
        if (!st.activeTaskId || !user) return;
        const endingId = st.activeTaskId;
        const segSec = (!st.taskOnHold && st.taskStartTime) ? Math.max(0, Math.floor((Date.now() - st.taskStartTime) / 1000)) : 0;
        const totalSec = (st.taskBaseSeconds || 0) + segSec;

        stopStandaloneInterval();
        st.activeTaskId = null;
        st.taskSeconds = 0;
        st.taskBaseSeconds = 0;
        st.taskStartTime = null;
        st.taskOnHold = false;
        st.activeTaskSnapshot = null;
        try { localStorage.removeItem(ACTIVE_TASK_STORAGE_KEY); } catch (e) { }

        if (segSec > 0) {
            await dbWrite('push', 'worksync/timelogs', {
                taskId: endingId,
                taskDesc: task?.desc || 'Shoot Task',
                client: task?.client || '',
                userId: user.email,
                userName: user.name || user.email,
                startTime: Date.now() - segSec * 1000,
                endTime: Date.now(),
                durationSeconds: segSec,
                durationFormatted: formatDuration(segSec),
                timerSessionId: null
            });
        }
        if (task) {
            await dbWrite('update', `worksync/manual_tasks/${task.ownerKey || emailKey(user.email)}/${endingId}`, {
                status: 'Shoot Completed',
                completedAt: Date.now(),
                lastCompletedDate: todayYmd(),
                isOnHold: false,
                updatedAt: Date.now()
            });
        }
        await dbWrite('set', `worksync/users/${emailKey(user.email)}/currentTask`, null).catch(() => {});
        notify(`Shoot completed — ${formatDuration(totalSec)} logged`, 'success');
    }

    // ── Group Aggregation ────────────────────────────────────────────────────
    function rebuildShootGroups() {
        const groupMap = new Map();
        Object.entries(state.rawManualTasks || {}).forEach(([ownerKey, userMap]) => {
            if (!userMap || typeof userMap !== 'object') return;
            Object.entries(userMap).forEach(([taskId, task]) => {
                if (!isShootTaskItem(task)) return;
                const t = { ...task, id: task.id || taskId, ownerKey };
                const groupId = t.shootGroupId || t.id;
                if (!groupMap.has(groupId)) {
                    groupMap.set(groupId, {
                        groupId,
                        primaryTaskId: t.id,
                        desc: t.desc || 'Untitled Shoot',
                        client: t.client || '',
                        duedate: (t.duedate || '').slice(0, 10),
                        shootTime: t.shootTime || '',
                        priority: t.priority || 'High',
                        notes: t.notes || '',
                        status: t.status || 'Shoot Planned',
                        createdAt: t.createdAt || 0,
                        assignees: []
                    });
                }
                const g = groupMap.get(groupId);
                g.assignees.push({
                    taskId: t.id,
                    ownerKey,
                    email: (t.assigneeEmail || t.userId || '').toLowerCase(),
                    name: t.assignee || t.assigneeEmail || t.userId || 'Crew',
                    status: t.status || 'Shoot Planned'
                });
                // Prefer active status at group level if any crew member is rolling
                if (t.status === 'Shoot In Progress') g.status = 'Shoot In Progress';
                else if (g.status !== 'Shoot In Progress' && t.status === 'Shoot Planned') g.status = 'Shoot Planned';
                if (!g.shootTime && t.shootTime) g.shootTime = t.shootTime;
                if (!g.notes && t.notes) g.notes = t.notes;
                if (!g.duedate && t.duedate) g.duedate = String(t.duedate).slice(0, 10);
            });
        });

        const groups = Array.from(groupMap.values());
        groups.sort((a, b) => {
            const da = a.duedate || '9999-12-31';
            const db = b.duedate || '9999-12-31';
            if (da !== db) return da.localeCompare(db);
            return (a.shootTime || '').localeCompare(b.shootTime || '');
        });
        state.shootGroups = groups;

        // Also mirror into host `window.tasks` when running inside index.html if needed
        const b = getBridge();
        if (typeof b.onTasksChanged === 'function') b.onTasksChanged();
    }

    function getMyAssigneeForGroup(group) {
        const myEmail = (getUser()?.email || '').toLowerCase().trim();
        if (!myEmail || !group) return null;
        return (group.assignees || []).find(a => a.email === myEmail) || null;
    }

    function getGroupDetail(groupId) {
        return state.shootDetails[groupId] || {};
    }

    // ── Shoot Actions (Start / Pause / Resume / Complete / Join) ─────────────
    async function startShootGroup(groupId) {
        const group = state.shootGroups.find(g => g.groupId === groupId);
        const user = getUser();
        if (!group || !user) return;
        const b = getBridge();

        let myAssignee = getMyAssigneeForGroup(group);
        // If current user isn't listed on the shoot yet (e.g. admin or joining crew), create a linked crew task for them
        if (!myAssignee) {
            const newTaskId = `M-${group.groupId}-${group.assignees.length}`;
            const myKey = emailKey(user.email);
            const newTask = {
                id: newTaskId,
                desc: group.desc,
                client: group.client || '',
                status: 'Shoot In Progress',
                priority: group.priority || 'High',
                assignee: user.name || user.email,
                assigneeEmail: user.email,
                duedate: group.duedate || todayYmd(),
                shootTime: group.shootTime || '',
                notes: group.notes || '',
                manual: true,
                taskType: 'internal',
                shootPlan: true,
                shootGroupId: group.groupId,
                userId: user.email,
                createdAt: Date.now(),
                createdBy: user.email
            };
            await dbWrite('set', `worksync/manual_tasks/${myKey}/${newTaskId}`, newTask);
            myAssignee = { taskId: newTaskId, ownerKey: myKey, email: user.email.toLowerCase(), name: user.name || user.email, status: 'Shoot In Progress' };
            if (Array.isArray(global.tasks)) {
                global.tasks.unshift({ ...newTask, _firebaseOwnerKey: myKey });
            }
        }

        // Update all crew members' status to Shoot In Progress if currently Planned/Needed
        for (const a of group.assignees) {
            if (a.status === 'Shoot Needed' || a.status === 'Shoot Planned') {
                await dbWrite('update', `worksync/manual_tasks/${a.ownerKey}/${a.taskId}`, {
                    status: 'Shoot In Progress',
                    updatedAt: Date.now()
                });
            }
        }

        if (b.hostTimer && typeof b.hostTimer.startTask === 'function') {
            await b.hostTimer.startTask(myAssignee.taskId, { internalStatus: 'Shoot In Progress' });
        } else {
            await standaloneStartTask({
                id: myAssignee.taskId,
                ownerKey: myAssignee.ownerKey,
                desc: group.desc,
                client: group.client,
                priority: group.priority
            });
        }
        render();
    }

    function openPauseReasonPicker(groupId) {
        state.pausePickerGroupId = groupId;
        render();
    }

    function closePauseReasonPicker() {
        state.pausePickerGroupId = null;
        render();
    }

    async function pauseShootWithReason(groupId, reason) {
        const group = state.shootGroups.find(g => g.groupId === groupId);
        const user = getUser();
        const b = getBridge();
        state.pausePickerGroupId = null;

        if (b.hostTimer && typeof b.hostTimer.holdTask === 'function') {
            await b.hostTimer.holdTask();
        } else {
            await standaloneHoldTask();
        }

        if (group && user) {
            await dbWrite('push', `worksync/shoot_details/${group.groupId}/pauseLogs`, {
                reason: reason || 'Paused',
                pausedAt: Date.now(),
                userEmail: user.email,
                userName: user.name || user.email
            });
            await dbWrite('update', `worksync/shoot_details/${group.groupId}`, {
                lastPauseReason: reason || 'Paused',
                lastPausedAt: Date.now()
            });
        }
        render();
    }

    async function resumeShootGroup(groupId) {
        const group = state.shootGroups.find(g => g.groupId === groupId);
        const user = getUser();
        const b = getBridge();
        const myAssignee = getMyAssigneeForGroup(group);

        if (b.hostTimer && typeof b.hostTimer.resumeTask === 'function') {
            b.hostTimer.resumeTask();
        } else {
            await standaloneResumeTask(myAssignee ? { id: myAssignee.taskId, ownerKey: myAssignee.ownerKey } : null);
        }

        if (group && user) {
            await dbWrite('update', `worksync/shoot_details/${group.groupId}`, {
                lastPauseReason: '',
                lastResumedAt: Date.now()
            });
            // Mark latest open pauseLog with resumedAt
            const logs = getGroupDetail(group.groupId).pauseLogs || {};
            const openEntry = Object.entries(logs).reverse().find(([, l]) => l && !l.resumedAt && (l.userEmail || '').toLowerCase() === user.email.toLowerCase());
            if (openEntry) {
                await dbWrite('update', `worksync/shoot_details/${group.groupId}/pauseLogs/${openEntry[0]}`, {
                    resumedAt: Date.now()
                });
            }
        }
        render();
    }

    async function completeShootGroup(groupId) {
        const group = state.shootGroups.find(g => g.groupId === groupId);
        if (!group) return;
        const b = getBridge();
        const active = getActiveTimerInfo();
        const myAssignee = getMyAssigneeForGroup(group);

        if (active.activeTaskId && group.assignees.some(a => a.taskId === active.activeTaskId)) {
            if (b.hostTimer && typeof b.hostTimer.endTask === 'function') {
                await b.hostTimer.endTask();
            } else {
                await standaloneEndTask(myAssignee ? { id: myAssignee.taskId, ownerKey: myAssignee.ownerKey, desc: group.desc, client: group.client } : null);
            }
        }

        const targets = (myAssignee && !isAdminUser()) ? [myAssignee] : group.assignees;
        for (const a of targets) {
            await dbWrite('update', `worksync/manual_tasks/${a.ownerKey}/${a.taskId}`, {
                status: 'Shoot Completed',
                completedAt: Date.now(),
                lastCompletedDate: todayYmd(),
                isOnHold: false,
                updatedAt: Date.now()
            });
        }
        notify(`Shoot completed: ${group.desc}`, 'success');
        render();
    }

    async function changeShootGroupStatus(groupId, newStatus) {
        const group = state.shootGroups.find(g => g.groupId === groupId);
        if (!group || !SHOOT_STATUSES.includes(newStatus)) return;
        if (newStatus === 'Shoot Completed') {
            await completeShootGroup(groupId);
            return;
        }
        const isDoneStatus = newStatus === 'Shoot Cancelled';
        for (const a of group.assignees) {
            await dbWrite('update', `worksync/manual_tasks/${a.ownerKey}/${a.taskId}`, {
                status: newStatus,
                updatedAt: Date.now(),
                ...(isDoneStatus ? { completedAt: Date.now(), lastCompletedDate: todayYmd() } : { completedAt: null, lastCompletedDate: null })
            });
        }
        notify(`Status updated to ${newStatus}`, 'success');
        render();
    }

    // ── To-Do / Shot List & Notes & GPS Check-In ─────────────────────────────
    async function addShootTodo(groupId, text, section = 'shots') {
        const clean = String(text || '').trim();
        if (!clean) return;
        const user = getUser();
        await dbWrite('push', `worksync/shoot_details/${groupId}/todos`, {
            text: clean,
            section: section || 'shots',
            done: false,
            createdAt: Date.now(),
            createdBy: user?.name || user?.email || 'Crew'
        });
    }

    async function toggleShootTodo(groupId, todoId) {
        const detail = getGroupDetail(groupId);
        const item = detail.todos?.[todoId];
        if (!item) return;
        const user = getUser();
        const nextDone = !item.done;
        await dbWrite('update', `worksync/shoot_details/${groupId}/todos/${todoId}`, {
            done: nextDone,
            doneBy: nextDone ? (user?.name || user?.email || 'Crew') : '',
            doneAt: nextDone ? Date.now() : null
        });
    }

    async function deleteShootTodo(groupId, todoId) {
        await dbWrite('remove', `worksync/shoot_details/${groupId}/todos/${todoId}`);
    }

    async function applyTodoTemplate(groupId, templateKey) {
        const tpl = TODO_TEMPLATES[templateKey];
        if (!tpl) return;
        const user = getUser();
        for (const item of tpl.items) {
            await dbWrite('push', `worksync/shoot_details/${groupId}/todos`, {
                text: item.text,
                section: item.section,
                done: false,
                createdAt: Date.now(),
                createdBy: user?.name || 'Template'
            });
        }
        notify(`Added "${tpl.label}" checklist (${tpl.items.length} items)`, 'success');
    }

    async function addShootNote(groupId, text, category = 'Shot Update') {
        const clean = String(text || '').trim();
        if (!clean) return notify('Enter a note before posting', 'error');
        const user = getUser();
        const payload = {
            text: clean,
            category: category || 'Shot Update',
            authorEmail: user?.email || '',
            authorName: user?.name || user?.email || 'Crew',
            createdAt: Date.now()
        };
        if (state.pendingNoteGps) {
            payload.gps = state.pendingNoteGps;
            state.pendingNoteGps = null;
        }
        await dbWrite('push', `worksync/shoot_details/${groupId}/notes`, payload);
        notify('Field note saved', 'success');
    }

    async function deleteShootNote(groupId, noteId) {
        await dbWrite('remove', `worksync/shoot_details/${groupId}/notes/${noteId}`);
    }

    function captureGpsCoords() {
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) {
                reject(new Error('Geolocation not supported on this device'));
                return;
            }
            navigator.geolocation.getCurrentPosition(
                pos => resolve({
                    lat: Number(pos.coords.latitude.toFixed(6)),
                    lng: Number(pos.coords.longitude.toFixed(6)),
                    accuracy: Math.round(pos.coords.accuracy || 0)
                }),
                err => reject(err),
                { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
            );
        });
    }

    async function checkInOnSet(groupId) {
        const user = getUser();
        if (!user) return;
        try {
            notify('Capturing GPS location...', 'info');
            const coords = await captureGpsCoords();
            await dbWrite('set', `worksync/shoot_details/${groupId}/checkIns/${emailKey(user.email)}`, {
                ...coords,
                userName: user.name || user.email,
                userEmail: user.email,
                timestamp: Date.now()
            });
            notify('Checked in on set with GPS!', 'success');
        } catch (err) {
            notify('GPS unavailable: ' + (err.message || 'Permission denied'), 'error');
        }
    }

    // ── Add / Edit / Delete Shoot ────────────────────────────────────────────
    function openAddShootModal(presetDate = '') {
        state.editingGroupId = null;
        renderShootEditorModal(presetDate || state.selectedDateStr || todayYmd());
    }

    function openEditShootModal(groupId) {
        state.editingGroupId = groupId;
        renderShootEditorModal();
    }

    function closeShootEditorModal() {
        state.editingGroupId = null;
        const el = document.getElementById('sm-editor-modal');
        if (el) el.remove();
    }

    async function saveShootFromModal(event) {
        if (event) event.preventDefault();
        const title = document.getElementById('sm-edit-title')?.value.trim();
        const client = document.getElementById('sm-edit-client')?.value || '';
        const date = document.getElementById('sm-edit-date')?.value || todayYmd();
        const shootTime = document.getElementById('sm-edit-time')?.value || '';
        const status = document.getElementById('sm-edit-status')?.value || 'Shoot Planned';
        const priority = document.getElementById('sm-edit-priority')?.value || 'High';
        const location = document.getElementById('sm-edit-location')?.value.trim() || '';
        const mapsUrl = document.getElementById('sm-edit-maps')?.value.trim() || '';
        const notes = document.getElementById('sm-edit-notes')?.value.trim() || '';
        const checkedEmails = Array.from(document.querySelectorAll('input[name="sm_crew"]:checked')).map(cb => cb.value.toLowerCase());

        if (!title || !date) return notify('Shoot title and date are required', 'error');
        if (!checkedEmails.length) return notify('Select at least one crew member', 'error');

        const user = getUser();
        const usersList = getUsersList();
        const isEditing = Boolean(state.editingGroupId);
        const existingGroup = isEditing ? state.shootGroups.find(g => g.groupId === state.editingGroupId) : null;
        const groupId = existingGroup ? existingGroup.groupId : ('SHOOT-' + Date.now());
        const isDone = status === 'Shoot Completed' || status === 'Shoot Cancelled';
        const now = Date.now();

        try {
            if (existingGroup) {
                const selectedSet = new Set(checkedEmails);
                const existingByEmail = new Map();
                let maxSuffix = -1;
                existingGroup.assignees.forEach(a => {
                    existingByEmail.set(a.email, a);
                    const m = String(a.taskId || '').match(/-(\d+)$/);
                    if (m) maxSuffix = Math.max(maxSuffix, Number(m[1]));
                });

                // Remove unchecked crew
                for (const a of existingGroup.assignees) {
                    if (!selectedSet.has(a.email)) {
                        await dbWrite('remove', `worksync/manual_tasks/${a.ownerKey}/${a.taskId}`);
                    }
                }

                // Update kept crew
                const sharedPatch = {
                    desc: title,
                    client,
                    duedate: date,
                    shootTime,
                    status,
                    priority,
                    notes,
                    shootPlan: true,
                    shootGroupId: groupId,
                    updatedAt: now,
                    ...(isDone ? { completedAt: now, lastCompletedDate: todayYmd(), isOnHold: false } : { completedAt: null, lastCompletedDate: null })
                };
                for (const a of existingGroup.assignees) {
                    if (selectedSet.has(a.email)) {
                        await dbWrite('update', `worksync/manual_tasks/${a.ownerKey}/${a.taskId}`, sharedPatch);
                    }
                }

                // Add newly selected crew
                let nextIdx = maxSuffix + 1;
                for (const email of checkedEmails) {
                    if (existingByEmail.has(email)) continue;
                    const uObj = usersList.find(u => u.email.toLowerCase() === email);
                    const newTaskId = `M-${groupId}-${nextIdx++}`;
                    const ownerKey = emailKey(email);
                    await dbWrite('set', `worksync/manual_tasks/${ownerKey}/${newTaskId}`, {
                        id: newTaskId,
                        desc: title,
                        client,
                        status,
                        priority,
                        assignee: uObj?.name || email,
                        assigneeEmail: email,
                        duedate: date,
                        shootTime,
                        notes,
                        manual: true,
                        taskType: 'internal',
                        shootPlan: true,
                        shootGroupId: groupId,
                        userId: email,
                        createdAt: existingGroup.createdAt || now,
                        createdBy: user?.email || '',
                        updatedAt: now,
                        ...(isDone ? { completedAt: now, lastCompletedDate: todayYmd(), isOnHold: false } : {})
                    });
                }
            } else {
                for (let i = 0; i < checkedEmails.length; i++) {
                    const email = checkedEmails[i];
                    const uObj = usersList.find(u => u.email.toLowerCase() === email);
                    const taskId = `M-${groupId}-${i}`;
                    const ownerKey = emailKey(email);
                    await dbWrite('set', `worksync/manual_tasks/${ownerKey}/${taskId}`, {
                        id: taskId,
                        desc: title,
                        client,
                        status,
                        priority,
                        assignee: uObj?.name || email,
                        assigneeEmail: email,
                        duedate: date,
                        shootTime,
                        notes,
                        manual: true,
                        taskType: 'internal',
                        shootPlan: true,
                        shootGroupId: groupId,
                        userId: email,
                        createdAt: now,
                        createdBy: user?.email || '',
                        updatedAt: now
                    });
                }
            }

            await dbWrite('update', `worksync/shoot_details/${groupId}`, {
                location,
                mapsUrl,
                callTime: shootTime,
                updatedAt: now,
                updatedBy: user?.email || ''
            });

            closeShootEditorModal();
            notify(isEditing ? 'Shoot updated' : 'Shoot added to calendar', 'success');
            render();
        } catch (err) {
            notify('Failed to save shoot: ' + (err.message || err), 'error');
        }
    }

    async function deleteShootGroup(groupId) {
        const group = state.shootGroups.find(g => g.groupId === groupId);
        if (!group) return;
        if (!confirm(`Delete "${group.desc}" for all ${group.assignees.length} crew member(s)?`)) return;
        try {
            for (const a of group.assignees) {
                await dbWrite('remove', `worksync/manual_tasks/${a.ownerKey}/${a.taskId}`);
            }
            await dbWrite('remove', `worksync/shoot_details/${groupId}`);
            if (state.activeWorkspaceGroupId === groupId) state.activeWorkspaceGroupId = null;
            closeShootEditorModal();
            notify('Shoot deleted', 'info');
            render();
        } catch (err) {
            notify('Failed to delete shoot: ' + err.message, 'error');
        }
    }

    // ── Styles ───────────────────────────────────────────────────────────────
    function injectStyles() {
        let style = document.getElementById('sm-injected-styles');
        if (!style) {
            style = document.createElement('style');
            style.id = 'sm-injected-styles';
            document.head.appendChild(style);
        }
        style.textContent = `
            #view-shoots-panel { padding: 0 !important; width: 100% !important; max-width: none !important; }
            #shoot-mode-root { width: 100% !important; max-width: none !important; }
            .sm-shell { width: 100% !important; max-width: none !important; margin: 0 !important; padding-bottom: 88px; }
            .sm-live-bar { position: sticky; top: 8px; z-index: 35; border-radius: 20px; background: linear-gradient(135deg, #0f172a, #1e1b4b); color: #fff; padding: 12px 16px; box-shadow: 0 16px 36px -10px rgba(15, 23, 42, 0.45); margin-bottom: 16px; border: 1px solid rgba(255,255,255,0.12); }
            .sm-live-bar.is-paused { background: linear-gradient(135deg, #451a03, #78350f); }
            .sm-pill { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; border-radius: 999px; font-size: 11px; font-weight: 800; cursor: pointer; transition: all .15s; border: 1px solid transparent; }
            .sm-card { background: #ffffff; border: 1px solid #e2e8f0; border-radius: 20px; padding: 16px; box-shadow: 0 6px 20px -10px rgba(15, 23, 42, 0.12); transition: transform .15s, box-shadow .15s; }
            html.dark .sm-card { background: #1e293b; border-color: #334155; color: #f1f5f9; }
            .sm-cal-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; }
            .sm-cal-cell { min-height: 56px; border-radius: 12px; padding: 6px 4px; border: 1px solid #e2e8f0; background: #fff; cursor: pointer; display: flex; flex-direction: column; align-items: center; justify-content: space-between; transition: all .15s; }
            html.dark .sm-cal-cell { background: #0f172a; border-color: #334155; color: #e2e8f0; }
            .sm-cal-cell.is-selected { border-color: #4f46e5; background: #eef2ff; box-shadow: 0 0 0 2px rgba(79,70,229,0.2); }
            html.dark .sm-cal-cell.is-selected { background: #1e1b4b; border-color: #818cf8; }
            .sm-cal-cell.is-today { border-color: #f43f5e; }
            .sm-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.6); backdrop-filter: blur(4px); z-index: 90; display: flex; align-items: flex-end; justify-content: center; padding: 0; }
            @media (min-width: 640px) { .sm-backdrop { align-items: center; padding: 16px; } }
            .sm-sheet { background: #fff; color: #0f172a; width: 100%; max-width: 640px; max-height: 90dvh; border-radius: 24px 24px 0 0; overflow: hidden; display: flex; flex-direction: column; box-shadow: 0 24px 60px rgba(15,23,42,0.35); }
            @media (min-width: 640px) { .sm-sheet { border-radius: 24px; } }
            html.dark .sm-sheet { background: #0f172a; color: #f1f5f9; border: 1px solid #334155; }
            .sm-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; padding: 8px 14px; border-radius: 12px; font-size: 12px; font-weight: 800; cursor: pointer; transition: all .15s; border: none; }
            .sm-btn:active { transform: scale(0.97); }
        `;
    }

    function statusMeta(status) {
        switch (status) {
            case 'Shoot Planned':
                return { badge: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800', dot: 'bg-blue-500', label: 'Planned' };
            case 'Shoot In Progress':
                return { badge: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800', dot: 'bg-amber-500', label: 'In Progress' };
            case 'Shoot Completed':
                return { badge: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800', dot: 'bg-emerald-500', label: 'Completed' };
            case 'Shoot Cancelled':
                return { badge: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800', dot: 'bg-rose-500', label: 'Cancelled' };
            default:
                return { badge: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700', dot: 'bg-slate-400', label: 'Shoot Needed' };
        }
    }

    // ── Rendering ────────────────────────────────────────────────────────────
    function updateLiveClocksDom() {
        const active = getActiveTimerInfo();
        const formatted = formatDuration(active.taskSeconds);
        document.querySelectorAll('.sm-live-clock').forEach(el => {
            el.textContent = formatted;
        });
    }

    function renderLiveBarHtml() {
        const active = getActiveTimerInfo();
        if (!active.activeTaskId) return '';
        const matchingGroup = state.shootGroups.find(g => g.assignees.some(a => a.taskId === active.activeTaskId));
        if (!matchingGroup && !String(active.activeTaskSnapshot?.status || '').toLowerCase().includes('shoot')) {
            return '';
        }
        const title = matchingGroup?.desc || active.activeTaskSnapshot?.desc || 'Active Shoot';
        const client = matchingGroup?.client || active.activeTaskSnapshot?.client || '';
        const groupId = matchingGroup?.groupId || active.activeTaskId;
        const detail = getGroupDetail(groupId);
        const pauseReason = active.taskOnHold ? (detail.lastPauseReason || 'On Hold') : '';

        return `
        <div class="sm-live-bar ${active.taskOnHold ? 'is-paused' : ''}">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2 mb-1">
                        <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider ${active.taskOnHold ? 'bg-amber-400/20 text-amber-200' : 'bg-rose-500 text-white animate-pulse'}">
                            <span class="w-1.5 h-1.5 rounded-full bg-current"></span>
                            ${active.taskOnHold ? `PAUSED${pauseReason ? ' · ' + esc(pauseReason) : ''}` : 'ROLLING LIVE'}
                        </span>
                        ${client ? `<span class="text-[11px] font-bold text-slate-300 truncate">${esc(client)}</span>` : ''}
                    </div>
                    <p class="text-sm font-black truncate">${esc(title)}</p>
                </div>
                <div class="flex items-center gap-2">
                    <div class="sm-live-clock font-mono text-lg font-black px-3 py-1.5 rounded-xl bg-black/30 tracking-wider">${formatDuration(active.taskSeconds)}</div>
                    ${active.taskOnHold ? `
                        <button type="button" onclick="window.OneDeskShootMode.resumeShoot('${esc(groupId)}')" class="sm-btn bg-emerald-500 hover:bg-emerald-600 text-white">
                            <iconify-icon icon="solar:play-bold" width="14"></iconify-icon> Resume
                        </button>
                    ` : `
                        <button type="button" onclick="window.OneDeskShootMode.openPausePicker('${esc(groupId)}')" class="sm-btn bg-amber-500 hover:bg-amber-600 text-slate-950">
                            <iconify-icon icon="solar:pause-bold" width="14"></iconify-icon> Pause
                        </button>
                    `}
                    <button type="button" onclick="window.OneDeskShootMode.completeShoot('${esc(groupId)}')" class="sm-btn bg-white text-slate-900 hover:bg-slate-100">
                        <iconify-icon icon="solar:check-circle-bold" width="14"></iconify-icon> Finish
                    </button>
                </div>
            </div>
        </div>`;
    }

    function getFilteredGroups() {
        const myEmail = (getUser()?.email || '').toLowerCase().trim();
        const q = state.searchQuery.trim().toLowerCase();
        return state.shootGroups.filter(g => {
            if (state.scope === 'mine' && myEmail) {
                const assigned = g.assignees.some(a => a.email === myEmail);
                if (!assigned) return false;
            }
            if (state.statusFilter === 'active') {
                if (g.status === 'Shoot Completed' || g.status === 'Shoot Cancelled') return false;
            } else if (state.statusFilter === 'planned') {
                if (g.status !== 'Shoot Needed' && g.status !== 'Shoot Planned') return false;
            } else if (state.statusFilter === 'completed') {
                if (g.status !== 'Shoot Completed') return false;
            }
            if (q) {
                const detail = getGroupDetail(g.groupId);
                const hay = `${g.desc} ${g.client} ${detail.location || ''} ${g.assignees.map(a => a.name).join(' ')}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    }

    function renderShootCardHtml(g) {
        const meta = statusMeta(g.status);
        const detail = getGroupDetail(g.groupId);
        const todos = Object.values(detail.todos || {});
        const doneTodos = todos.filter(t => t && t.done).length;
        const notesCount = Object.keys(detail.notes || {}).length;
        const active = getActiveTimerInfo();
        const myAssignee = getMyAssigneeForGroup(g);
        const isMyRolling = myAssignee && active.activeTaskId === myAssignee.taskId;
        const locationLabel = detail.location || '';
        const mapsUrl = detail.mapsUrl || (locationLabel ? `https://maps.google.com/?q=${encodeURIComponent(locationLabel)}` : '');

        const crewHtml = g.assignees.slice(0, 4).map(a => {
            const initials = (a.name || '?').split(/\s+/).map(w => w[0]).join('').toUpperCase().slice(0, 2);
            return `<span title="${esc(a.name)}" class="inline-flex items-center justify-center w-6 h-6 rounded-full bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-800 text-[9px] font-black text-indigo-700 dark:text-indigo-300 -ml-1 first:ml-0">${esc(initials)}</span>`;
        }).join('') + (g.assignees.length > 4 ? `<span class="text-[10px] font-bold text-slate-400 ml-1">+${g.assignees.length - 4}</span>` : '');

        let primaryActionHtml = '';
        if (g.status !== 'Shoot Completed' && g.status !== 'Shoot Cancelled') {
            if (isMyRolling && !active.taskOnHold) {
                primaryActionHtml = `
                    <button type="button" onclick="window.OneDeskShootMode.openPausePicker('${esc(g.groupId)}')" class="sm-btn bg-amber-500 hover:bg-amber-600 text-slate-950 flex-1">
                        <iconify-icon icon="solar:pause-bold" width="14"></iconify-icon> Pause
                    </button>
                    <button type="button" onclick="window.OneDeskShootMode.completeShoot('${esc(g.groupId)}')" class="sm-btn bg-emerald-600 hover:bg-emerald-700 text-white flex-1">
                        <iconify-icon icon="solar:check-circle-bold" width="14"></iconify-icon> Complete
                    </button>`;
            } else if (isMyRolling && active.taskOnHold) {
                primaryActionHtml = `
                    <button type="button" onclick="window.OneDeskShootMode.resumeShoot('${esc(g.groupId)}')" class="sm-btn bg-emerald-600 hover:bg-emerald-700 text-white flex-1">
                        <iconify-icon icon="solar:play-bold" width="14"></iconify-icon> Resume
                    </button>
                    <button type="button" onclick="window.OneDeskShootMode.completeShoot('${esc(g.groupId)}')" class="sm-btn bg-slate-800 hover:bg-slate-900 text-white flex-1">
                        <iconify-icon icon="solar:check-circle-bold" width="14"></iconify-icon> Complete
                    </button>`;
            } else {
                const startLabel = g.status === 'Shoot In Progress' ? 'Join Shoot' : 'Start Shoot';
                primaryActionHtml = `
                    <button type="button" onclick="window.OneDeskShootMode.startShoot('${esc(g.groupId)}')" class="sm-btn bg-indigo-600 hover:bg-indigo-700 text-white flex-1">
                        <iconify-icon icon="solar:play-circle-bold" width="15"></iconify-icon> ${startLabel}
                    </button>`;
            }
        }

        return `
        <div class="sm-card flex flex-col gap-3">
            <div class="flex items-start justify-between gap-2">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2 flex-wrap mb-1">
                        <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black border ${meta.badge}">
                            <span class="w-1.5 h-1.5 rounded-full ${meta.dot}"></span> ${meta.label}
                        </span>
                        ${g.client ? `<span class="text-[11px] font-extrabold text-indigo-600 dark:text-indigo-400">${esc(g.client)}</span>` : ''}
                        <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">${formatShortDate(g.duedate)}${g.shootTime ? ' · ' + formatTime12h(g.shootTime) : ''}</span>
                    </div>
                    <h4 class="text-sm font-black text-slate-900 dark:text-white leading-snug">${esc(g.desc)}</h4>
                </div>
                <button type="button" onclick="window.OneDeskShootMode.openEditShoot('${esc(g.groupId)}')" class="p-2 rounded-xl text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800" title="Edit shoot">
                    <iconify-icon icon="solar:pen-2-bold-duotone" width="18"></iconify-icon>
                </button>
            </div>

            ${locationLabel || mapsUrl ? `
            <div class="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/70 px-3 py-2 rounded-xl">
                <iconify-icon icon="solar:map-point-bold-duotone" class="text-rose-500 shrink-0" width="16"></iconify-icon>
                <span class="truncate flex-1 font-semibold">${esc(locationLabel || 'Pinned Shoot Location')}</span>
                ${mapsUrl ? `<a href="${esc(mapsUrl)}" target="_blank" rel="noopener" class="text-[11px] font-black text-indigo-600 dark:text-indigo-400 hover:underline shrink-0">Open Map →</a>` : ''}
            </div>` : ''}

            <div class="flex items-center justify-between gap-2 flex-wrap">
                <div class="flex items-center gap-2">
                    <div class="flex items-center">${crewHtml}</div>
                    <span class="text-[11px] font-semibold text-slate-500 dark:text-slate-400">${g.assignees.length} crew</span>
                </div>
                <div class="flex items-center gap-2 text-[11px] font-bold">
                    <span class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        ☑ ${doneTodos}/${todos.length} To-Dos
                    </span>
                    <span class="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        📝 ${notesCount} Note${notesCount === 1 ? '' : 's'}
                    </span>
                </div>
            </div>

            <div class="flex items-center gap-2 pt-1">
                ${primaryActionHtml}
                <button type="button" onclick="window.OneDeskShootMode.openWorkspace('${esc(g.groupId)}')" class="sm-btn bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-100">
                    <iconify-icon icon="solar:checklist-minimalistic-bold-duotone" width="15"></iconify-icon> Notes & To-Do
                </button>
            </div>
        </div>`;
    }

    function renderCalendarViewHtml(groups) {
        const year = state.calendarDate.getFullYear();
        const month = state.calendarDate.getMonth();
        const monthTitle = state.calendarDate.toLocaleString('default', { month: 'long', year: 'numeric' });
        const firstDay = new Date(year, month, 1).getDay();
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        const todayStr = todayYmd();
        if (!state.selectedDateStr) state.selectedDateStr = todayStr;

        const byDate = {};
        groups.forEach(g => {
            if (!g.duedate) return;
            if (!byDate[g.duedate]) byDate[g.duedate] = [];
            byDate[g.duedate].push(g);
        });

        let cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
            .map(d => `<div class="text-center py-1.5 text-[10px] font-black uppercase text-slate-400">${d}</div>`)
            .join('');
        for (let i = 0; i < firstDay; i++) cells += `<div></div>`;
        for (let day = 1; day <= daysInMonth; day++) {
            const ds = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
            const list = byDate[ds] || [];
            const dots = list.slice(0, 4).map(g => `<span class="w-1.5 h-1.5 rounded-full ${statusMeta(g.status).dot}"></span>`).join('');
            const isSel = ds === state.selectedDateStr;
            const isToday = ds === todayStr;
            cells += `
            <button type="button" onclick="window.OneDeskShootMode.selectCalendarDate('${ds}')" class="sm-cal-cell ${isSel ? 'is-selected' : ''} ${isToday ? 'is-today' : ''}">
                <span class="text-xs font-black">${day}</span>
                <div class="flex items-center gap-0.5 flex-wrap justify-center min-h-[8px]">${dots}</div>
            </button>`;
        }

        const dayShoots = byDate[state.selectedDateStr] || [];
        return `
        <div class="space-y-4">
            <div class="sm-card">
                <div class="flex items-center justify-between mb-3">
                    <div class="flex items-center gap-2">
                        <button type="button" onclick="window.OneDeskShootMode.navCalendar(-1)" class="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800"><iconify-icon icon="solar:alt-arrow-left-linear" width="18"></iconify-icon></button>
                        <h3 class="text-sm font-black">${esc(monthTitle)}</h3>
                        <button type="button" onclick="window.OneDeskShootMode.navCalendar(1)" class="p-2 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800"><iconify-icon icon="solar:alt-arrow-right-linear" width="18"></iconify-icon></button>
                    </div>
                    <button type="button" onclick="window.OneDeskShootMode.navCalendar(0)" class="text-xs font-black text-indigo-600 dark:text-indigo-400">Today</button>
                </div>
                <div class="sm-cal-grid">${cells}</div>
            </div>

            <div class="flex items-center justify-between">
                <h4 class="text-xs font-black uppercase tracking-wider text-slate-500">${formatShortDate(state.selectedDateStr)} (${dayShoots.length})</h4>
                <button type="button" onclick="window.OneDeskShootMode.openAddShoot('${esc(state.selectedDateStr)}')" class="text-xs font-black text-indigo-600 dark:text-indigo-400">+ Add on this date</button>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                ${dayShoots.length ? dayShoots.map(renderShootCardHtml).join('') : `
                    <div class="sm-card col-span-full text-center py-8 text-xs text-slate-400">No shoots scheduled for ${esc(state.selectedDateStr)}. Tap "+ Add on this date" to schedule one.</div>
                `}
            </div>
        </div>`;
    }

    function renderWorkspaceModalHtml() {
        if (!state.activeWorkspaceGroupId) return '';
        const g = state.shootGroups.find(x => x.groupId === state.activeWorkspaceGroupId);
        if (!g) return '';
        const detail = getGroupDetail(g.groupId);
        const todosEntries = Object.entries(detail.todos || {}).sort((a, b) => (a[1]?.createdAt || 0) - (b[1]?.createdAt || 0));
        const filteredTodos = todosEntries.filter(([, item]) => item && (state.todoSectionFilter === 'all' || item.section === state.todoSectionFilter));
        const notesEntries = Object.entries(detail.notes || {}).sort((a, b) => (b[1]?.createdAt || 0) - (a[1]?.createdAt || 0));
        const checkIns = Object.values(detail.checkIns || {});
        const pauseLogs = Object.values(detail.pauseLogs || {}).sort((a, b) => (b?.pausedAt || 0) - (a?.pausedAt || 0));

        let bodyHtml = '';
        if (state.workspaceTab === 'todos') {
            bodyHtml = `
            <div class="space-y-4">
                <div class="flex items-center justify-between gap-2 flex-wrap">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        ${['all', 'gear', 'shots', 'wrap'].map(sec => `
                            <button type="button" onclick="window.OneDeskShootMode.setTodoFilter('${sec}')" class="sm-pill ${state.todoSectionFilter === sec ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">${sec === 'all' ? 'All' : (sec === 'shots' ? 'Shot List' : sec.toUpperCase())}</button>
                        `).join('')}
                    </div>
                    <select onchange="if(this.value){ window.OneDeskShootMode.applyTemplate('${esc(g.groupId)}', this.value); this.value=''; }" class="text-xs font-bold bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 rounded-xl px-2.5 py-1.5 outline-none">
                        <option value="">+ Load Checklist Template</option>
                        ${Object.entries(TODO_TEMPLATES).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('')}
                    </select>
                </div>

                <form onsubmit="event.preventDefault(); const inp=document.getElementById('sm-new-todo-text'); const sec=document.getElementById('sm-new-todo-sec'); window.OneDeskShootMode.addTodo('${esc(g.groupId)}', inp.value, sec.value); inp.value='';" class="flex gap-2">
                    <select id="sm-new-todo-sec" class="bg-slate-100 dark:bg-slate-800 rounded-xl px-2.5 py-2 text-xs font-bold outline-none">
                        <option value="shots">Shot</option>
                        <option value="gear">Gear</option>
                        <option value="wrap">Wrap</option>
                    </select>
                    <input id="sm-new-todo-text" type="text" placeholder="Add shot or gear item..." class="flex-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-semibold outline-none">
                    <button type="submit" class="sm-btn bg-indigo-600 hover:bg-indigo-700 text-white">Add</button>
                </form>

                <div class="space-y-2">
                    ${filteredTodos.length ? filteredTodos.map(([tid, item]) => `
                        <div class="flex items-start gap-2.5 p-2.5 rounded-xl border ${item.done ? 'bg-emerald-50/50 dark:bg-emerald-950/20 border-emerald-200/70 dark:border-emerald-900/40' : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200/70 dark:border-slate-700'}">
                            <input type="checkbox" ${item.done ? 'checked' : ''} onchange="window.OneDeskShootMode.toggleTodo('${esc(g.groupId)}', '${esc(tid)}')" class="mt-0.5 w-4 h-4 rounded text-indigo-600 cursor-pointer">
                            <div class="flex-1 min-w-0">
                                <p class="text-xs font-bold ${item.done ? 'line-through text-slate-400' : ''}">${esc(item.text)}</p>
                                <div class="flex items-center gap-2 mt-0.5 text-[10px] text-slate-400 font-semibold">
                                    <span class="uppercase">${esc(item.section || 'shots')}</span>
                                    ${item.done && item.doneBy ? `<span>· Done by ${esc(item.doneBy)}</span>` : ''}
                                </div>
                            </div>
                            <button type="button" onclick="window.OneDeskShootMode.deleteTodo('${esc(g.groupId)}', '${esc(tid)}')" class="p-1 text-slate-400 hover:text-rose-500">
                                <iconify-icon icon="solar:trash-bin-minimalistic-linear" width="15"></iconify-icon>
                            </button>
                        </div>
                    `).join('') : `<p class="text-center py-6 text-xs text-slate-400 italic">No to-do items yet. Add one above or load a template.</p>`}
                </div>
            </div>`;
        } else if (state.workspaceTab === 'notes') {
            bodyHtml = `
            <div class="space-y-4">
                <div class="bg-slate-50 dark:bg-slate-800/60 p-3 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-2.5">
                    <div class="flex items-center justify-between gap-2 flex-wrap">
                        <select id="sm-note-category" class="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-bold outline-none">
                            ${NOTE_CATEGORIES.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}
                        </select>
                        <button type="button" onclick="window.OneDeskShootMode.attachNoteGps()" class="text-[11px] font-bold px-2.5 py-1.5 rounded-xl ${state.pendingNoteGps ? 'bg-emerald-100 text-emerald-700' : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'}">
                            📍 ${state.pendingNoteGps ? 'GPS Attached' : 'Attach GPS'}
                        </button>
                    </div>
                    <textarea id="sm-note-text" rows="2" placeholder="Write field note (retakes, lighting, client feedback)..." class="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-2.5 text-xs font-semibold outline-none"></textarea>
                    <button type="button" onclick="const t=document.getElementById('sm-note-text'); const c=document.getElementById('sm-note-category'); window.OneDeskShootMode.addNote('${esc(g.groupId)}', t.value, c.value); t.value='';" class="sm-btn w-full bg-indigo-600 hover:bg-indigo-700 text-white">Post Field Note</button>
                </div>

                <div class="space-y-2.5">
                    ${notesEntries.length ? notesEntries.map(([nid, n]) => `
                        <div class="p-3 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/40 space-y-1.5">
                            <div class="flex items-center justify-between gap-2">
                                <span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300">${esc(n.category || 'Note')}</span>
                                <div class="flex items-center gap-2">
                                    <span class="text-[10px] text-slate-400 font-semibold">${formatTimeAgo(n.createdAt)}</span>
                                    <button type="button" onclick="window.OneDeskShootMode.deleteNote('${esc(g.groupId)}', '${esc(nid)}')" class="text-slate-400 hover:text-rose-500"><iconify-icon icon="solar:trash-bin-minimalistic-linear" width="14"></iconify-icon></button>
                                </div>
                            </div>
                            <p class="text-xs font-semibold leading-relaxed">${esc(n.text)}</p>
                            <div class="flex items-center justify-between text-[10px] text-slate-400 font-bold">
                                <span>By ${esc(n.authorName || n.authorEmail)}</span>
                                ${n.gps ? `<a href="https://maps.google.com/?q=${n.gps.lat},${n.gps.lng}" target="_blank" rel="noopener" class="text-rose-500 hover:underline">📍 View Pin</a>` : ''}
                            </div>
                        </div>
                    `).join('') : `<p class="text-center py-6 text-xs text-slate-400 italic">No field notes yet.</p>`}
                </div>
            </div>`;
        } else {
            bodyHtml = `
            <div class="space-y-4">
                <button type="button" onclick="window.OneDeskShootMode.checkInOnSet('${esc(g.groupId)}')" class="sm-btn w-full bg-emerald-600 hover:bg-emerald-700 text-white py-2.5">
                    <iconify-icon icon="solar:map-point-wave-bold" width="16"></iconify-icon> Check In on Set (Capture GPS)
                </button>
                <div>
                    <h5 class="text-[11px] font-black uppercase tracking-wider text-slate-400 mb-2">Assigned Crew (${g.assignees.length})</h5>
                    <div class="space-y-1.5">
                        ${g.assignees.map(a => `
                            <div class="flex items-center justify-between p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-xs font-bold">
                                <span>${esc(a.name)}</span>
                                <span class="px-2 py-0.5 rounded-full text-[10px] border ${statusMeta(a.status).badge}">${esc(a.status)}</span>
                            </div>
                        `).join('')}
                    </div>
                </div>
                ${checkIns.length ? `
                <div>
                    <h5 class="text-[11px] font-black uppercase tracking-wider text-slate-400 mb-2">Location Check-Ins</h5>
                    <div class="space-y-1.5">
                        ${checkIns.map(ci => `
                            <div class="flex items-center justify-between p-2.5 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/20 text-xs">
                                <div><span class="font-bold">${esc(ci.userName)}</span> <span class="text-[10px] text-slate-400">· ${formatTimeAgo(ci.timestamp)}</span></div>
                                <a href="https://maps.google.com/?q=${ci.lat},${ci.lng}" target="_blank" rel="noopener" class="text-[11px] font-black text-indigo-600 hover:underline">Map →</a>
                            </div>
                        `).join('')}
                    </div>
                </div>` : ''}
                ${pauseLogs.length ? `
                <div>
                    <h5 class="text-[11px] font-black uppercase tracking-wider text-slate-400 mb-2">Pause History</h5>
                    <div class="space-y-1.5">
                        ${pauseLogs.map(pl => `
                            <div class="flex items-center justify-between p-2.5 rounded-xl bg-amber-50/60 dark:bg-amber-950/20 text-xs">
                                <div>
                                    <span class="font-black text-amber-800 dark:text-amber-300">${esc(pl.reason)}</span>
                                    <span class="text-[10px] text-slate-500"> · ${esc(pl.userName || '')}</span>
                                </div>
                                <span class="text-[10px] text-slate-400 font-semibold">${formatTimeAgo(pl.pausedAt)}</span>
                            </div>
                        `).join('')}
                    </div>
                </div>` : ''}
            </div>`;
        }

        return `
        <div class="sm-backdrop" onclick="if(event.target===this) window.OneDeskShootMode.closeWorkspace()">
            <div class="sm-sheet">
                <div class="p-4 border-b border-slate-200 dark:border-slate-800 flex items-start justify-between gap-3">
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-2 flex-wrap mb-1">
                            <select onchange="window.OneDeskShootMode.changeStatus('${esc(g.groupId)}', this.value)" class="text-[11px] font-black px-2 py-0.5 rounded-full border outline-none ${statusMeta(g.status).badge}">
                                ${SHOOT_STATUSES.map(st => `<option value="${esc(st)}" ${g.status === st ? 'selected' : ''}>${esc(st)}</option>`).join('')}
                            </select>
                            ${g.client ? `<span class="text-xs font-extrabold text-indigo-600 dark:text-indigo-400">${esc(g.client)}</span>` : ''}
                        </div>
                        <h3 class="text-base font-black truncate">${esc(g.desc)}</h3>
                        <p class="text-[11px] text-slate-400 font-semibold">${formatShortDate(g.duedate)}${g.shootTime ? ' · ' + formatTime12h(g.shootTime) : ''}${detail.location ? ' · ' + esc(detail.location) : ''}</p>
                    </div>
                    <button type="button" onclick="window.OneDeskShootMode.closeWorkspace()" class="p-2 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-400">
                        <iconify-icon icon="solar:close-circle-bold" width="22"></iconify-icon>
                    </button>
                </div>

                <div class="flex border-b border-slate-200 dark:border-slate-800 px-4 gap-4">
                    ${[
                        ['todos', `To-Do (${todosEntries.filter(([,t])=>t?.done).length}/${todosEntries.length})`],
                        ['notes', `Notes (${notesEntries.length})`],
                        ['crew', `Crew & Check-In (${g.assignees.length})`]
                    ].map(([k, lbl]) => `
                        <button type="button" onclick="window.OneDeskShootMode.setWorkspaceTab('${k}')" class="py-3 text-xs font-black border-b-2 transition-colors ${state.workspaceTab === k ? 'border-indigo-600 text-indigo-600 dark:text-indigo-400' : 'border-transparent text-slate-400 hover:text-slate-600'}">${lbl}</button>
                    `).join('')}
                </div>

                <div class="p-4 overflow-y-auto flex-1">${bodyHtml}</div>
            </div>
        </div>`;
    }

    function renderPausePickerModalHtml() {
        if (!state.pausePickerGroupId) return '';
        const gid = state.pausePickerGroupId;
        return `
        <div class="sm-backdrop" onclick="if(event.target===this) window.OneDeskShootMode.closePausePicker()">
            <div class="sm-sheet max-w-md p-5 space-y-4">
                <div class="flex items-center justify-between">
                    <h3 class="text-base font-black">Pause Shoot — Select Reason</h3>
                    <button type="button" onclick="window.OneDeskShootMode.closePausePicker()" class="text-slate-400"><iconify-icon icon="solar:close-circle-bold" width="22"></iconify-icon></button>
                </div>
                <div class="grid grid-cols-2 gap-2">
                    ${PAUSE_REASONS.map(r => `
                        <button type="button" onclick="window.OneDeskShootMode.pauseWithReason('${esc(gid)}', '${esc(r)}')" class="p-3 rounded-2xl border border-slate-200 dark:border-slate-700 hover:border-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/30 text-xs font-extrabold text-left transition-all">
                            ${esc(r)}
                        </button>
                    `).join('')}
                </div>
            </div>
        </div>`;
    }

    function renderShootEditorModal(presetDate = '') {
        const existingEl = document.getElementById('sm-editor-modal');
        if (existingEl) existingEl.remove();

        const isEdit = Boolean(state.editingGroupId);
        const g = isEdit ? state.shootGroups.find(x => x.groupId === state.editingGroupId) : null;
        const detail = g ? getGroupDetail(g.groupId) : {};
        const users = getUsersList().sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        const clients = [...new Set(getClientsList())].sort((a, b) => a.localeCompare(b));
        const myEmail = (getUser()?.email || '').toLowerCase();
        const selectedCrew = new Set(g ? g.assignees.map(a => a.email) : (myEmail ? [myEmail] : []));

        const wrap = document.createElement('div');
        wrap.id = 'sm-editor-modal';
        wrap.className = 'sm-backdrop';
        wrap.onclick = (e) => { if (e.target === wrap) closeShootEditorModal(); };
        wrap.innerHTML = `
        <form onsubmit="window.OneDeskShootMode.saveEditor(event)" class="sm-sheet p-5 space-y-4 overflow-y-auto">
            <div class="flex items-center justify-between">
                <h3 class="text-base font-black">${isEdit ? 'Edit Shoot' : 'Add New Shoot'}</h3>
                <button type="button" onclick="window.OneDeskShootMode.closeEditor()" class="text-slate-400"><iconify-icon icon="solar:close-circle-bold" width="22"></iconify-icon></button>
            </div>
            <div class="space-y-3">
                <div>
                    <label class="block text-[10px] font-black uppercase text-slate-400 mb-1">Shoot Title *</label>
                    <input id="sm-edit-title" type="text" required value="${esc(g?.desc || '')}" placeholder="e.g. Outdoor Reel Shoot - IVN" class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-xs font-bold outline-none">
                </div>
                <div class="grid grid-cols-2 gap-3">
                    <div>
                        <label class="block text-[10px] font-black uppercase text-slate-400 mb-1">Client</label>
                        <select id="sm-edit-client" class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-xs font-bold outline-none">
                            <option value="">Select Client</option>
                            ${clients.map(c => `<option value="${esc(c)}" ${g?.client === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}
                        </select>
                    </div>
                    <div>
                        <label class="block text-[10px] font-black uppercase text-slate-400 mb-1">Status</label>
                        <select id="sm-edit-status" class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-xs font-bold outline-none">
                            ${SHOOT_STATUSES.map(st => `<option value="${esc(st)}" ${(g?.status || 'Shoot Planned') === st ? 'selected' : ''}>${esc(st)}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div class="grid grid-cols-3 gap-2.5">
                    <div>
                        <label class="block text-[10px] font-black uppercase text-slate-400 mb-1">Date *</label>
                        <input id="sm-edit-date" type="date" required value="${esc(g?.duedate || presetDate || todayYmd())}" class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs font-bold outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] font-black uppercase text-slate-400 mb-1">Call Time</label>
                        <input id="sm-edit-time" type="time" value="${esc(g?.shootTime || '')}" class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs font-bold outline-none">
                    </div>
                    <div>
                        <label class="block text-[10px] font-black uppercase text-slate-400 mb-1">Priority</label>
                        <select id="sm-edit-priority" class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs font-bold outline-none">
                            ${['High', 'Medium', 'Low'].map(p => `<option value="${p}" ${(g?.priority || 'High') === p ? 'selected' : ''}>${p}</option>`).join('')}
                        </select>
                    </div>
                </div>
                <div>
                    <label class="block text-[10px] font-black uppercase text-slate-400 mb-1">Shoot Location / Venue</label>
                    <input id="sm-edit-location" type="text" value="${esc(detail.location || '')}" placeholder="e.g. Chengalpattu Showroom" class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold outline-none">
                </div>
                <div>
                    <div class="flex items-center justify-between mb-1">
                        <label class="text-[10px] font-black uppercase text-slate-400">Google Maps Link</label>
                        <button type="button" onclick="window.OneDeskShootMode.fillEditorGps()" class="text-[10px] font-black text-indigo-600 hover:underline">📍 Use My GPS</button>
                    </div>
                    <input id="sm-edit-maps" type="url" value="${esc(detail.mapsUrl || '')}" placeholder="https://maps.google.com/..." class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold outline-none">
                </div>
                <div>
                    <label class="block text-[10px] font-black uppercase text-slate-400 mb-1">Crew Members *</label>
                    <div class="max-h-36 overflow-y-auto bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl p-2 grid grid-cols-1 sm:grid-cols-2 gap-1">
                        ${users.map(u => `
                            <label class="flex items-center gap-2 p-1.5 rounded-lg hover:bg-white dark:hover:bg-slate-700 cursor-pointer text-xs font-bold">
                                <input type="checkbox" name="sm_crew" value="${esc(u.email)}" ${selectedCrew.has(u.email.toLowerCase()) ? 'checked' : ''} class="w-4 h-4 rounded text-indigo-600">
                                <span class="truncate">${esc(u.name || u.email)}</span>
                            </label>
                        `).join('')}
                    </div>
                </div>
                <div>
                    <label class="block text-[10px] font-black uppercase text-slate-400 mb-1">Brief / Notes</label>
                    <textarea id="sm-edit-notes" rows="2" placeholder="Props, talent contact, shot guidelines..." class="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-semibold outline-none">${esc(g?.notes || '')}</textarea>
                </div>
            </div>
            <div class="flex items-center justify-between gap-2 pt-2">
                ${isEdit ? `<button type="button" onclick="window.OneDeskShootMode.deleteShoot('${esc(g.groupId)}')" class="sm-btn bg-rose-50 text-rose-600 hover:bg-rose-100">Delete</button>` : '<span></span>'}
                <div class="flex items-center gap-2">
                    <button type="button" onclick="window.OneDeskShootMode.closeEditor()" class="sm-btn bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">Cancel</button>
                    <button type="submit" class="sm-btn bg-indigo-600 hover:bg-indigo-700 text-white px-5">${isEdit ? 'Save Shoot' : 'Create Shoot'}</button>
                </div>
            </div>
        </form>`;
        document.body.appendChild(wrap);
    }

    function render() {
        const root = document.getElementById(state.containerId);
        if (!root) return;
        injectStyles();

        const filtered = getFilteredGroups();
        const isStandalone = !getBridge().hostTimer;
        const offlineCount = state.offlineQueue.length;
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;

        root.innerHTML = `
        <div class="sm-shell space-y-4">
            ${renderLiveBarHtml()}

            <div class="sm-card space-y-3">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <div class="flex items-center gap-2">
                            <h2 class="text-lg font-black tracking-tight">🎬 Outdoor Shoot Mode</h2>
                            ${isOffline ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-100 text-rose-700">OFFLINE</span>` : ''}
                            ${offlineCount > 0 ? `<button type="button" onclick="window.OneDeskShootMode.flushOffline()" class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-800">Sync ${offlineCount} queued</button>` : ''}
                        </div>
                        <p class="text-xs text-slate-500 dark:text-slate-400 font-medium">Start/pause shoots on location, manage shot lists & gear to-dos, and log field notes.</p>
                    </div>
                    <div class="flex items-center gap-2">
                        <button type="button" onclick="window.OneDeskShootMode.openAddShoot()" class="sm-btn bg-rose-600 hover:bg-rose-700 text-white shadow-sm">
                            <iconify-icon icon="solar:camera-add-bold" width="15"></iconify-icon> Add Shoot
                        </button>
                    </div>
                </div>

                <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div class="flex items-center gap-1.5 flex-wrap">
                        <button type="button" onclick="window.OneDeskShootMode.setScope('mine')" class="sm-pill ${state.scope === 'mine' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">My Shoots</button>
                        <button type="button" onclick="window.OneDeskShootMode.setScope('all')" class="sm-pill ${state.scope === 'all' ? 'bg-indigo-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">All Shoots</button>
                        <span class="mx-1 text-slate-300">|</span>
                        ${[['active', 'Active'], ['planned', 'Planned'], ['completed', 'Completed'], ['all', 'All']].map(([k, lbl]) => `
                            <button type="button" onclick="window.OneDeskShootMode.setStatusFilter('${k}')" class="sm-pill ${state.statusFilter === k ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'}">${lbl}</button>
                        `).join('')}
                    </div>

                    <div class="flex items-center gap-2 w-full sm:w-auto">
                        <input type="search" value="${esc(state.searchQuery)}" oninput="window.OneDeskShootMode.setSearch(this.value)" placeholder="Search shoot, client, venue..." class="flex-1 sm:w-48 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-semibold outline-none">
                        <div class="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                            <button type="button" onclick="window.OneDeskShootMode.setView('agenda')" class="px-2.5 py-1 rounded-lg text-[11px] font-black ${state.viewMode === 'agenda' ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-white shadow-sm' : 'text-slate-500'}">Agenda</button>
                            <button type="button" onclick="window.OneDeskShootMode.setView('calendar')" class="px-2.5 py-1 rounded-lg text-[11px] font-black ${state.viewMode === 'calendar' ? 'bg-white dark:bg-slate-700 text-indigo-600 dark:text-white shadow-sm' : 'text-slate-500'}">Calendar</button>
                        </div>
                    </div>
                </div>
            </div>

            ${state.viewMode === 'calendar'
                ? renderCalendarViewHtml(filtered)
                : `<div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                    ${filtered.length ? filtered.map(renderShootCardHtml).join('') : `
                        <div class="sm-card col-span-full text-center py-10 space-y-2">
                            <p class="text-sm font-black text-slate-500">No shoots match this filter</p>
                            <p class="text-xs text-slate-400">Try switching to "All Shoots" or tap "+ Add Shoot" to schedule a new outdoor shoot.</p>
                        </div>
                    `}
                   </div>`
            }
        </div>
        ${renderWorkspaceModalHtml()}
        ${renderPausePickerModalHtml()}`;
    }

    // ── Public API & Lifecycle ───────────────────────────────────────────────
    function teardown() {
        state.unsubs.forEach(u => { try { if (typeof u === 'function') u(); } catch (e) { } });
        state.unsubs = [];
        if (state.liveClockInterval) {
            clearInterval(state.liveClockInterval);
            state.liveClockInterval = null;
        }
        stopStandaloneInterval();
        state.initialized = false;
    }

    function init(bridge) {
        teardown();
        state.bridge = bridge || {};
        state.containerId = bridge.containerId || 'shoot-mode-root';
        state.scope = isAdminUser() ? 'all' : 'mine';
        state.selectedDateStr = todayYmd();
        loadOfflineQueue();

        if (!bridge.hostTimer) {
            restoreStandaloneTimer();
        } else {
            state.liveClockInterval = setInterval(updateLiveClocksDom, 1000);
        }

        if (bridge.db && bridge.ref && bridge.onValue) {
            const unsubTasks = bridge.onValue(bridge.ref(bridge.db, 'worksync/manual_tasks'), snap => {
                state.rawManualTasks = snap.val() || {};
                rebuildShootGroups();
                render();
            });
            const unsubDetails = bridge.onValue(bridge.ref(bridge.db, 'worksync/shoot_details'), snap => {
                state.shootDetails = snap.val() || {};
                render();
            });
            if (typeof unsubTasks === 'function') state.unsubs.push(unsubTasks);
            if (typeof unsubDetails === 'function') state.unsubs.push(unsubDetails);
        }

        if (typeof window !== 'undefined' && !state._onlineBound) {
            state._onlineBound = true;
            window.addEventListener('online', () => { flushOfflineQueue(); });
            window.addEventListener('offline', () => { render(); });
        }

        state.initialized = true;
        render();
    }

    global.OneDeskShootMode = {
        init,
        render,
        teardown,
        SHOOT_STATUSES,
        PAUSE_REASONS,
        TODO_TEMPLATES,
        setView: (m) => { state.viewMode = m === 'calendar' ? 'calendar' : 'agenda'; render(); },
        setScope: (s) => { state.scope = s === 'mine' ? 'mine' : 'all'; render(); },
        setStatusFilter: (f) => { state.statusFilter = f || 'active'; render(); },
        setSearch: (q) => { state.searchQuery = String(q || ''); render(); },
        navCalendar: (delta) => {
            if (delta === 0) {
                state.calendarDate = new Date();
                state.selectedDateStr = todayYmd();
            } else {
                state.calendarDate = new Date(state.calendarDate.getFullYear(), state.calendarDate.getMonth() + delta, 1);
            }
            render();
        },
        selectCalendarDate: (ds) => { state.selectedDateStr = ds; render(); },
        startShoot: startShootGroup,
        openPausePicker: openPauseReasonPicker,
        closePausePicker: closePauseReasonPicker,
        pauseWithReason: pauseShootWithReason,
        resumeShoot: resumeShootGroup,
        completeShoot: completeShootGroup,
        changeStatus: changeShootGroupStatus,
        openWorkspace: (gid) => { state.activeWorkspaceGroupId = gid; state.workspaceTab = 'todos'; render(); },
        closeWorkspace: () => { state.activeWorkspaceGroupId = null; state.pendingNoteGps = null; render(); },
        setWorkspaceTab: (tab) => { state.workspaceTab = tab; render(); },
        setTodoFilter: (sec) => { state.todoSectionFilter = sec; render(); },
        addTodo: addShootTodo,
        toggleTodo: toggleShootTodo,
        deleteTodo: deleteShootTodo,
        applyTemplate: applyTodoTemplate,
        addNote: addShootNote,
        deleteNote: deleteShootNote,
        attachNoteGps: async () => {
            try {
                state.pendingNoteGps = await captureGpsCoords();
                notify('GPS attached to note', 'success');
                render();
            } catch (e) {
                notify('Could not capture GPS: ' + (e.message || 'Denied'), 'error');
            }
        },
        checkInOnSet,
        openAddShoot: openAddShootModal,
        openEditShoot: openEditShootModal,
        closeEditor: closeShootEditorModal,
        saveEditor: saveShootFromModal,
        deleteShoot: deleteShootGroup,
        fillEditorGps: async () => {
            try {
                const c = await captureGpsCoords();
                const el = document.getElementById('sm-edit-maps');
                if (el) el.value = `https://maps.google.com/?q=${c.lat},${c.lng}`;
                notify('GPS coordinates added', 'success');
            } catch (e) {
                notify('GPS unavailable: ' + (e.message || 'Denied'), 'error');
            }
        },
        flushOffline: flushOfflineQueue,
        // Exposed for testing
        _getState: () => state
    };
})(typeof window !== 'undefined' ? window : globalThis);
