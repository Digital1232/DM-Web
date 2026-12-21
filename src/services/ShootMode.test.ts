import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

function createMockRtdb(initialData: Record<string, any> = {}) {
    const store: Record<string, any> = JSON.parse(JSON.stringify(initialData));
    const listeners = new Map<string, Array<(snap: any) => void>>();

    function getAt(p: string) {
        const parts = p.split('/').filter(Boolean);
        let cur: any = store;
        for (const k of parts) {
            if (cur == null || typeof cur !== 'object') return undefined;
            cur = cur[k];
        }
        return cur === undefined ? undefined : JSON.parse(JSON.stringify(cur));
    }

    function setAt(p: string, val: any) {
        const parts = p.split('/').filter(Boolean);
        if (!parts.length) return;
        let cur: any = store;
        for (let i = 0; i < parts.length - 1; i++) {
            const k = parts[i];
            if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
            cur = cur[k];
        }
        const last = parts[parts.length - 1];
        if (val === null) delete cur[last];
        else cur[last] = JSON.parse(JSON.stringify(val));
        notifyListeners(p);
    }

    function notifyListeners(changedPath: string) {
        for (const [subPath, cbs] of listeners.entries()) {
            if (changedPath === subPath || changedPath.startsWith(subPath + '/') || subPath.startsWith(changedPath + '/')) {
                const val = getAt(subPath);
                const snap = { val: () => val, exists: () => val !== undefined && val !== null };
                cbs.forEach(cb => cb(snap));
            }
        }
    }

    let pushSeq = 1;
    return {
        store,
        db: { __mock: true },
        ref: (_db: any, p: string) => ({ path: p }),
        onValue: (r: { path: string }, cb: (snap: any) => void) => {
            if (!listeners.has(r.path)) listeners.set(r.path, []);
            listeners.get(r.path)!.push(cb);
            const val = getAt(r.path);
            cb({ val: () => val, exists: () => val !== undefined && val !== null });
            return () => {
                const arr = listeners.get(r.path) || [];
                listeners.set(r.path, arr.filter(x => x !== cb));
            };
        },
        get: async (r: { path: string }) => {
            const val = getAt(r.path);
            return { val: () => val, exists: () => val !== undefined && val !== null };
        },
        set: async (r: { path: string }, val: any) => { setAt(r.path, val); },
        update: async (r: { path: string }, patch: Record<string, any>) => {
            const existing = getAt(r.path) || {};
            setAt(r.path, { ...existing, ...patch });
        },
        push: async (r: { path: string }, val: any) => {
            const id = `-Mock${pushSeq++}`;
            setAt(`${r.path}/${id}`, val);
            return { key: id };
        },
        remove: async (r: { path: string }) => { setAt(r.path, null); }
    };
}

