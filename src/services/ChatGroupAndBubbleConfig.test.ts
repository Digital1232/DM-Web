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

describe('Chat Group Edit/Remove & Chat Bubble Configuration', () => {
    const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    const chatHtml = fs.readFileSync(path.resolve(process.cwd(), 'chat.html'), 'utf8');

    it('parses all inline <script> blocks in chat.html and index.html without syntax errors', () => {
        for (const [label, html] of [['index.html', indexHtml], ['chat.html', chatHtml]] as const) {
            const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
            let match: RegExpExecArray | null;
            let count = 0;
            while ((match = re.exec(html)) !== null) {
                const attrs = match[1] || '';
                const code = match[2];
                if (!code.trim()) continue;
                let clean = code
                    .replace(/^\s*import\s+[\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
                    .replace(/^\s*import\s+['"][^'"]+['"];?/gm, '');
                if (/type\s*=\s*['"]module['"]/i.test(attrs)) {
                    clean = `async function __moduleCheck__() {\n${clean}\n}`;
                }
                expect(() => new vm.Script(clean, { filename: `${label}-inline-${count}.js` })).not.toThrow();
                count++;
            }
            expect(count).toBeGreaterThan(0);
        }
    });

    it('exposes window.activeConvId and supports Edit/Remove Members in index.html and chat.html', async () => {
        for (const [label, html] of [['index.html', indexHtml], ['chat.html', chatHtml]] as const) {
            expect(html).toContain('onclick="openEditGroupModal(window.activeConvId)"');
            expect(html).toContain("Object.defineProperty(window, 'activeConvId'");

            const isExplicitFn = extractFunctionSource(html, 'function isExplicitGroupMember(');
            const removeMemberFn = extractFunctionSource(html, 'async function removeGroupMember(');
            const openEditFn = extractFunctionSource(html, 'async function openEditGroupModal(');

            let savedMembers: any = null;
            const els: Record<string, any> = {
                'edit-group-id': { value: '' },
                'edit-group-name-input': { value: '' },
                'edit-group-pic': { src: '', dataset: {} },
                'edit-group-members-list': { innerHTML: '' },
                'chat-conv-status': { textContent: '' }
            };
            const modalShow = vi.fn();

            const ctx: any = {
                window: {} as any,
                document: {
                    getElementById: (id: string) => {
                        if (id === 'editGroupModal') return { showModal: modalShow, close: vi.fn() };
                        return els[id] || null;
                    }
                },
                activeConvId: 'group_1',
                currentUser: { email: 'admin@vilpower.com', name: 'Admin' },
                allUsersMap: new Map([
                    ['admin@vilpower.com', { email: 'admin@vilpower.com', name: 'Admin', role: 'Administrator' }],
                    ['sneha@vilpower.com', { email: 'sneha@vilpower.com', name: 'Sneha', role: 'Member' }],
                    ['karthika@vilpower.com', { email: 'karthika@vilpower.com', name: 'Karthika', role: 'Member' }]
                ]),
                chatConversations: {
                    group_1: {
                        type: 'group',
                        name: 'Design Team',
                        members: ['Admin@vilpower.com', 'Sneha@vilpower.com', 'Karthika@vilpower.com']
                    }
                },
                activeGroupMembers: [],
                eKey: (e: string) => String(e || '').toLowerCase().replace(/[@.]/g, '_'),
                escapeHtml: (s: any) => String(s ?? ''),
                canManageGroup: () => true,
                getChatSafeUsersList: () => [
                    { email: 'admin@vilpower.com', name: 'Admin', role: 'Administrator' },
                    { email: 'sneha@vilpower.com', name: 'Sneha', role: 'Member' }
                ],
                renderChatMembersList: vi.fn(),
                renderChatSidebar: vi.fn(),
                toast: vi.fn(),
                confirm: () => true,
                db: {},
                ref: (_db: any, p: string) => p,
                get: async () => ({
                    exists: () => true,
                    val: () => ctx.chatConversations.group_1
                }),
                set: async (_r: any, v: any) => { savedMembers = v; },
                update: async () => {},
                encodeURIComponent,
                Object,
                Array,
                String,
                Map,
                console
            };
            ctx.window = ctx;

            vm.createContext(ctx);
            vm.runInContext(`${isExplicitFn}\n${removeMemberFn}\n${openEditFn}\nthis.isExplicitGroupMember=isExplicitGroupMember;\nthis.removeGroupMember=removeGroupMember;\nthis.openEditGroupModal=openEditGroupModal;`, ctx);

            // Default convId fallback works when called with no/window arg
            await ctx.openEditGroupModal();
            expect(els['edit-group-id'].value).toBe('group_1');
            expect(modalShow).toHaveBeenCalledTimes(1);

            // removeGroupMember strips mixed-case/array members cleanly
            await ctx.removeGroupMember('group_1', 'sneha@vilpower.com');
            expect(savedMembers).toEqual({
                admin_vilpower_com: true,
                karthika_vilpower_com: true
            });
            expect(ctx.isExplicitGroupMember({ members: { sneha_vilpower_com: false } }, 'sneha@vilpower.com')).toBe(false);
            expect(label).toBeTruthy();
        }
    });

    it('controls floating chat bubble visibility for all users from Configuration', async () => {
        expect(indexHtml).toContain('id="chat-bubble-toggle"');
        expect(indexHtml).toContain('worksync/settings/chat_bubble_enabled');

        const toggleFn = extractFunctionSource(indexHtml, 'function renderChatBubbleToggle(');
        const applyFn = extractFunctionSource(indexHtml, 'function applyChatBubbleSetting(');
        const adminToggleFn = extractFunctionSource(indexHtml, 'async function toggleChatBubbleForAllUsers(');
        const showFn = extractFunctionSource(indexHtml, 'function showFloatBtn(');
        const hideFn = extractFunctionSource(indexHtml, 'function hideFloatBtn(');
        const bubbleEnabledFn = extractFunctionSource(indexHtml, 'function _fcpBubbleEnabled(');
        const isEnabledFn = extractFunctionSource(indexHtml, 'function isChatBubbleEnabled(');

        const storage: Record<string, string> = {};
        let remoteSaved: any = null;
        const btnStyleMap: Record<string, string> = { display: 'none' };
        const panelStyleMap: Record<string, string> = { display: 'none' };

        const toggleEl: any = { className: '', attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v; } };
        const knobEl: any = { className: '' };
        const floatBtnEl: any = {
            style: {
                get display() { return btnStyleMap.display; },
                set display(v: string) { btnStyleMap.display = v; },
                setProperty: (k: string, v: string) => { btnStyleMap[k] = v; }
            }
        };
        const floatPanelEl: any = {
            style: {
                get display() { return panelStyleMap.display; },
                set display(v: string) { panelStyleMap.display = v; },
                setProperty: (k: string, v: string) => { panelStyleMap[k] = v; }
            }
        };

        const ctx: any = {
            window: {} as any,
            document: {
                getElementById: (id: string) => {
                    if (id === 'chat-bubble-toggle') return toggleEl;
                    if (id === 'chat-bubble-knob') return knobEl;
                    if (id === 'float-chat-btn') return floatBtnEl;
                    if (id === 'float-chat-panel') return floatPanelEl;
                    return null;
                }
            },
            localStorage: {
                getItem: (k: string) => (k in storage ? storage[k] : null),
                setItem: (k: string, v: string) => { storage[k] = v; }
            },
            chatBubbleEnabled: true,
            activeView: 'dashboard',
            fcpOpen: false,
            _fcpCU: () => ({ email: 'member@vilpower.com' }),
            fcpDismissHeadsUp: vi.fn(),
            isAdmin: () => true,
            toast: vi.fn(),
            db: {},
            ref: (_db: any, p: string) => p,
            set: async (p: string, v: any) => { remoteSaved = { p, v }; },
            String,
            Boolean,
            console
        };
        ctx.window = ctx;

        vm.createContext(ctx);
        vm.runInContext(`
            ${isEnabledFn}
            ${toggleFn}
            ${applyFn}
            ${adminToggleFn}
            ${bubbleEnabledFn}
            ${showFn}
            ${hideFn}
            this.isChatBubbleEnabled = isChatBubbleEnabled;
            this.renderChatBubbleToggle = renderChatBubbleToggle;
            this.applyChatBubbleSetting = applyChatBubbleSetting;
            this.toggleChatBubbleForAllUsers = toggleChatBubbleForAllUsers;
            this._fcpBubbleEnabled = _fcpBubbleEnabled;
            this.showFloatBtn = showFloatBtn;
            this.hideFloatBtn = hideFloatBtn;
        `, ctx);

        ctx.showFloatBtn();
        expect(btnStyleMap.display).toBe('flex');

        await ctx.toggleChatBubbleForAllUsers();
        expect(remoteSaved).toEqual({ p: 'worksync/settings/chat_bubble_enabled', v: false });
        expect(ctx.isChatBubbleEnabled()).toBe(false);
        expect(btnStyleMap.display).toBe('none');
        expect(toggleEl.attrs['aria-pressed']).toBe('false');

        // Attempting to show bubble while globally disabled must keep it hidden
        ctx.showFloatBtn();
        expect(btnStyleMap.display).toBe('none');

        await ctx.toggleChatBubbleForAllUsers();
        expect(remoteSaved).toEqual({ p: 'worksync/settings/chat_bubble_enabled', v: true });
        expect(ctx.isChatBubbleEnabled()).toBe(true);
        expect(btnStyleMap.display).toBe('flex');
        expect(toggleEl.attrs['aria-pressed']).toBe('true');

        // Non-admin user can toggle their own chat bubble locally when not disabled globally
        remoteSaved = null;
        ctx.isAdmin = () => false;
        ctx.globalChatBubbleDisabled = false;
        await ctx.toggleChatBubbleForAllUsers();
        expect(remoteSaved).toBeNull();
        expect(ctx.isChatBubbleEnabled()).toBe(false);
        expect(btnStyleMap.display).toBe('none');

        // Non-admin user cannot override if admin disabled it globally
        ctx.globalChatBubbleDisabled = true;
        await ctx.toggleChatBubbleForAllUsers();
        expect(ctx.isChatBubbleEnabled()).toBe(false);
    });

    it('exposes Configuration button to all users while hiding admin-only sections for non-admins', () => {
        expect(indexHtml).toContain("adminNavEl.classList.remove('hidden')");
        expect(indexHtml).toContain("document.getElementById('nav-config')?.classList.remove('hidden')");
        expect(indexHtml).toContain('id="mob-nav-config"');

        const openSettingsFn = extractFunctionSource(indexHtml, 'function openSettings(');
        const makeClassList = () => {
            const set = new Set<string>();
            return {
                set,
                toggle: (cls: string, force?: boolean) => {
                    if (force === undefined) {
                        if (set.has(cls)) set.delete(cls); else set.add(cls);
                    } else if (force) set.add(cls);
                    else set.delete(cls);
                }
            };
        };

        const els: Record<string, any> = {
            'cfg-jira-section': { classList: makeClassList() },
            'cfg-shift-row': { classList: makeClassList() },
            'cfg-domain': { textContent: '' },
            'cfg-project': { textContent: '' },
            'cfg-chat-bubble-title': { textContent: '' },
            'cfg-chat-bubble-desc': { textContent: '' },
            'setting-shift': { value: '' },
            settingsModal: { showModal: vi.fn() }
        };

        const ctx: any = {
            window: {} as any,
            document: { getElementById: (id: string) => els[id] || null },
            localStorage: { getItem: () => null },
            JIRA: { domain: 'vilpowerdigitalmarketing.atlassian.net', projectKey: 'DEC' },
            isAdmin: () => false,
            globalChatBubbleDisabled: false,
            renderChatMuteToggle: vi.fn(),
            renderChatBubbleToggle: vi.fn(),
            renderWaterWidgetToggle: vi.fn(),
            renderJiraProjectMappingsSettings: vi.fn()
        };
        ctx.window = ctx;
        vm.createContext(ctx);
        vm.runInContext(`${openSettingsFn}\nthis.openSettings=openSettings;`, ctx);

        ctx.openSettings();
        expect(els['cfg-jira-section'].classList.set.has('hidden')).toBe(true);
        expect(els['cfg-shift-row'].classList.set.has('hidden')).toBe(true);
        expect(ctx.renderJiraProjectMappingsSettings).not.toHaveBeenCalled();
        expect(els.settingsModal.showModal).toHaveBeenCalledTimes(1);

        ctx.isAdmin = () => true;
        ctx.openSettings();
        expect(els['cfg-jira-section'].classList.set.has('hidden')).toBe(false);
        expect(els['cfg-shift-row'].classList.set.has('hidden')).toBe(false);
        expect(ctx.renderJiraProjectMappingsSettings).toHaveBeenCalledTimes(1);
    });
});