describe('OneDesk Shoot Mode Module & Standalone App', () => {
    const shootJsPath = path.resolve(process.cwd(), 'js/shoot-mode.js');
    const shootHtmlPath = path.resolve(process.cwd(), 'shoot.html');
    const indexHtmlPath = path.resolve(process.cwd(), 'index.html');
    const shootJs = fs.readFileSync(shootJsPath, 'utf8');
    const shootHtml = fs.readFileSync(shootHtmlPath, 'utf8');
    const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');

    it('has valid JS syntax in js/shoot-mode.js, shoot.html, and index.html', () => {
        expect(() => new vm.Script(shootJs, { filename: 'js/shoot-mode.js' })).not.toThrow();

        const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
        for (const [label, html] of [['shoot.html', shootHtml], ['index.html', indexHtml]] as const) {
            let m: RegExpExecArray | null;
            let idx = 0;
            while ((m = re.exec(html)) !== null) {
                const attrs = m[1] || '';
                const code = m[2];
                if (!code.trim()) continue;
                let clean = code
                    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
                    .replace(/^\s*import\s+['"][^'"]+['"];?/gm, '');
                if (/type\s*=\s*["']module["']/i.test(attrs)) {
                    clean = `async function __mod__() {\n${clean}\n}`;
                }
                expect(() => new vm.Script(clean, { filename: `${label}#${idx++}` })).not.toThrow();
            }
        }
    });

    describe('Interactive Shoot Mode Flows', () => {
        let context: any;
        let rtdb: ReturnType<typeof createMockRtdb>;
        let rootEl: { innerHTML: string };
        let storage: Record<string, string>;
        let toasts: Array<{ msg: string; type: string }>;

        beforeEach(() => {
            rootEl = { innerHTML: '' };
            storage = {};
            toasts = [];
            rtdb = createMockRtdb({
                worksync: {
                    manual_tasks: {
                        immanuel_vilpower_com: {
                            'M-SHOOT-1-0': {
                                id: 'M-SHOOT-1-0',
                                desc: 'IVN Rice Outdoor Reel',
                                client: 'IVN',
                                status: 'Shoot Planned',
                                priority: 'High',
                                assignee: 'Immanuel',
                                assigneeEmail: 'immanuel@vilpower.com',
                                duedate: '2026-12-21',
                                shootTime: '10:30',
                                manual: true,
                                taskType: 'internal',
                                shootPlan: true,
                                shootGroupId: 'SHOOT-1',
                                userId: 'immanuel@vilpower.com'
                            }
                        },
                        muthu_vilpower_com: {
                            'M-SHOOT-1-1': {
                                id: 'M-SHOOT-1-1',
                                desc: 'IVN Rice Outdoor Reel',
                                client: 'IVN',
                                status: 'Shoot Planned',
                                priority: 'High',
                                assignee: 'Muthu',
                                assigneeEmail: 'muthu@vilpower.com',
                                duedate: '2026-12-21',
                                shootTime: '10:30',
                                manual: true,
                                taskType: 'internal',
                                shootPlan: true,
                                shootGroupId: 'SHOOT-1',
                                userId: 'muthu@vilpower.com'
                            },
                            'M-SHOOT-2-0': {
                                id: 'M-SHOOT-2-0',
                                desc: 'SKM Studio Product Shoot',
                                client: 'SKM',
                                status: 'Shoot Completed',
                                priority: 'Medium',
                                assignee: 'Muthu',
                                assigneeEmail: 'muthu@vilpower.com',
                                duedate: '2026-12-20',
                                shootTime: '15:00',
                                manual: true,
                                taskType: 'internal',
                                shootPlan: true,
                                shootGroupId: 'SHOOT-2',
                                userId: 'muthu@vilpower.com'
                            }
                        }
                    },
                    shoot_details: {
                        'SHOOT-1': {
                            location: 'Chengalpattu Farm',
                            mapsUrl: 'https://maps.google.com/?q=12.69,79.97'
                        }
                    }
                }
            });

            const listeners: Record<string, Function[]> = {};
            context = {
                window: {} as any,
                navigator: { onLine: true },
                localStorage: {
                    getItem: (k: string) => (k in storage ? storage[k] : null),
                    setItem: (k: string, v: string) => { storage[k] = String(v); },
                    removeItem: (k: string) => { delete storage[k]; }
                },
                document: {
                    head: { appendChild: () => {} },
                    body: { appendChild: () => {} },
                    createElement: () => ({ id: '', textContent: '', style: {} }),
                    getElementById: (id: string) => (id === 'shoot-mode-root' ? rootEl : null),
                    querySelectorAll: () => []
                },
                addEventListener: (ev: string, fn: Function) => {
                    if (!listeners[ev]) listeners[ev] = [];
                    listeners[ev].push(fn);
                },
                _emitWindowEvent: (ev: string) => (listeners[ev] || []).forEach(fn => fn()),
                confirm: () => true,
                setInterval: () => 1,
                clearInterval: () => {},
                Date, Map, Set, Array, Object, String, Number, Boolean, JSON, Math, Promise, Error, RegExp, parseInt, encodeURIComponent
            };
            context.window = context;

            vm.createContext(context);
            vm.runInContext(shootJs, context);

            context.OneDeskShootMode.init({
                containerId: 'shoot-mode-root',
                db: rtdb.db,
                ref: rtdb.ref,
                onValue: rtdb.onValue,
                get: rtdb.get,
                set: rtdb.set,
                push: rtdb.push,
                update: rtdb.update,
                remove: rtdb.remove,
                getCurrentUser: () => ({ email: 'immanuel@vilpower.com', name: 'Immanuel', role: 'Video Producer' }),
                getUsersMap: () => new Map([
                    ['immanuel@vilpower.com', { email: 'immanuel@vilpower.com', name: 'Immanuel' }],
                    ['muthu@vilpower.com', { email: 'muthu@vilpower.com', name: 'Muthu' }]
                ]),
                getClients: () => ['IVN', 'SKM'],
                eKey: (e: string) => String(e).toLowerCase().replace(/[@.]/g, '_'),
                isAdmin: () => false,
                toast: (msg: string, type: string) => { toasts.push({ msg, type }); }
            });
        });

        it('groups multi-crew shoots and enforces My Shoots vs All Shoots + status filters', () => {
            expect(rootEl.innerHTML).toContain('IVN Rice Outdoor Reel');
            expect(rootEl.innerHTML).toContain('2 crew');
            expect(rootEl.innerHTML).toContain('Chengalpattu Farm');
            expect(rootEl.innerHTML).not.toContain('SKM Studio Product Shoot');

            context.OneDeskShootMode.setScope('all');
            context.OneDeskShootMode.setStatusFilter('all');
            expect(rootEl.innerHTML).toContain('SKM Studio Product Shoot');

            context.OneDeskShootMode.setView('calendar');
            expect(rootEl.innerHTML).toContain('sm-cal-grid');
        });

        it('supports Start, Pause with reason, Resume, and Complete Shoot logging to Firebase', async () => {
            await context.OneDeskShootMode.startShoot('SHOOT-1');
            expect(rtdb.store.worksync.manual_tasks.immanuel_vilpower_com['M-SHOOT-1-0'].status).toBe('Shoot In Progress');
            expect(rtdb.store.worksync.users.immanuel_vilpower_com.currentTask.taskId).toBe('M-SHOOT-1-0');
            expect(rootEl.innerHTML).toContain('ROLLING LIVE');

            await context.OneDeskShootMode.pauseWithReason('SHOOT-1', 'Lighting / Setup');
            expect(rtdb.store.worksync.users.immanuel_vilpower_com.currentTask.state).toBe('on_hold');
            expect(rtdb.store.worksync.shoot_details['SHOOT-1'].lastPauseReason).toBe('Lighting / Setup');
            expect(Object.values(rtdb.store.worksync.shoot_details['SHOOT-1'].pauseLogs)).toHaveLength(1);
            expect(rootEl.innerHTML).toContain('PAUSED · Lighting / Setup');

            await context.OneDeskShootMode.resumeShoot('SHOOT-1');
            expect(rtdb.store.worksync.users.immanuel_vilpower_com.currentTask.state).toBe('working');

            await context.OneDeskShootMode.completeShoot('SHOOT-1');
            expect(rtdb.store.worksync.manual_tasks.immanuel_vilpower_com['M-SHOOT-1-0'].status).toBe('Shoot Completed');
            expect(rtdb.store.worksync.users.immanuel_vilpower_com.currentTask).toBeUndefined();
        });

        it('manages Shoot To-Do checklist templates, toggles, and Field Notes', async () => {
            await context.OneDeskShootMode.applyTemplate('SHOOT-1', 'outdoor_reel');
            const todos = rtdb.store.worksync.shoot_details['SHOOT-1'].todos;
            const todoIds = Object.keys(todos);
            expect(todoIds.length).toBe(7);

            await context.OneDeskShootMode.toggleTodo('SHOOT-1', todoIds[0]);
            expect(rtdb.store.worksync.shoot_details['SHOOT-1'].todos[todoIds[0]].done).toBe(true);
            expect(rtdb.store.worksync.shoot_details['SHOOT-1'].todos[todoIds[0]].doneBy).toBe('Immanuel');

            await context.OneDeskShootMode.addNote('SHOOT-1', 'Golden hour lighting ready', 'Audio / Lighting');
            const notes = Object.values(rtdb.store.worksync.shoot_details['SHOOT-1'].notes) as any[];
            expect(notes).toHaveLength(1);
            expect(notes[0].text).toBe('Golden hour lighting ready');
            expect(notes[0].category).toBe('Audio / Lighting');

            context.OneDeskShootMode.openWorkspace('SHOOT-1');
            expect(rootEl.innerHTML).toContain('1/7');
            context.OneDeskShootMode.setWorkspaceTab('notes');
            expect(rootEl.innerHTML).toContain('Golden hour lighting ready');
        });

        it('queues offline mutations and flushes them to Firebase when back online', async () => {
            context.navigator.onLine = false;
            await context.OneDeskShootMode.addTodo('SHOOT-1', 'Bring extra ND filter', 'gear');
            expect(rtdb.store.worksync.shoot_details['SHOOT-1'].todos).toBeUndefined();
            expect(context.OneDeskShootMode._getState().offlineQueue).toHaveLength(1);
            expect(rootEl.innerHTML).toContain('Sync 1 queued');

            context.navigator.onLine = true;
            await context.OneDeskShootMode.flushOffline();
            expect(context.OneDeskShootMode._getState().offlineQueue).toHaveLength(0);
            const todos = Object.values(rtdb.store.worksync.shoot_details['SHOOT-1'].todos) as any[];
            expect(todos.some(t => t.text === 'Bring extra ND filter')).toBe(true);
        });
    });
});
