/**
 * One Desk - Personal Desk Pet (Phase 1 MVP+)
 * Lightweight, draggable, customizable SVG/CSS companion per user.
 * Persists to Firebase RTDB at `worksync/desk_pets/{userKey}` with localStorage fallback.
 *
 * Public API:
 *   window.OneDeskPet.react('task_complete' | 'clock_in' | 'learning' | 'qc_pass' | 'pat' | 'idle', customMessage?)
 *   window.OneDeskPet.openCustomizer()
 *   window.OneDeskPet.show()
 *   window.OneDeskPet.hide()
 */
(function () {
    'use strict';

    const STORAGE_KEY = 'onedesk_desk_pet_v1';
    const GREETED_KEY = 'onedesk_desk_pet_greeted_date';
    const ROOT_ID = 'onedesk-desk-pet-root';
    const STYLE_ID = 'onedesk-desk-pet-styles';

    const SPECIES = [
        { id: 'cat', label: 'Cat', defaultName: 'Mochi' },
        { id: 'shiba', label: 'Shiba', defaultName: 'Koji' },
        { id: 'panda', label: 'Red Panda', defaultName: 'Pazu' },
        { id: 'bot', label: 'Desk Bot', defaultName: 'Pixel' },
        { id: 'bunny', label: 'Bunny', defaultName: 'Clover' },
        { id: 'owl', label: 'Owl', defaultName: 'Hoot' },
        { id: 'frog', label: 'Frog', defaultName: 'Miso' },
        { id: 'slime', label: 'Slime', defaultName: 'Bloop' },
        { id: 'iron', label: 'Iron Bot', defaultName: 'Tony' },
        { id: 'spidey', label: 'Web Hero', defaultName: 'Peter' },
        { id: 'cap', label: 'Shield Hero', defaultName: 'Steve' },
        { id: 'groot', label: 'Baby Twig', defaultName: 'Twig' },
        { id: 'thor', label: 'Thunder', defaultName: 'Thor' },
        { id: 'loki', label: 'Mischief', defaultName: 'Loki' },
        { id: 'hulk', label: 'Smash', defaultName: 'Bruce' },
        { id: 'panther', label: 'Panther', defaultName: 'T’Challa' }
    ];

    const PALETTES = {
        classic: {
            label: 'Classic',
            swatch: '#f59e0b',
            body: '#fbbf24',
            bodyShade: '#d97706',
            belly: '#fffbeb',
            accent: '#f43f5e',
            earInner: '#fda4af',
            eye: '#1e293b',
            stroke: '#78350f',
            glow: 'rgba(251, 191, 36, 0.72)'
        },
        pastel: {
            label: 'Pastel',
            swatch: '#c084fc',
            body: '#e9d5ff',
            bodyShade: '#c084fc',
            belly: '#fdf4ff',
            accent: '#fb7185',
            earInner: '#fecdd3',
            eye: '#3b0764',
            stroke: '#7e22ce',
            glow: 'rgba(216, 180, 254, 0.78)'
        },
        midnight: {
            label: 'Neon',
            swatch: '#06b6d4',
            body: '#1e293b',
            bodyShade: '#0f172a',
            belly: '#334155',
            accent: '#22d3ee',
            earInner: '#38bdf8',
            eye: '#22d3ee',
            stroke: '#22d3ee',
            glow: 'rgba(34, 211, 238, 0.85)'
        },
        mint: {
            label: 'Mint',
            swatch: '#10b981',
            body: '#6ee7b7',
            bodyShade: '#10b981',
            belly: '#ecfdf5',
            accent: '#fbbf24',
            earInner: '#a7f3d0',
            eye: '#064e3b',
            stroke: '#047857',
            glow: 'rgba(52, 211, 153, 0.78)'
        },
        gold: {
            label: 'Sunset',
            swatch: '#f97316',
            body: '#fdba74',
            bodyShade: '#ea580c',
            belly: '#fff7ed',
            accent: '#ec4899',
            earInner: '#fed7aa',
            eye: '#431407',
            stroke: '#9a3412',
            glow: 'rgba(251, 146, 60, 0.78)'
        }
    };

    const ACCESSORIES = [
        { id: 'none', label: 'None' },
        { id: 'glasses', label: 'Glasses' },
        { id: 'headphones', label: 'Headphones' },
        { id: 'beanie', label: 'Beanie' },
        { id: 'coffee', label: 'Coffee' }
    ];

    const DEFAULT_CONFIG = {
        species: 'cat',
        palette: 'classic',
        accessory: 'none',
        name: 'Mochi',
        corner: 'right', // 'right' | 'left'
        pos: null, // null = snap to corner, or { x, y } in px from viewport top-left
        hidden: false,
        pats: 0,
        updatedAt: 0
    };

    const state = {
        config: { ...DEFAULT_CONFIG },
        modalOpen: false,
        bubbleText: '',
        bubbleTimer: null,
        animClass: '',
        animTimer: null,
        userKey: null,
        fbUnsub: null,
        saveTimer: null,
        initialized: false,
        authPollTimer: null,
        suppressClick: false,
        lastHoverIdx: -1,
        lastHoverAt: 0
    };

    function escapeHtml(str) {
        return String(str || '').replace(/[&<>"']/g, function (c) {
            return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
        });
    }

    function getCurrentEmail() {
        try {
            if (window.currentUser && window.currentUser.email) return String(window.currentUser.email).toLowerCase().trim();
            if (window.auth && window.auth.currentUser && window.auth.currentUser.email) return String(window.auth.currentUser.email).toLowerCase().trim();
        } catch (e) { /* ignore */ }
        return '';
    }

    function getUserKey(email) {
        if (!email) return '';
        return email.toLowerCase().replace(/[@.]/g, '_');
    }

    function todayKey() {
        const d = new Date();
        return d.getFullYear() + '-' +
            String(d.getMonth() + 1).padStart(2, '0') + '-' +
            String(d.getDate()).padStart(2, '0');
    }

    function sanitizePos(pos) {
        if (!pos || typeof pos !== 'object') return null;
        const x = Number(pos.x);
        const y = Number(pos.y);
        if (!isFinite(x) || !isFinite(y)) return null;
        return { x: Math.round(x), y: Math.round(y) };
    }

    function clampPosToViewport(pos, el) {
        const w = (el && el.offsetWidth) || 90;
        const h = (el && el.offsetHeight) || 98;
        const maxX = Math.max(8, window.innerWidth - w - 8);
        const maxY = Math.max(8, window.innerHeight - h - 8);
        return {
            x: Math.min(maxX, Math.max(8, Math.round(pos.x))),
            y: Math.min(maxY, Math.max(8, Math.round(pos.y)))
        };
    }

    function sanitizeConfig(raw) {
        const c = raw && typeof raw === 'object' ? raw : {};
        const validSpecies = SPECIES.some(s => s.id === c.species) ? c.species : DEFAULT_CONFIG.species;
        const validPalette = PALETTES[c.palette] ? c.palette : DEFAULT_CONFIG.palette;
        const validAcc = ACCESSORIES.some(a => a.id === c.accessory) ? c.accessory : DEFAULT_CONFIG.accessory;
        const specObj = SPECIES.find(s => s.id === validSpecies);
        const name = String(c.name || '').trim().slice(0, 18) || (specObj ? specObj.defaultName : 'Mochi');
        return {
            species: validSpecies,
            palette: validPalette,
            accessory: validAcc,
            name: name,
            corner: c.corner === 'left' ? 'left' : 'right',
            pos: sanitizePos(c.pos),
            hidden: !!c.hidden,
            pats: Math.max(0, parseInt(c.pats, 10) || 0),
            updatedAt: Number(c.updatedAt) || 0
        };
    }

    function loadLocal() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) state.config = sanitizeConfig(JSON.parse(raw));
        } catch (e) { /* ignore */ }
    }

    function saveLocal() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(state.config));
        } catch (e) { /* ignore */ }
    }

    function scheduleFirebaseSave() {
        state.config.updatedAt = Date.now();
        saveLocal();
        if (state.saveTimer) clearTimeout(state.saveTimer);
        state.saveTimer = setTimeout(function () {
            const key = state.userKey || getUserKey(getCurrentEmail());
            if (!key || !window.db || !window.rtdb || typeof window.rtdb.set !== 'function') return;
            try {
                window.rtdb.set(window.rtdb.ref(window.db, 'worksync/desk_pets/' + key), state.config);
            } catch (e) {
                console.warn('[DeskPet] Firebase save failed:', e);
            }
        }, 250);
    }

    function attachFirebaseForUser(email) {
        const key = getUserKey(email);
        if (!key || key === state.userKey) return;
        if (!window.db || !window.rtdb || typeof window.rtdb.onValue !== 'function') return;

        if (state.fbUnsub) {
            try { state.fbUnsub(); } catch (e) { /* ignore */ }
            state.fbUnsub = null;
        }
        state.userKey = key;

        const petRef = window.rtdb.ref(window.db, 'worksync/desk_pets/' + key);
        state.fbUnsub = window.rtdb.onValue(petRef, function (snap) {
            const val = snap.val();
            if (val && typeof val === 'object') {
                const remote = sanitizeConfig(val);
                if (remote.updatedAt >= state.config.updatedAt) {
                    state.config = remote;
                    saveLocal();
                    render();
                }
            } else {
                scheduleFirebaseSave();
            }
        });

        maybeDailyGreeting();
    }

    function maybeDailyGreeting() {
        if (state.config.hidden) return;
        const today = todayKey();
        try {
            if (localStorage.getItem(GREETED_KEY) === today) return;
            localStorage.setItem(GREETED_KEY, today);
        } catch (e) { return; }

        setTimeout(function () {
            const hour = new Date().getHours();
            const greeting = hour < 12 ? 'Good morning! Ready to crush it?' :
                hour < 17 ? 'Hey! Good afternoon!' :
                    'Evening shift! Let’s wrap strong!';
            react('clock_in', greeting);
        }, 1200);
    }

    /* ── SVG Pet Renderer ─────────────────────────────────────────────── */
    function renderAccessorySvg(accId, p) {
        if (accId === 'glasses') {
            return (
                '<g class="odp-acc-glasses" fill="rgba(255,255,255,0.22)" stroke="' + p.eye + '" stroke-width="2">' +
                '<circle cx="40" cy="48" r="8"/>' +
                '<circle cx="60" cy="48" r="8"/>' +
                '<line x1="48" y1="48" x2="52" y2="48"/>' +
                '<line x1="28" y1="46" x2="32" y2="47"/>' +
                '<line x1="68" y1="47" x2="72" y2="46"/>' +
                '</g>'
            );
        }
        if (accId === 'headphones') {
            return (
                '<g class="odp-acc-headphones">' +
                '<path d="M26 44 C26 20, 74 20, 74 44" fill="none" stroke="' + p.accent + '" stroke-width="4.5" stroke-linecap="round"/>' +
                '<rect x="20" y="40" width="9" height="16" rx="4" fill="' + p.accent + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<rect x="71" y="40" width="9" height="16" rx="4" fill="' + p.accent + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '</g>'
            );
        }
        if (accId === 'beanie') {
            return (
                '<g class="odp-acc-beanie">' +
                '<path d="M28 36 C29 19, 71 19, 72 36 Z" fill="' + p.accent + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<rect x="26" y="31" width="48" height="7" rx="3.5" fill="' + p.accent + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<circle cx="50" cy="18" r="4.5" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.2"/>' +
                '</g>'
            );
        }
        if (accId === 'coffee') {
            return (
                '<g class="odp-acc-coffee" transform="translate(72, 58)">' +
                '<path d="M6 -4 Q4 -9 6 -13" fill="none" stroke="' + p.stroke + '" stroke-width="1.5" opacity="0.6" stroke-linecap="round"/>' +
                '<path d="M12 -4 Q10 -9 12 -13" fill="none" stroke="' + p.stroke + '" stroke-width="1.5" opacity="0.6" stroke-linecap="round"/>' +
                '<rect x="2" y="0" width="16" height="15" rx="3" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.6"/>' +
                '<rect x="2" y="5" width="16" height="5" fill="' + p.accent + '"/>' +
                '<path d="M18 3 C23 3, 23 11, 18 11" fill="none" stroke="' + p.stroke + '" stroke-width="1.8"/>' +
                '</g>'
            );
        }
        return '';
    }

    function buildPetSvg(species, paletteId, accId) {
        const p = PALETTES[paletteId] || PALETTES.classic;
        const acc = renderAccessorySvg(accId, p);
        let bodySvg = '';

        if (species === 'cat') {
            bodySvg =
                '<path class="odp-tail" d="M72 72 Q92 68 88 49" fill="none" stroke="' + p.bodyShade + '" stroke-width="7" stroke-linecap="round"/>' +
                '<path d="M27 38 L25 18 L43 29 Z" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2" stroke-linejoin="round"/>' +
                '<path d="M73 38 L75 18 L57 29 Z" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2" stroke-linejoin="round"/>' +
                '<path d="M29 33 L28 23 L38 29 Z" fill="' + p.earInner + '"/>' +
                '<path d="M71 33 L72 23 L62 29 Z" fill="' + p.earInner + '"/>' +
                '<ellipse cx="50" cy="68" rx="22" ry="15" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="50" cy="70" rx="12" ry="9" fill="' + p.belly + '"/>' +
                '<circle cx="50" cy="48" r="23" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="34" cy="54" rx="4.5" ry="2.8" fill="' + p.earInner + '" opacity="0.8"/>' +
                '<ellipse cx="66" cy="54" rx="4.5" ry="2.8" fill="' + p.earInner + '" opacity="0.8"/>' +
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="47" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="60" cy="47" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="41.2" cy="45.8" r="1.2" fill="#fff"/>' +
                '<circle cx="61.2" cy="45.8" r="1.2" fill="#fff"/>' +
                '</g>' +
                '<path d="M48 53 L52 53 L50 56 Z" fill="' + p.accent + '"/>' +
                '<path d="M45 57 Q48 60 50 57 Q52 60 55 57" fill="none" stroke="' + p.stroke + '" stroke-width="1.6" stroke-linecap="round"/>' +
                '<line x1="22" y1="51" x2="31" y2="52" stroke="' + p.stroke + '" stroke-width="1.3" stroke-linecap="round"/>' +
                '<line x1="23" y1="56" x2="31" y2="55" stroke="' + p.stroke + '" stroke-width="1.3" stroke-linecap="round"/>' +
                '<line x1="69" y1="52" x2="78" y2="51" stroke="' + p.stroke + '" stroke-width="1.3" stroke-linecap="round"/>' +
                '<line x1="69" y1="55" x2="77" y2="56" stroke="' + p.stroke + '" stroke-width="1.3" stroke-linecap="round"/>' +
                '<ellipse cx="40" cy="80" rx="5.5" ry="3.8" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<ellipse cx="60" cy="80" rx="5.5" ry="3.8" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.5"/>';
        } else if (species === 'shiba') {
            bodySvg =
                '<path class="odp-tail" d="M70 71 C86 70 86 52 75 54" fill="none" stroke="' + p.body + '" stroke-width="8" stroke-linecap="round"/>' +
                '<path class="odp-tail" d="M70 71 C86 70 86 52 75 54" fill="none" stroke="' + p.stroke + '" stroke-width="1.6" stroke-linecap="round"/>' +
                '<path d="M26 39 L24 20 L42 30 Z" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2" stroke-linejoin="round"/>' +
                '<path d="M74 39 L76 20 L58 30 Z" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2" stroke-linejoin="round"/>' +
                '<path d="M29 34 L28 24 L38 30 Z" fill="' + p.belly + '"/>' +
                '<path d="M71 34 L72 24 L62 30 Z" fill="' + p.belly + '"/>' +
                '<ellipse cx="50" cy="69" rx="23" ry="15" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="50" cy="72" rx="14" ry="10" fill="' + p.belly + '"/>' +
                '<ellipse cx="50" cy="48" rx="25" ry="21" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<path d="M27 50 Q38 45 50 51 Q62 45 73 50 Q71 67 50 67 Q29 67 27 50 Z" fill="' + p.belly + '"/>' +
                '<ellipse cx="40" cy="40" rx="3" ry="2" fill="' + p.belly + '"/>' +
                '<ellipse cx="60" cy="40" rx="3" ry="2" fill="' + p.belly + '"/>' +
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="47" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="60" cy="47" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="41.2" cy="45.8" r="1.2" fill="#fff"/>' +
                '<circle cx="61.2" cy="45.8" r="1.2" fill="#fff"/>' +
                '</g>' +
                '<ellipse cx="50" cy="54" rx="4" ry="2.8" fill="' + p.eye + '"/>' +
                '<path d="M44 58 Q50 63 56 58" fill="none" stroke="' + p.stroke + '" stroke-width="1.6" stroke-linecap="round"/>' +
                '<path d="M48 60 Q50 65 52 60" fill="' + p.accent + '"/>' +
                '<rect x="34" y="64" width="32" height="5" rx="2.5" fill="' + p.accent + '"/>' +
                '<circle cx="50" cy="70" r="3" fill="#fde047" stroke="' + p.stroke + '" stroke-width="1"/>' +
                '<ellipse cx="40" cy="80" rx="5.5" ry="3.8" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<ellipse cx="60" cy="80" rx="5.5" ry="3.8" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.5"/>';
        } else if (species === 'panda') {
            bodySvg =
                '<path class="odp-tail" d="M70 72 Q92 66 86 44" fill="none" stroke="' + p.body + '" stroke-width="9" stroke-linecap="round"/>' +
                '<path class="odp-tail" d="M79 62 Q86 58 88 53" fill="none" stroke="' + p.bodyShade + '" stroke-width="3.5" stroke-linecap="round"/>' +
                '<circle cx="30" cy="30" r="10" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<circle cx="70" cy="30" r="10" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<circle cx="30" cy="30" r="5.5" fill="' + p.belly + '"/>' +
                '<circle cx="70" cy="30" r="5.5" fill="' + p.belly + '"/>' +
                '<ellipse cx="50" cy="69" rx="22" ry="15" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="50" cy="70" rx="11" ry="8" fill="' + p.belly + '"/>' +
                '<ellipse cx="50" cy="48" rx="24" ry="20" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="33" cy="54" rx="7" ry="5" fill="' + p.belly + '"/>' +
                '<ellipse cx="67" cy="54" rx="7" ry="5" fill="' + p.belly + '"/>' +
                '<ellipse cx="50" cy="56" rx="9" ry="6" fill="' + p.belly + '"/>' +
                '<ellipse cx="40" cy="47" rx="5.5" ry="4.5" fill="' + p.bodyShade + '" opacity="0.5"/>' +
                '<ellipse cx="60" cy="47" rx="5.5" ry="4.5" fill="' + p.bodyShade + '" opacity="0.5"/>' +
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="47" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="60" cy="47" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="41.2" cy="45.8" r="1.2" fill="#fff"/>' +
                '<circle cx="61.2" cy="45.8" r="1.2" fill="#fff"/>' +
                '</g>' +
                '<ellipse cx="50" cy="53.5" rx="3.4" ry="2.4" fill="' + p.eye + '"/>' +
                '<path d="M46 57.5 Q50 61 54 57.5" fill="none" stroke="' + p.stroke + '" stroke-width="1.5" stroke-linecap="round"/>' +
                '<ellipse cx="40" cy="80" rx="5.5" ry="3.8" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<ellipse cx="60" cy="80" rx="5.5" ry="3.8" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="1.5"/>';
        } else if (species === 'bunny') {
            bodySvg =
                // Cotton tail
                '<circle class="odp-tail" cx="72" cy="74" r="7.5" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.8"/>' +
                // Tall ears
                '<ellipse cx="38" cy="21" rx="7" ry="18" transform="rotate(-10 38 21)" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="62" cy="21" rx="7" ry="18" transform="rotate(10 62 21)" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="38" cy="22" rx="3.5" ry="12" transform="rotate(-10 38 22)" fill="' + p.earInner + '"/>' +
                '<ellipse cx="62" cy="22" rx="3.5" ry="12" transform="rotate(10 62 22)" fill="' + p.earInner + '"/>' +
                // Body
                '<ellipse cx="50" cy="69" rx="22" ry="15" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="50" cy="71" rx="12" ry="9" fill="' + p.belly + '"/>' +
                // Head
                '<ellipse cx="50" cy="49" rx="23" ry="20" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="33" cy="54" rx="4.5" ry="2.8" fill="' + p.earInner + '" opacity="0.85"/>' +
                '<ellipse cx="67" cy="54" rx="4.5" ry="2.8" fill="' + p.earInner + '" opacity="0.85"/>' +
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="47" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="60" cy="47" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="41.2" cy="45.8" r="1.2" fill="#fff"/>' +
                '<circle cx="61.2" cy="45.8" r="1.2" fill="#fff"/>' +
                '</g>' +
                '<path d="M47.5 53.5 L52.5 53.5 L50 56.5 Z" fill="' + p.accent + '"/>' +
                '<path d="M46 58 Q48 61 50 58 Q52 61 54 58" fill="none" stroke="' + p.stroke + '" stroke-width="1.5" stroke-linecap="round"/>' +
                '<ellipse cx="40" cy="80" rx="6.5" ry="3.8" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<ellipse cx="60" cy="80" rx="6.5" ry="3.8" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.5"/>';
        } else if (species === 'owl') {
            bodySvg =
                // Ear tufts
                '<path d="M29 33 L24 19 L40 27 Z" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="1.8" stroke-linejoin="round"/>' +
                '<path d="M71 33 L76 19 L60 27 Z" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="1.8" stroke-linejoin="round"/>' +
                // Wings
                '<ellipse cx="26" cy="60" rx="8" ry="15" transform="rotate(14 26 60)" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="1.8"/>' +
                '<ellipse cx="74" cy="60" rx="8" ry="15" transform="rotate(-14 74 60)" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="1.8"/>' +
                // Body/Head oval
                '<ellipse cx="50" cy="54" rx="25" ry="27" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                // Belly feathers
                '<ellipse cx="50" cy="66" rx="16" ry="13" fill="' + p.belly + '"/>' +
                '<path d="M42 63 Q45 66 48 63 M52 63 Q55 66 58 63 M47 70 Q50 73 53 70" fill="none" stroke="' + p.bodyShade + '" stroke-width="1.4" stroke-linecap="round"/>' +
                // Eye rings
                '<circle cx="40" cy="45" r="10.5" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<circle cx="60" cy="45" r="10.5" fill="' + p.belly + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="45" r="4.5" fill="' + p.eye + '"/>' +
                '<circle cx="60" cy="45" r="4.5" fill="' + p.eye + '"/>' +
                '<circle cx="41.5" cy="43.5" r="1.5" fill="#fff"/>' +
                '<circle cx="61.5" cy="43.5" r="1.5" fill="#fff"/>' +
                '</g>' +
                // Beak
                '<path d="M46 51 L54 51 L50 58 Z" fill="' + p.accent + '" stroke="' + p.stroke + '" stroke-width="1.3" stroke-linejoin="round"/>' +
                // Feet
                '<path d="M39 81 L43 79 L46 82 M54 82 L57 79 L61 81" fill="none" stroke="' + p.accent + '" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>';
        } else if (species === 'frog') {
            bodySvg =
                // Top eye bumps
                '<circle cx="35" cy="30" r="10.5" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<circle cx="65" cy="30" r="10.5" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<circle cx="35" cy="30" r="6" fill="' + p.belly + '"/>' +
                '<circle cx="65" cy="30" r="6" fill="' + p.belly + '"/>' +
                // Round chubby body
                '<ellipse cx="50" cy="58" rx="30" ry="23" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<ellipse cx="50" cy="65" rx="20" ry="13" fill="' + p.belly + '"/>' +
                // Cheeks
                '<ellipse cx="30" cy="54" rx="5.5" ry="3.2" fill="' + p.accent + '" opacity="0.55"/>' +
                '<ellipse cx="70" cy="54" rx="5.5" ry="3.2" fill="' + p.accent + '" opacity="0.55"/>' +
                // Eyes on top
                '<g class="odp-eyes">' +
                '<circle cx="35" cy="30" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="65" cy="30" r="3.4" fill="' + p.eye + '"/>' +
                '<circle cx="36.2" cy="28.8" r="1.2" fill="#fff"/>' +
                '<circle cx="66.2" cy="28.8" r="1.2" fill="#fff"/>' +
                '</g>' +
                // Wide happy smile
                '<path d="M39 51 Q50 58 61 51" fill="none" stroke="' + p.stroke + '" stroke-width="2" stroke-linecap="round"/>' +
                // Little feet
                '<ellipse cx="35" cy="80" rx="8" ry="3.8" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<ellipse cx="65" cy="80" rx="8" ry="3.8" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="1.5"/>';
        } else if (species === 'slime') {
            bodySvg =
                // Squishy jelly dome
                '<path d="M18 68 C18 32, 34 22, 50 22 C66 22, 82 32, 82 68 C82 78, 70 82, 50 82 C30 82, 18 78, 18 68 Z" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2" opacity="0.94"/>' +
                // Inner jelly belly gradient feel
                '<ellipse cx="50" cy="70" rx="22" ry="9" fill="' + p.belly + '" opacity="0.45"/>' +
                // Glossy shine
                '<ellipse cx="34" cy="39" rx="6" ry="3.2" transform="rotate(-32 34 39)" fill="#ffffff" opacity="0.72"/>' +
                '<circle cx="29" cy="48" r="2.2" fill="#ffffff" opacity="0.6"/>' +
                // Cute cheeks
                '<ellipse cx="33" cy="59" rx="4.5" ry="2.6" fill="' + p.accent + '" opacity="0.5"/>' +
                '<ellipse cx="67" cy="59" rx="4.5" ry="2.6" fill="' + p.accent + '" opacity="0.5"/>' +
                // Eyes
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="52" r="3.8" fill="' + p.eye + '"/>' +
                '<circle cx="60" cy="52" r="3.8" fill="' + p.eye + '"/>' +
                '<circle cx="41.4" cy="50.6" r="1.4" fill="#fff"/>' +
                '<circle cx="61.4" cy="50.6" r="1.4" fill="#fff"/>' +
                '</g>' +
                '<path d="M45 60 Q50 64 55 60" fill="none" stroke="' + p.stroke + '" stroke-width="1.8" stroke-linecap="round"/>';
        } else if (species === 'iron') {
            bodySvg =
                // Sculpted armor torso with rounded pauldrons
                '<path d="M32 63 C31 74, 34 80, 42 81 L58 81 C66 80, 69 74, 68 63 C64 59, 36 59, 32 63 Z" fill="#b91c1c" stroke="#7f1d1d" stroke-width="1.8"/>' +
                '<path d="M39 63 L61 63 L59 77 L41 77 Z" fill="#dc2626" opacity="0.7"/>' +
                '<ellipse cx="30" cy="67" rx="6.5" ry="7.5" transform="rotate(14 30 67)" fill="#f59e0b" stroke="#92400e" stroke-width="1.5"/>' +
                '<ellipse cx="70" cy="67" rx="6.5" ry="7.5" transform="rotate(-14 70 67)" fill="#f59e0b" stroke="#92400e" stroke-width="1.5"/>' +
                // Glowing triangular/round arc reactor
                '<circle cx="50" cy="70.5" r="5.2" fill="#0f172a" stroke="#fbbf24" stroke-width="1.6"/>' +
                '<circle class="odp-antenna-dot" cx="50" cy="70.5" r="3.2" fill="#67e8f9"/>' +
                '<circle cx="49" cy="69.4" r="1.1" fill="#ecfeff"/>' +
                // Organic sculpted helmet (sleeker jawline)
                '<path d="M27 42 C27 25, 36 18, 50 18 C64 18, 73 25, 73 42 C73 53, 66 63, 56 65 L44 65 C34 63, 27 53, 27 42 Z" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.8"/>' +
                // Subtle helmet crown highlight
                '<path d="M36 24 C42 20, 58 20, 64 24" fill="none" stroke="#fca5a5" stroke-width="2" stroke-linecap="round" opacity="0.65"/>' +
                // Ear panels
                '<rect x="24" y="40" width="4.5" height="12" rx="2.2" fill="#fbbf24" stroke="#92400e" stroke-width="1.2"/>' +
                '<rect x="71.5" y="40" width="4.5" height="12" rx="2.2" fill="#fbbf24" stroke="#92400e" stroke-width="1.2"/>' +
                // Contoured gold faceplate
                '<path d="M34 31 C38 29, 43 31, 45 36 L55 36 C57 31, 62 29, 66 31 C68 38, 69 49, 66 56 C63 62, 57 65, 50 65 C43 65, 37 62, 34 56 C31 49, 32 38, 34 31 Z" fill="#fbbf24" stroke="#92400e" stroke-width="1.6"/>' +
                '<path d="M37 33 C40 32, 42 34, 44 37" fill="none" stroke="#fef3c7" stroke-width="1.8" stroke-linecap="round" opacity="0.75"/>' +
                // Soft visor recess shading
                '<path d="M33 44 L47 45 L45 50 L34 49 Z" fill="#92400e" opacity="0.25"/>' +
                '<path d="M67 44 L53 45 L55 50 L66 49 Z" fill="#92400e" opacity="0.25"/>' +
                // Glowing slanted visor eyes
                '<g class="odp-eyes">' +
                '<path d="M34.5 44 L45.5 45.2 L44.2 49.4 L35.2 48.2 Z" fill="#ecfeff" stroke="#06b6d4" stroke-width="1.3" stroke-linejoin="round"/>' +
                '<path d="M65.5 44 L54.5 45.2 L55.8 49.4 L64.8 48.2 Z" fill="#ecfeff" stroke="#06b6d4" stroke-width="1.3" stroke-linejoin="round"/>' +
                '</g>' +
                // Clean jaw seam
                '<path d="M40 57 L45 59 L55 59 L60 57" fill="none" stroke="#92400e" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' +
                // Boots
                '<ellipse cx="41" cy="81.5" rx="6" ry="3.4" fill="#b91c1c" stroke="#7f1d1d" stroke-width="1.4"/>' +
                '<ellipse cx="59" cy="81.5" rx="6" ry="3.4" fill="#b91c1c" stroke="#7f1d1d" stroke-width="1.4"/>';
        } else if (species === 'spidey') {
            bodySvg =
                // Natural crouched torso & arms
                '<path d="M33 63 C30 72, 33 80, 42 81 L58 81 C67 80, 70 72, 67 63 C62 59, 38 59, 33 63 Z" fill="#1d4ed8" stroke="#1e3a8a" stroke-width="1.8"/>' +
                '<path d="M40 61 C44 63, 56 63, 60 61 L56 80 L44 80 Z" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.3"/>' +
                // Tiny chest spider emblem
                '<circle cx="50" cy="69.5" r="2.2" fill="#0f172a"/>' +
                '<path d="M48 68.5 L45 66 M48 70 L45 72 M52 68.5 L55 66 M52 70 L55 72" stroke="#0f172a" stroke-width="1.1" stroke-linecap="round"/>' +
                // Sculpted red shoulders / arms
                '<path d="M33 64 Q26 68 29 76" fill="none" stroke="#dc2626" stroke-width="6.5" stroke-linecap="round"/>' +
                '<path d="M67 64 Q74 68 71 76" fill="none" stroke="#dc2626" stroke-width="6.5" stroke-linecap="round"/>' +
                // Soft egg-shaped natural mask head
                '<path d="M27 42 C27 25, 36 18, 50 18 C64 18, 73 25, 73 42 C73 55, 62 65, 50 65 C38 65, 27 55, 27 42 Z" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.8"/>' +
                // Soft top sheen
                '<ellipse cx="42" cy="26" rx="9" ry="4" transform="rotate(-14 42 26)" fill="#fca5a5" opacity="0.38"/>' +
                // Subtle curved webbing
                '<path d="M50 19 L50 64 M28 42 Q50 46 72 42 M33 26 Q48 44 65 60 M67 26 Q52 44 35 60" stroke="#7f1d1d" stroke-width="0.9" opacity="0.36" fill="none"/>' +
                '<ellipse cx="50" cy="43" rx="15" ry="13" fill="none" stroke="#7f1d1d" stroke-width="0.75" opacity="0.28"/>' +
                // Iconic tapered expressive white lenses
                '<g class="odp-eyes">' +
                '<path d="M31.5 38 C36 36, 43 40, 46.5 47.5 C40 53, 33 50.5, 31.5 44.5 Z" fill="#f8fafc" stroke="#0f172a" stroke-width="2.3" stroke-linejoin="round"/>' +
                '<path d="M68.5 38 C64 36, 57 40, 53.5 47.5 C60 53, 67 50.5, 68.5 44.5 Z" fill="#f8fafc" stroke="#0f172a" stroke-width="2.3" stroke-linejoin="round"/>' +
                '</g>' +
                // Boots
                '<ellipse cx="41" cy="81.5" rx="6" ry="3.4" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.4"/>' +
                '<ellipse cx="59" cy="81.5" rx="6" ry="3.4" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.4"/>';
        } else if (species === 'cap') {
            bodySvg =
                // Natural navy tactical suit torso
                '<path d="M32 63 C30 72, 33 80, 42 81 L58 81 C67 80, 70 72, 68 63 C63 59, 37 59, 32 63 Z" fill="#1e40af" stroke="#1e3a8a" stroke-width="1.8"/>' +
                // Red/white abdominal stripes
                '<path d="M39 70 L61 70 L60 76 L40 76 Z" fill="#f8fafc"/>' +
                '<path d="M39 70 L45 70 L45 76 L40 76 Z M55 70 L61 70 L60 76 L55 76 Z" fill="#dc2626"/>' +
                // Chest star
                '<polygon points="50,62 51.3,65 54.5,65 52,66.8 53,69.8 50,68 47,69.8 48,66.8 45.5,65 48.7,65" fill="#f8fafc"/>' +
                // Leather utility belt
                '<rect x="33" y="75.5" width="34" height="3.8" rx="1.9" fill="#78350f" stroke="#451a03" stroke-width="0.9"/>' +
                '<rect x="47" y="75" width="6" height="4.8" rx="1" fill="#d97706"/>' +
                // Left arm
                '<path d="M33 64 Q26 69 29 76" fill="none" stroke="#1e40af" stroke-width="6.5" stroke-linecap="round"/>' +
                // Soft ears & natural face shape
                '<circle cx="28.5" cy="48" r="3.6" fill="#fde68a" stroke="#b45309" stroke-width="1.2"/>' +
                '<circle cx="71.5" cy="48" r="3.6" fill="#fde68a" stroke="#b45309" stroke-width="1.2"/>' +
                '<path d="M29 44 C29 27, 37 20, 50 20 C63 20, 71 27, 71 44 C71 55, 62 64, 50 64 C38 64, 29 55, 29 44 Z" fill="#fde68a" stroke="#b45309" stroke-width="1.5"/>' +
                // Contoured helmet with cheek guards
                '<path d="M28 45 C27 25, 37 18, 50 18 C63 18, 73 25, 72 45 L68 50 L65 45 L64 41 C60 39, 40 39, 36 41 L35 45 L32 50 Z" fill="#1d4ed8" stroke="#1e3a8a" stroke-width="1.8" stroke-linejoin="round"/>' +
                // Helmet brow sheen
                '<path d="M36 24 C42 20, 58 20, 64 24" fill="none" stroke="#93c5fd" stroke-width="1.8" stroke-linecap="round" opacity="0.6"/>' +
                // Crisp forehead A
                '<text x="50" y="34" text-anchor="middle" font-size="12.5" font-weight="900" fill="#f8fafc" font-family="system-ui,sans-serif">A</text>' +
                // Delicate wing emblems
                '<path d="M28 36 L19 30 L24 38 L21 40 L27 41 Z" fill="#f8fafc" stroke="#1e3a8a" stroke-width="1"/>' +
                '<path d="M72 36 L81 30 L76 38 L79 40 L73 41 Z" fill="#f8fafc" stroke="#1e3a8a" stroke-width="1"/>' +
                // Warm cheeks
                '<ellipse cx="35" cy="52" rx="4" ry="2.2" fill="#fca5a5" opacity="0.5"/>' +
                '<ellipse cx="65" cy="52" rx="4" ry="2.2" fill="#fca5a5" opacity="0.5"/>' +
                // Friendly natural eyes
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="48" r="3.4" fill="#0f172a"/>' +
                '<circle cx="60" cy="48" r="3.4" fill="#0f172a"/>' +
                '<circle cx="41.2" cy="46.8" r="1.2" fill="#fff"/>' +
                '<circle cx="61.2" cy="46.8" r="1.2" fill="#fff"/>' +
                '</g>' +
                // Chinstrap & determined warm smile
                '<path d="M44 56 Q50 60 56 56" fill="none" stroke="#92400e" stroke-width="1.6" stroke-linecap="round"/>' +
                // Detailed metallic round shield
                '<g transform="translate(73, 66)">' +
                '<circle cx="0" cy="0" r="14.5" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.5"/>' +
                '<circle cx="0" cy="0" r="10.6" fill="#f8fafc"/>' +
                '<circle cx="0" cy="0" r="7.1" fill="#dc2626"/>' +
                '<circle cx="0" cy="0" r="4.1" fill="#1d4ed8"/>' +
                '<polygon points="0,-3.4 1,-1 3.5,-1 1.4,0.6 2.2,3.1 0,1.5 -2.2,3.1 -1.4,0.6 -3.5,-1 -1,-1" fill="#ffffff"/>' +
                '<path d="M-8 -8 A 12 12 0 0 1 6 -10" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" opacity="0.55"/>' +
                '</g>' +
                // Boots
                '<ellipse cx="41" cy="81.5" rx="6" ry="3.4" fill="#991b1b" stroke="#7f1d1d" stroke-width="1.3"/>' +
                '<ellipse cx="59" cy="81.5" rx="6" ry="3.4" fill="#991b1b" stroke="#7f1d1d" stroke-width="1.3"/>';
        } else if (species === 'groot') {
            bodySvg =
                // Tapered organic wooden sapling torso
                '<path d="M39 62 C36 69, 36 78, 41 81 L59 81 C64 78, 64 69, 61 62 Z" fill="#a16207" stroke="#713f12" stroke-width="1.8"/>' +
                // Subtle moss shoulder patch
                '<path d="M36 64 Q41 60 46 64 Q42 68 36 64 Z" fill="#22c55e" opacity="0.85"/>' +
                // Organic curved bark lines
                '<path d="M44 65 Q43 72 45 78 M56 64 Q57 71 54 78" stroke="#713f12" stroke-width="1.2" opacity="0.45" stroke-linecap="round" fill="none"/>' +
                // Little waving twig arms
                '<path d="M38 66 Q29 63 25 57" stroke="#92400e" stroke-width="4.8" stroke-linecap="round" fill="none"/>' +
                '<path d="M62 66 Q71 63 75 58" stroke="#92400e" stroke-width="4.8" stroke-linecap="round" fill="none"/>' +
                // Sprout leaves on top with vein lines
                '<path d="M49 23 C45 12, 36 12, 35 19 C38 25, 45 25, 49 23 Z" fill="#22c55e" stroke="#15803d" stroke-width="1.2"/>' +
                '<path d="M51 22 C56 10, 66 11, 65 18 C62 25, 55 25, 51 22 Z" fill="#4ade80" stroke="#15803d" stroke-width="1.2"/>' +
                // Sculpted organic wood-bark crown head
                '<path d="M31 53 C28 43, 27 32, 29 24 C32 23, 34 27, 36 27 C38 23, 40 19, 43 20 C45 22, 47 26, 49 25 C51 21, 54 18, 57 19 C59 22, 61 27, 63 26 C66 24, 68 21, 70 23 C73 30, 72 43, 69 53 C66 61, 58 65, 50 65 C42 65, 34 61, 31 53 Z" fill="#b45309" stroke="#713f12" stroke-width="1.8" stroke-linejoin="round"/>' +
                // Soft wood highlight + vertical bark grain
                '<path d="M36 31 Q37 42 35 50 M49 28 Q50 35 49 41 M63 31 Q62 41 64 51" stroke="#713f12" stroke-width="1.2" opacity="0.42" stroke-linecap="round" fill="none"/>' +
                '<path d="M40 25 Q46 27 52 25" stroke="#fcd34d" stroke-width="1.2" opacity="0.32" stroke-linecap="round" fill="none"/>' +
                // Tiny sprouting cheek leaf
                '<path d="M68 46 Q75 41 76 48 Q70 51 68 46 Z" fill="#22c55e" stroke="#15803d" stroke-width="1"/>' +
                // Big warm soulful dark eyes
                '<g class="odp-eyes">' +
                '<circle cx="40.5" cy="48.5" r="5.2" fill="#1c1917"/>' +
                '<circle cx="59.5" cy="48.5" r="5.2" fill="#1c1917"/>' +
                '<circle cx="42.2" cy="46.6" r="1.7" fill="#fff"/>' +
                '<circle cx="61.2" cy="46.6" r="1.7" fill="#fff"/>' +
                '<circle cx="39" cy="50.4" r="0.8" fill="#fff" opacity="0.6"/>' +
                '<circle cx="58" cy="50.4" r="0.8" fill="#fff" opacity="0.6"/>' +
                '</g>' +
                // Sweet gentle smile
                '<path d="M46 57.5 Q50 60.5 54 57.5" fill="none" stroke="#451a03" stroke-width="1.6" stroke-linecap="round"/>' +
                // Cute root-feet
                '<ellipse cx="42" cy="81.5" rx="5.5" ry="3.2" fill="#854d0e" stroke="#713f12" stroke-width="1.3"/>' +
                '<ellipse cx="58" cy="81.5" rx="5.5" ry="3.2" fill="#854d0e" stroke="#713f12" stroke-width="1.3"/>';
        } else if (species === 'thor') {
            bodySvg =
                // Natural draping crimson cape
                '<path d="M31 58 C24 68, 20 77, 19 82 Q50 85 81 82 C80 77, 76 68, 69 58 Z" fill="#dc2626" stroke="#7f1d1d" stroke-width="1.6" stroke-linejoin="round"/>' +
                '<path d="M32 62 Q27 72 25 80 M68 62 Q73 72 75 80" stroke="#991b1b" stroke-width="1.4" opacity="0.45" stroke-linecap="round" fill="none"/>' +
                // Sculpted Asgardian armor torso
                '<path d="M33 63 C31 72, 34 80, 42 81 L58 81 C66 80, 69 72, 67 63 C62 59, 38 59, 33 63 Z" fill="#334155" stroke="#0f172a" stroke-width="1.8"/>' +
                // Metallic armor discs connected to cape
                '<circle cx="41" cy="66" r="3.4" fill="#cbd5e1" stroke="#475569" stroke-width="1"/>' +
                '<circle cx="59" cy="66" r="3.4" fill="#cbd5e1" stroke="#475569" stroke-width="1"/>' +
                '<circle cx="42" cy="74" r="2.7" fill="#cbd5e1" stroke="#475569" stroke-width="1"/>' +
                '<circle cx="58" cy="74" r="2.7" fill="#cbd5e1" stroke="#475569" stroke-width="1"/>' +
                // Flowing golden hair locks
                '<path d="M29 41 C24 50, 24 60, 29 66 Q33 62 34 54 Z" fill="#f59e0b" stroke="#92400e" stroke-width="1.3"/>' +
                '<path d="M71 41 C76 50, 76 60, 71 66 Q67 62 66 54 Z" fill="#f59e0b" stroke="#92400e" stroke-width="1.3"/>' +
                // Soft ears & natural face
                '<path d="M29 44 C29 27, 37 20, 50 20 C63 20, 71 27, 71 44 C71 55, 62 64, 50 64 C38 64, 29 55, 29 44 Z" fill="#fde68a" stroke="#b45309" stroke-width="1.5"/>' +
                // Refined silver winged helmet
                '<path d="M27 42 C26 22, 37 16, 50 16 C63 16, 74 22, 73 42 Z" fill="#cbd5e1" stroke="#475569" stroke-width="1.8"/>' +
                '<path d="M35 22 C41 19, 59 19, 65 22" fill="none" stroke="#f8fafc" stroke-width="2" stroke-linecap="round" opacity="0.75"/>' +
                '<rect x="26.5" y="38.5" width="47" height="4.8" rx="2.4" fill="#94a3b8" stroke="#475569" stroke-width="1.2"/>' +
                // Feathered sculpted wings
                '<path d="M27 37 C19 32, 14 25, 13 21 C18 23, 24 27, 27 33 Z" fill="#f8fafc" stroke="#64748b" stroke-width="1.3" stroke-linejoin="round"/>' +
                '<path d="M26 39 C20 36, 16 32, 15 29 C20 30, 24 33, 27 37 Z" fill="#e2e8f0" stroke="#64748b" stroke-width="1.1" stroke-linejoin="round"/>' +
                '<path d="M73 37 C81 32, 86 25, 87 21 C82 23, 76 27, 73 33 Z" fill="#f8fafc" stroke="#64748b" stroke-width="1.3" stroke-linejoin="round"/>' +
                '<path d="M74 39 C80 36, 84 32, 85 29 C80 30, 76 33, 73 37 Z" fill="#e2e8f0" stroke="#64748b" stroke-width="1.1" stroke-linejoin="round"/>' +
                // Friendly bold eyebrows
                '<path d="M35 44.5 Q40 43 44 44.5" stroke="#b45309" stroke-width="1.6" stroke-linecap="round" fill="none"/>' +
                '<path d="M56 44.5 Q60 43 65 44.5" stroke="#b45309" stroke-width="1.6" stroke-linecap="round" fill="none"/>' +
                // Bright sky-blue eyes
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="48.5" r="3.4" fill="#0284c7"/>' +
                '<circle cx="60" cy="48.5" r="3.4" fill="#0284c7"/>' +
                '<circle cx="41.2" cy="47.2" r="1.2" fill="#fff"/>' +
                '<circle cx="61.2" cy="47.2" r="1.2" fill="#fff"/>' +
                '</g>' +
                // Subtle golden stubble/beard hint & warm grin
                '<path d="M40 57 Q50 63 60 57" fill="none" stroke="#d97706" stroke-width="2.2" stroke-linecap="round" opacity="0.28"/>' +
                '<path d="M44.5 56 Q50 60 55.5 56" fill="none" stroke="#92400e" stroke-width="1.6" stroke-linecap="round"/>' +
                // Sculpted Mjolnir hammer with leather strap
                '<g transform="translate(76, 61) rotate(-18)">' +
                '<rect x="-2" y="2" width="4" height="15" rx="1.5" fill="#78350f" stroke="#451a03" stroke-width="1"/>' +
                '<path d="M-2 17 Q0 21 3 18" stroke="#92400e" stroke-width="1.3" fill="none"/>' +
                '<rect x="-9" y="-6.5" width="18" height="10.5" rx="2.4" fill="#94a3b8" stroke="#334155" stroke-width="1.4"/>' +
                '<line x1="-6" y1="-3.5" x2="6" y2="-3.5" stroke="#f1f5f9" stroke-width="1.3" stroke-linecap="round"/>' +
                '</g>' +
                // Boots
                '<ellipse cx="41" cy="81.5" rx="6" ry="3.4" fill="#475569" stroke="#0f172a" stroke-width="1.3"/>' +
                '<ellipse cx="59" cy="81.5" rx="6" ry="3.4" fill="#475569" stroke="#0f172a" stroke-width="1.3"/>';
        } else if (species === 'loki') {
            bodySvg =
                // Flowing emerald cape
                '<path d="M31 58 C24 68, 21 77, 20 82 Q50 85 80 82 C79 77, 76 68, 69 58 Z" fill="#15803d" stroke="#14532d" stroke-width="1.6" stroke-linejoin="round"/>' +
                // Tailored emerald & gold tunic
                '<path d="M33 63 C31 72, 34 80, 42 81 L58 81 C66 80, 69 72, 67 63 C62 59, 38 59, 33 63 Z" fill="#166534" stroke="#14532d" stroke-width="1.8"/>' +
                '<path d="M39 62 L50 75 L61 62" fill="none" stroke="#facc15" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' +
                '<circle cx="50" cy="73.5" r="2.6" fill="#facc15" stroke="#854d0e" stroke-width="0.9"/>' +
                // Flowing dark slicked hair
                '<path d="M29 41 C25 50, 26 59, 31 64 Q34 60 35 53 Z" fill="#1e293b"/>' +
                '<path d="M71 41 C75 50, 74 59, 69 64 Q66 60 65 53 Z" fill="#1e293b"/>' +
                // Natural face
                '<path d="M29.5 44 C29.5 27, 37.5 20.5, 50 20.5 C62.5 20.5, 70.5 27, 70.5 44 C70.5 55, 61.5 64, 50 64 C38.5 64, 29.5 55, 29.5 44 Z" fill="#fef3c7" stroke="#b45309" stroke-width="1.4"/>' +
                // Sculpted golden crown/circlet
                '<path d="M28.5 41 C28 24, 38 19, 50 19 C62 19, 72 24, 71.5 41 L67 41 L62 34.5 L50 38.5 L38 34.5 L33 41 Z" fill="#eab308" stroke="#854d0e" stroke-width="1.7" stroke-linejoin="round"/>' +
                '<path d="M36 25 C42 22, 58 22, 64 25" fill="none" stroke="#fef08a" stroke-width="1.8" stroke-linecap="round" opacity="0.7"/>' +
                // Sweeping sculpted golden horns
                '<path d="M35 31 C22 25, 19 12, 29 5 C25 13, 30 22, 42 28.5 Z" fill="#facc15" stroke="#854d0e" stroke-width="1.5" stroke-linejoin="round"/>' +
                '<path d="M65 31 C78 25, 81 12, 71 5 C75 13, 70 22, 58 28.5 Z" fill="#facc15" stroke="#854d0e" stroke-width="1.5" stroke-linejoin="round"/>' +
                // Sly raised eyebrows
                '<path d="M35 44 Q40 42.5 44.5 44" stroke="#1e293b" stroke-width="1.5" stroke-linecap="round" fill="none"/>' +
                '<path d="M55.5 43.5 Q60 41.5 65 44" stroke="#1e293b" stroke-width="1.5" stroke-linecap="round" fill="none"/>' +
                // Mischievous emerald eyes
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="48.5" r="3.3" fill="#15803d"/>' +
                '<circle cx="60" cy="48.5" r="3.3" fill="#15803d"/>' +
                '<circle cx="41.2" cy="47.2" r="1.2" fill="#fff"/>' +
                '<circle cx="61.2" cy="47.2" r="1.2" fill="#fff"/>' +
                '</g>' +
                // Playful sly smirk
                '<path d="M44 56 Q52 60.5 57.5 53.5" fill="none" stroke="#451a03" stroke-width="1.6" stroke-linecap="round"/>' +
                // Golden scepter with glowing gem
                '<line x1="76.5" y1="53" x2="74" y2="80" stroke="#eab308" stroke-width="2.6" stroke-linecap="round"/>' +
                '<path d="M72 48 L76.5 43 L81 48 L76.5 55 Z" fill="#facc15" stroke="#854d0e" stroke-width="1"/>' +
                '<circle class="odp-antenna-dot" cx="76.5" cy="49.5" r="3" fill="#38bdf8" stroke="#0369a1" stroke-width="1.1"/>' +
                // Boots
                '<ellipse cx="41" cy="81.5" rx="6" ry="3.4" fill="#14532d" stroke="#052e16" stroke-width="1.3"/>' +
                '<ellipse cx="59" cy="81.5" rx="6" ry="3.4" fill="#14532d" stroke="#052e16" stroke-width="1.3"/>';
        } else if (species === 'hulk') {
            bodySvg =
                // Broad friendly muscular torso
                '<path d="M25 66 C25 57, 35 56, 50 56 C65 56, 75 57, 75 66 C75 75, 70 81, 61 81 L39 81 C30 81, 25 75, 25 66 Z" fill="#22c55e" stroke="#14532d" stroke-width="1.9"/>' +
                // Soft chest contour lines
                '<path d="M36 65 Q43 68 49 65 M51 65 Q57 68 64 65" stroke="#15803d" stroke-width="1.3" opacity="0.55" fill="none" stroke-linecap="round"/>' +
                // Tattered purple shorts
                '<path d="M29 72 L71 72 L69 81 L54 81 L50 76.5 L46 81 L31 81 Z" fill="#7e22ce" stroke="#4c1d95" stroke-width="1.6" stroke-linejoin="round"/>' +
                // Ears
                '<circle cx="25" cy="46" r="4" fill="#4ade80" stroke="#14532d" stroke-width="1.4"/>' +
                '<circle cx="75" cy="46" r="4" fill="#4ade80" stroke="#14532d" stroke-width="1.4"/>' +
                // Strong yet friendly organic head
                '<path d="M26 42 C26 27, 35 21, 50 21 C65 21, 74 27, 74 42 C74 55, 65 62, 50 62 C35 62, 26 55, 26 42 Z" fill="#4ade80" stroke="#14532d" stroke-width="1.9"/>' +
                // Soft brow highlight
                '<path d="M36 28 Q50 24 64 28" stroke="#86efac" stroke-width="2" opacity="0.5" fill="none" stroke-linecap="round"/>' +
                // Natural tousled dark hair
                '<path d="M26 40 C24 31, 26 22, 33 23 C36 18, 41 16, 46 21 C49 16, 55 16, 59 20 C64 17, 70 20, 72 26 C75 30, 76 35, 74 40 Q62 31 50 33 Q38 31 26 40 Z" fill="#18181b"/>' +
                // Expressive determined brows
                '<path d="M33.5 41.5 Q40 42.5 45.5 44.5" stroke="#14532d" stroke-width="2.4" stroke-linecap="round" fill="none"/>' +
                '<path d="M66.5 41.5 Q60 42.5 54.5 44.5" stroke="#14532d" stroke-width="2.4" stroke-linecap="round" fill="none"/>' +
                // Eyes
                '<g class="odp-eyes">' +
                '<circle cx="40" cy="48" r="3.4" fill="#14532d"/>' +
                '<circle cx="60" cy="48" r="3.4" fill="#14532d"/>' +
                '<circle cx="41.2" cy="46.8" r="1.2" fill="#fff"/>' +
                '<circle cx="61.2" cy="46.8" r="1.2" fill="#fff"/>' +
                '</g>' +
                // Soft grin with subtle teeth
                '<path d="M41 55 Q50 53.5 59 55 Q58 60.5 50 60.5 Q42 60.5 41 55 Z" fill="#ffffff" stroke="#14532d" stroke-width="1.4" stroke-linejoin="round"/>' +
                // Feet
                '<ellipse cx="38" cy="82" rx="6.8" ry="3.3" fill="#16a34a" stroke="#14532d" stroke-width="1.4"/>' +
                '<ellipse cx="62" cy="82" rx="6.8" ry="3.3" fill="#16a34a" stroke="#14532d" stroke-width="1.4"/>';
        } else if (species === 'panther') {
            bodySvg =
                // Sleek sculpted vibranium suit torso
                '<path d="M32 63 C30 72, 33 80, 42 81 L58 81 C67 80, 70 72, 68 63 C63 59, 37 59, 32 63 Z" fill="#18181b" stroke="#09090b" stroke-width="1.8"/>' +
                // Subtle metallic suit sheen lines
                '<path d="M36 69 L44 74 M64 69 L56 74" stroke="#a855f7" stroke-width="1.6" stroke-linecap="round" opacity="0.78"/>' +
                // Sculpted silver fang necklace
                '<path d="M35 62 Q50 71 65 62" fill="none" stroke="#cbd5e1" stroke-width="2.2" stroke-linecap="round"/>' +
                '<path d="M40.5 65.5 L42.5 72 L44.5 67 M48.5 67 L50 73.5 L51.5 67 M55.5 67 L57.5 72 L59.5 65.5" fill="#f1f5f9" stroke="#475569" stroke-width="0.6" stroke-linejoin="round"/>' +
                // Tapered cat ears with silver trim
                '<path d="M30 33 L26.5 15.5 C32 17, 39 21, 43 25 Z" fill="#18181b" stroke="#52525b" stroke-width="1.5" stroke-linejoin="round"/>' +
                '<path d="M70 33 L73.5 15.5 C68 17, 61 21, 57 25 Z" fill="#18181b" stroke="#52525b" stroke-width="1.5" stroke-linejoin="round"/>' +
                // Organic sculpted panther mask head
                '<path d="M27.5 42 C27.5 25, 36.5 19, 50 19 C63.5 19, 72.5 25, 72.5 42 C72.5 54, 62.5 64, 50 64 C37.5 64, 27.5 54, 27.5 42 Z" fill="#18181b" stroke="#3f3f46" stroke-width="1.8"/>' +
                // Top mask highlight + tribal silver seam detail
                '<ellipse cx="42" cy="26" rx="8" ry="3.2" transform="rotate(-14 42 26)" fill="#52525b" opacity="0.32"/>' +
                '<path d="M50 20 L50 32 M32 34 L42 38 M68 34 L58 38 M35 55 Q50 61 65 55 M38 30 Q50 34 62 30" fill="none" stroke="#94a3b8" stroke-width="1.15" opacity="0.65" stroke-linecap="round"/>' +
                // Sleek glowing white eyes with soft violet rim
                '<g class="odp-eyes">' +
                '<path d="M32.5 42.5 Q39.5 39.5 45.5 47.2 Q38.5 51.5 32.5 46 Z" fill="#f8fafc" stroke="#c084fc" stroke-width="1.2" stroke-linejoin="round"/>' +
                '<path d="M67.5 42.5 Q60.5 39.5 54.5 47.2 Q61.5 51.5 67.5 46 Z" fill="#f8fafc" stroke="#c084fc" stroke-width="1.2" stroke-linejoin="round"/>' +
                '</g>' +
                // Boots
                '<ellipse cx="41" cy="81.5" rx="6" ry="3.4" fill="#27272a" stroke="#09090b" stroke-width="1.3"/>' +
                '<ellipse cx="59" cy="81.5" rx="6" ry="3.4" fill="#27272a" stroke="#09090b" stroke-width="1.3"/>';
        } else {
            // Desk Bot
            bodySvg =
                '<line x1="50" y1="26" x2="50" y2="14" stroke="' + p.stroke + '" stroke-width="2.5" stroke-linecap="round"/>' +
                '<circle class="odp-antenna-dot" cx="50" cy="12" r="4.5" fill="' + p.accent + '" stroke="' + p.stroke + '" stroke-width="1.5"/>' +
                '<rect x="19" y="42" width="7" height="12" rx="3" fill="' + p.accent + '" stroke="' + p.stroke + '" stroke-width="1.6"/>' +
                '<rect x="74" y="42" width="7" height="12" rx="3" fill="' + p.accent + '" stroke="' + p.stroke + '" stroke-width="1.6"/>' +
                '<rect x="33" y="65" width="34" height="17" rx="8" fill="' + p.bodyShade + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<circle cx="50" cy="73.5" r="3.5" fill="' + p.accent + '"/>' +
                '<rect x="25" y="26" width="50" height="40" rx="14" fill="' + p.body + '" stroke="' + p.stroke + '" stroke-width="2"/>' +
                '<rect x="31" y="36" width="38" height="22" rx="8" fill="#0f172a"/>' +
                '<g class="odp-eyes">' +
                '<rect x="37" y="43" width="7" height="8" rx="3.5" fill="' + (paletteId === 'midnight' ? '#22d3ee' : p.accent) + '"/>' +
                '<rect x="56" y="43" width="7" height="8" rx="3.5" fill="' + (paletteId === 'midnight' ? '#22d3ee' : p.accent) + '"/>' +
                '</g>' +
                '<path d="M46 53 Q50 56 54 53" fill="none" stroke="' + (paletteId === 'midnight' ? '#22d3ee' : p.accent) + '" stroke-width="1.8" stroke-linecap="round"/>';
        }

        const trackedBody = bodySvg.replace(
            /<g class="odp-eyes">[\s\S]*?<\/g>/g,
            '<g class="odp-eyes-track">$&</g>'
        );

        return (
            '<svg viewBox="0 0 100 90" xmlns="http://www.w3.org/2000/svg" class="odp-svg" aria-hidden="true">' +
            '<ellipse cx="50" cy="83" rx="26" ry="5" fill="rgba(15,23,42,0.16)"/>' +
            trackedBody +
            acc +
            '</svg>'
        );
    }

    /* ── Styles ───────────────────────────────────────────────────────── */
    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = [
            '#' + ROOT_ID + '{position:fixed;bottom:18px;z-index:940;pointer-events:none;font-family:Inter,system-ui,-apple-system,sans-serif;transition:left .2s ease,right .2s ease,top .2s ease,bottom .2s ease;--odp-glow:rgba(251,191,36,0.72);}',
            '#' + ROOT_ID + '.odp-right{right:18px;left:auto;top:auto;bottom:18px;}',
            '#' + ROOT_ID + '.odp-left{left:18px;right:auto;top:auto;bottom:18px;}',
            '#' + ROOT_ID + '.odp-custom-pos{right:auto;bottom:auto;}',
            '#' + ROOT_ID + '.odp-dragging{transition:none !important;}',
            '#' + ROOT_ID + '.odp-dragging .odp-pet-btn{cursor:grabbing !important;transform:scale(1.08) !important;}',
            '.odp-stage{position:relative;display:flex;flex-direction:column;align-items:center;pointer-events:auto;user-select:none;touch-action:none;}',
            '.odp-pet-btn{position:relative;width:78px;height:74px;padding:0;border:none;background:transparent;cursor:grab;filter:drop-shadow(0 6px 12px rgba(15,23,42,0.18));transition:transform .24s cubic-bezier(.34,1.56,.64,1),filter .28s ease;z-index:1;}',
            '.odp-pet-btn:hover{transform:translateY(-5px) scale(1.08);}',
            '.odp-pet-btn:active{transform:scale(0.95);}',
            /* Clean hover lift (no glow aura) */
            '.odp-svg{position:relative;z-index:1;width:100%;height:100%;display:block;overflow:visible;}',
            '.odp-float{animation:odpFloat 3.4s ease-in-out infinite;}',
            '.odp-eyes-track{transform:translate(var(--odp-eye-x,0px),var(--odp-eye-y,0px));transition:transform .08s linear;}',
            '.odp-eyes{transform-origin:50% 47px;animation:odpBlink 5.5s infinite;}',
            '.odp-tail{transform-origin:70px 72px;animation:odpWag 2.8s ease-in-out infinite;}',
            '.odp-antenna-dot{animation:odpPulse 2s ease-in-out infinite;}',
            '.odp-anim-bounce{animation:odpBounce .65s cubic-bezier(.34,1.56,.64,1) !important;}',
            '.odp-anim-wiggle{animation:odpWiggle .55s ease-in-out !important;}',
            '.odp-hover-tilt{animation:odpHoverTilt .75s ease-in-out !important;}',
            '.odp-hover-hop{animation:odpHoverHop .7s cubic-bezier(.34,1.56,.64,1) !important;}',
            '.odp-hover-hop .odp-tail{animation:odpWag .28s ease-in-out infinite !important;}',
            '.odp-hover-happy{animation:odpHoverHappy .7s ease-in-out !important;}',
            '.odp-hover-happy .odp-eyes{transform:scaleY(0.28) !important;transition:transform .12s ease;}',
            '.odp-hover-wave{animation:odpHoverWave .8s ease-in-out !important;}',
            '.odp-hover-peek{animation:odpHoverPeek .8s cubic-bezier(.34,1.56,.64,1) !important;}',
            '.odp-name-pill{margin-top:-6px;padding:2px 9px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:.02em;background:rgba(255,255,255,0.92);color:#0f172a;border:1px solid rgba(15,23,42,0.1);box-shadow:0 2px 8px rgba(15,23,42,0.1);display:flex;align-items:center;gap:5px;backdrop-filter:blur(8px);cursor:grab;transition:border-color .25s ease,box-shadow .25s ease;}',
            '.dark .odp-name-pill{background:rgba(15,23,42,0.88);color:#f1f5f9;border-color:rgba(148,163,184,0.22);}',
            '.odp-gear-btn{border:none;background:transparent;padding:0;cursor:pointer;font-size:11px;line-height:1;opacity:.65;transition:opacity .15s,transform .2s;color:inherit;}',
            '.odp-gear-btn:hover{opacity:1;transform:rotate(35deg);}',
            '.odp-bubble{position:absolute;bottom:86px;min-width:120px;max-width:210px;padding:7px 11px;border-radius:14px;background:#ffffff;color:#0f172a;font-size:11px;font-weight:700;line-height:1.35;text-align:center;box-shadow:0 8px 24px rgba(15,23,42,0.18);border:1px solid rgba(15,23,42,0.08);animation:odpPop .22s ease-out;white-space:normal;pointer-events:none;z-index:2;}',
            '.odp-right .odp-bubble{right:0;}',
            '.odp-left .odp-bubble{left:0;}',
            '.odp-custom-pos .odp-bubble{left:50%;transform:translateX(-50%);}',
            '.dark .odp-bubble{background:#1e293b;color:#f8fafc;border-color:rgba(148,163,184,0.22);}',
            '.odp-heart{position:absolute;top:0;left:50%;font-size:14px;pointer-events:none;animation:odpHeart 1s ease-out forwards;z-index:3;}',
            '.odp-restore-pill{pointer-events:auto;border:1px solid rgba(15,23,42,0.12);background:rgba(255,255,255,0.92);color:#0f172a;font-size:11px;font-weight:800;border-radius:999px;padding:5px 10px;cursor:pointer;box-shadow:0 4px 14px rgba(15,23,42,0.14);backdrop-filter:blur(8px);transition:transform .15s,box-shadow .25s;}',
            '.odp-restore-pill:hover{transform:translateY(-2px);}',
            '.dark .odp-restore-pill{background:rgba(15,23,42,0.9);color:#f1f5f9;border-color:rgba(148,163,184,0.25);}',
            '.dark .odp-restore-pill:hover{border-color:var(--odp-glow);box-shadow:0 0 14px var(--odp-glow);}',
            '.odp-panel{position:absolute;bottom:86px;width:288px;max-height:calc(100vh - 120px);overflow-y:auto;border-radius:18px;background:#ffffff;color:#0f172a;border:1px solid rgba(15,23,42,0.1);box-shadow:0 16px 40px rgba(15,23,42,0.22);padding:14px;pointer-events:auto;animation:odpPop .2s ease-out;z-index:5;touch-action:auto;}',
            '.odp-right .odp-panel{right:0;}',
            '.odp-left .odp-panel{left:0;}',
            '.odp-custom-pos .odp-panel{right:0;}',
            '.odp-panel-below .odp-panel{bottom:auto;top:102px;}',
            '.odp-panel-left-align .odp-panel{left:0 !important;right:auto !important;}',
            '.dark .odp-panel{background:#0f172a;color:#f1f5f9;border-color:rgba(148,163,184,0.25);}',
            '.odp-panel-hdr{display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;}',
            '.odp-panel-title{font-size:12px;font-weight:900;letter-spacing:.01em;}',
            '.odp-close-btn{border:none;background:transparent;color:inherit;opacity:.6;cursor:pointer;font-size:16px;line-height:1;padding:2px 4px;}',
            '.odp-close-btn:hover{opacity:1;}',
            '.odp-hint{font-size:10px;opacity:.6;margin:-4px 0 6px;}',
            '.odp-label{display:block;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.06em;opacity:.65;margin:9px 0 5px;}',
            '.odp-input{width:100%;box-sizing:border-box;border-radius:10px;border:1px solid rgba(100,116,139,0.35);background:transparent;color:inherit;font-size:12px;font-weight:700;padding:6px 9px;outline:none;}',
            '.odp-input:focus{border-color:#6366f1;box-shadow:0 0 0 2px rgba(99,102,241,0.18);}',
            '.odp-grid-4{display:grid;grid-template-columns:repeat(4,1fr);gap:6px;}',
            '.odp-species-card{border:1.5px solid rgba(100,116,139,0.25);border-radius:12px;padding:4px 2px;background:transparent;color:inherit;cursor:pointer;display:flex;flex-direction:column;align-items:center;font-size:9px;font-weight:800;transition:border-color .15s,background .15s,box-shadow .2s;}',
            '.odp-species-card.active{border-color:#6366f1;background:rgba(99,102,241,0.1);}',
            '.dark .odp-species-card:hover{border-color:var(--odp-glow);box-shadow:0 0 10px var(--odp-glow);}',
            '.odp-species-card svg{width:40px;height:36px;}',
            '.odp-swatches{display:flex;gap:8px;align-items:center;}',
            '.odp-swatch{width:24px;height:24px;border-radius:999px;border:2px solid transparent;cursor:pointer;padding:0;transition:transform .15s;}',
            '.odp-swatch.active{border-color:#6366f1;transform:scale(1.15);box-shadow:0 0 0 2px rgba(99,102,241,0.25);}',
            '.odp-chips{display:flex;flex-wrap:wrap;gap:5px;}',
            '.odp-chip{border:1px solid rgba(100,116,139,0.3);border-radius:999px;padding:4px 9px;font-size:10px;font-weight:800;background:transparent;color:inherit;cursor:pointer;}',
            '.odp-chip.active{background:#6366f1;border-color:#6366f1;color:#fff;}',
            '.odp-footer{display:flex;gap:6px;margin-top:12px;}',
            '.odp-btn{flex:1;border:none;border-radius:10px;padding:7px 8px;font-size:11px;font-weight:800;cursor:pointer;background:rgba(100,116,139,0.15);color:inherit;}',
            '.odp-btn:hover{background:rgba(100,116,139,0.25);}',
            '.odp-btn-primary{background:#6366f1;color:#fff;}',
            '.odp-btn-primary:hover{background:#4f46e5;}',
            '@keyframes odpFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}',
            '@keyframes odpBlink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(0.1)}}',
            '@keyframes odpWag{0%,100%{transform:rotate(-5deg)}50%{transform:rotate(8deg)}}',
            '@keyframes odpPulse{0%,100%{opacity:1}50%{opacity:.45}}',
            '@keyframes odpGlowPulse{0%,100%{opacity:.65;transform:scale(1.06)}50%{opacity:1;transform:scale(1.24)}}',
            '@keyframes odpBounce{0%{transform:translateY(0) scale(1)}30%{transform:translateY(-16px) scale(1.1)}55%{transform:translateY(0) scale(.94)}75%{transform:translateY(-6px) scale(1.03)}100%{transform:translateY(0) scale(1)}}',
            '@keyframes odpWiggle{0%,100%{transform:rotate(0)}25%{transform:rotate(-8deg)}50%{transform:rotate(8deg)}75%{transform:rotate(-5deg)}}',
            '@keyframes odpHoverTilt{0%{transform:rotate(0) translateY(0)}30%{transform:rotate(-9deg) translateY(-5px)}65%{transform:rotate(6deg) translateY(-3px)}100%{transform:rotate(0) translateY(0)}}',
            '@keyframes odpHoverHop{0%{transform:translateY(0) scale(1,1)}18%{transform:translateY(3px) scale(1.12,.88)}45%{transform:translateY(-15px) scale(.92,1.1)}70%{transform:translateY(0) scale(1.06,.94)}100%{transform:translateY(0) scale(1,1)}}',
            '@keyframes odpHoverHappy{0%,100%{transform:scale(1) translateY(0)}40%{transform:scale(1.09) translateY(-6px)}70%{transform:scale(1.04) translateY(-2px)}}',
            '@keyframes odpHoverWave{0%,100%{transform:rotate(0) translateY(0)}20%{transform:rotate(-11deg) translateY(-4px)}40%{transform:rotate(11deg) translateY(-4px)}60%{transform:rotate(-8deg) translateY(-2px)}80%{transform:rotate(8deg) translateY(-2px)}}',
            '@keyframes odpHoverPeek{0%{transform:translateY(0) scale(1)}30%{transform:translateY(14px) scale(.92)}62%{transform:translateY(-9px) scale(1.08)}100%{transform:translateY(0) scale(1)}}',
            '@keyframes odpPop{from{opacity:0;transform:translateY(6px) scale(.96)}to{opacity:1;transform:translateY(0) scale(1)}}',
            '@keyframes odpHeart{0%{opacity:1;transform:translate(-50%,0) scale(.8)}100%{opacity:0;transform:translate(-50%,-36px) scale(1.3)}}',
            '@media print{#' + ROOT_ID + '{display:none!important;}}',
            '@media (max-width:640px){#' + ROOT_ID + ':not(.odp-custom-pos){bottom:74px;}#' + ROOT_ID + '.odp-right{right:10px;}#' + ROOT_ID + '.odp-left{left:10px;}.odp-pet-btn{width:62px;height:58px;}}'
        ].join('');
        document.head.appendChild(style);
    }

    function spawnHeart(emoji) {
        const stage = document.querySelector('#' + ROOT_ID + ' .odp-stage');
        if (!stage) return;
        const el = document.createElement('span');
        el.className = 'odp-heart';
        el.textContent = emoji || '❤️';
        el.style.left = (35 + Math.random() * 30) + '%';
        stage.appendChild(el);
        setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 1050);
    }

    function react(type, customMessage) {
        if (state.config.hidden && type !== 'pat') return;
        const messages = {
            clock_in: ['Good morning! Let’s do this!', 'Checked in! Ready to roll!'],
            task_complete: ['Task crushed! Nice work!', 'One down! Awesome job!', 'Boom! Completed!'],
            qc_pass: ['QC passed! Sparkling clean!', 'Approved! Chef’s kiss!'],
            learning: ['Brain leveled up!', 'Daily learning done!'],
            pat: ['Hehe, thanks!', 'Purr~ feeling energized!', 'Best desk partner ever!'],
            idle: ['Still here with you!']
        };
        const pool = messages[type] || messages.idle;
        const text = customMessage || pool[Math.floor(Math.random() * pool.length)];

        state.bubbleText = text;
        state.animClass = (type === 'pat' || type === 'idle') ? 'odp-anim-wiggle' : 'odp-anim-bounce';

        if (state.bubbleTimer) clearTimeout(state.bubbleTimer);
        state.bubbleTimer = setTimeout(function () {
            state.bubbleText = '';
            render();
        }, 3800);

        if (state.animTimer) clearTimeout(state.animTimer);
        state.animTimer = setTimeout(function () {
            state.animClass = '';
            render();
        }, 700);

        render();
        if (type === 'pat') spawnHeart('❤️');
        else if (type === 'task_complete' || type === 'qc_pass') spawnHeart('✨');
        else if (type === 'learning') spawnHeart('💡');
        else if (type === 'clock_in') spawnHeart('☀️');
    }

    function patPet() {
        if (state.suppressClick) {
            state.suppressClick = false;
            return;
        }
        state.config.pats = (state.config.pats || 0) + 1;
        scheduleFirebaseSave();
        react('pat');
    }

    /* ── Drag and Drop (Mouse + Touch via Pointer Events) ─────────────── */
    function bindDrag(root) {
        const handles = root.querySelectorAll('[data-odp-pet], .odp-name-pill');
        handles.forEach(function (handle) {
            handle.addEventListener('pointerdown', function (e) {
                if (e.target && e.target.closest && e.target.closest('[data-odp-gear]')) return;
                if (e.button !== undefined && e.button !== 0) return;

                const startX = e.clientX;
                const startY = e.clientY;
                const rect = root.getBoundingClientRect();
                const offsetX = startX - rect.left;
                const offsetY = startY - rect.top;
                let moved = false;

                function onMove(ev) {
                    const dx = ev.clientX - startX;
                    const dy = ev.clientY - startY;
                    if (!moved && Math.hypot(dx, dy) < 5) return;
                    if (!moved) {
                        moved = true;
                        state.suppressClick = true;
                        root.classList.add('odp-dragging', 'odp-custom-pos');
                        root.classList.remove('odp-left', 'odp-right');
                    }
                    const next = clampPosToViewport({ x: ev.clientX - offsetX, y: ev.clientY - offsetY }, root);
                    state.config.pos = next;
                    root.style.left = next.x + 'px';
                    root.style.top = next.y + 'px';
                    root.style.right = 'auto';
                    root.style.bottom = 'auto';
                    updatePanelAlignment(root);
                }

                function onUp() {
                    document.removeEventListener('pointermove', onMove);
                    document.removeEventListener('pointerup', onUp);
                    document.removeEventListener('pointercancel', onUp);
                    root.classList.remove('odp-dragging');
                    if (moved) {
                        scheduleFirebaseSave();
                        setTimeout(function () { state.suppressClick = false; }, 120);
                    }
                }

                document.addEventListener('pointermove', onMove);
                document.addEventListener('pointerup', onUp);
                document.addEventListener('pointercancel', onUp);
            });
        });
    }

    function updatePanelAlignment(root) {
        if (!root) return;
        const rect = root.getBoundingClientRect();
        root.classList.toggle('odp-panel-below', rect.top < 360);
        root.classList.toggle('odp-panel-left-align', rect.left < 220);
    }

    function renderPanel() {
        const c = state.config;
        const speciesHtml = SPECIES.map(function (s) {
            return (
                '<button type="button" class="odp-species-card' + (c.species === s.id ? ' active' : '') + '" data-odp-species="' + s.id + '">' +
                buildPetSvg(s.id, c.palette, 'none') +
                '<span>' + escapeHtml(s.label) + '</span>' +
                '</button>'
            );
        }).join('');

        const swatchHtml = Object.keys(PALETTES).map(function (id) {
            const p = PALETTES[id];
            return '<button type="button" class="odp-swatch' + (c.palette === id ? ' active' : '') + '" data-odp-palette="' + id + '" title="' + escapeHtml(p.label) + '" style="background:' + p.swatch + ';"></button>';
        }).join('');

        const accHtml = ACCESSORIES.map(function (a) {
            return '<button type="button" class="odp-chip' + (c.accessory === a.id ? ' active' : '') + '" data-odp-acc="' + a.id + '">' + escapeHtml(a.label) + '</button>';
        }).join('');

        return (
            '<div class="odp-panel" role="dialog" aria-label="Customize Desk Pet">' +
            '<div class="odp-panel-hdr">' +
            '<span class="odp-panel-title">🐾 Customize Desk Pet</span>' +
            '<button type="button" class="odp-close-btn" data-odp-close aria-label="Close">×</button>' +
            '</div>' +
            '<p class="odp-hint">Tip: Double-click for settings • Drag anywhere!</p>' +
            '<label class="odp-label" for="odp-name-input">Pet Name</label>' +
            '<input id="odp-name-input" class="odp-input" type="text" maxlength="18" value="' + escapeHtml(c.name) + '" placeholder="e.g. Mochi"/>' +
            '<span class="odp-label">Companion (' + SPECIES.length + ')</span>' +
            '<div class="odp-grid-4">' + speciesHtml + '</div>' +
            '<span class="odp-label">Color Theme</span>' +
            '<div class="odp-swatches">' + swatchHtml + '</div>' +
            '<span class="odp-label">Accessory</span>' +
            '<div class="odp-chips">' + accHtml + '</div>' +
            '<span class="odp-label">Snap to Corner</span>' +
            '<div class="odp-chips">' +
            '<button type="button" class="odp-chip' + (!c.pos && c.corner === 'left' ? ' active' : '') + '" data-odp-corner="left">Left</button>' +
            '<button type="button" class="odp-chip' + (!c.pos && c.corner === 'right' ? ' active' : '') + '" data-odp-corner="right">Right</button>' +
            '</div>' +
            '<div class="odp-footer">' +
            '<button type="button" class="odp-btn" data-odp-hide>Hide Pet</button>' +
            '<button type="button" class="odp-btn odp-btn-primary" data-odp-close>Done</button>' +
            '</div>' +
            '</div>'
        );
    }

    function bindEvents(root) {
        const petBtn = root.querySelector('[data-odp-pet]');
        if (petBtn) {
            let clickTimer = null;
            petBtn.addEventListener('click', function () {
                if (state.suppressClick) {
                    state.suppressClick = false;
                    return;
                }
                if (clickTimer) clearTimeout(clickTimer);
                clickTimer = setTimeout(function () {
                    clickTimer = null;
                    patPet();
                }, 220);
            });
            petBtn.addEventListener('dblclick', function (e) {
                e.stopPropagation();
                if (clickTimer) {
                    clearTimeout(clickTimer);
                    clickTimer = null;
                }
                state.modalOpen = !state.modalOpen;
                render();
            });
            petBtn.addEventListener('pointerenter', function (e) {
                if (e.pointerType === 'touch') return;
                if (state.modalOpen) return;
                const now = Date.now();
                if (now - state.lastHoverAt < 650) return;
                state.lastHoverAt = now;

                const hoverActions = [
                    { cls: 'odp-hover-tilt', emoji: Math.random() < 0.5 ? '❓' : '♪' },
                    { cls: 'odp-hover-hop', emoji: '✨' },
                    { cls: 'odp-hover-happy', emoji: '😊' },
                    { cls: 'odp-hover-wave', msg: ['Pat me?', 'You got this!', 'Hydrate! 💧', 'Double-click to dress me!'] },
                    { cls: 'odp-hover-peek', emoji: '👀' }
                ];
                let idx = Math.floor(Math.random() * hoverActions.length);
                if (idx === state.lastHoverIdx) idx = (idx + 1) % hoverActions.length;
                state.lastHoverIdx = idx;
                const act = hoverActions[idx];

                petBtn.classList.remove('odp-float', 'odp-hover-tilt', 'odp-hover-hop', 'odp-hover-happy', 'odp-hover-wave', 'odp-hover-peek');
                void petBtn.offsetWidth; // restart animation cleanly
                petBtn.classList.add(act.cls);

                if (act.emoji) spawnHeart(act.emoji);
                if (act.msg && !state.bubbleText) {
                    const line = act.msg[Math.floor(Math.random() * act.msg.length)];
                    const stage = root.querySelector('.odp-stage');
                    if (stage) {
                        const existing = stage.querySelector('.odp-bubble');
                        if (!existing) {
                            const b = document.createElement('div');
                            b.className = 'odp-bubble odp-hover-bubble';
                            b.textContent = line;
                            stage.appendChild(b);
                            setTimeout(function () { if (b.parentNode) b.parentNode.removeChild(b); }, 1800);
                        }
                    }
                }

                setTimeout(function () {
                    petBtn.classList.remove(act.cls);
                    if (!state.animClass) petBtn.classList.add('odp-float');
                }, 820);
            });
        }

        const restoreBtn = root.querySelector('[data-odp-restore]');
        if (restoreBtn) restoreBtn.addEventListener('click', function () {
            state.config.hidden = false;
            scheduleFirebaseSave();
            render();
            react('idle', 'I’m back! ✨');
        });

        root.querySelectorAll('[data-odp-close]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                state.modalOpen = false;
                render();
            });
        });

        const hideBtn = root.querySelector('[data-odp-hide]');
        if (hideBtn) hideBtn.addEventListener('click', function () {
            state.config.hidden = true;
            state.modalOpen = false;
            scheduleFirebaseSave();
            render();
        });

        const nameInput = root.querySelector('#odp-name-input');
        if (nameInput) nameInput.addEventListener('input', function () {
            state.config.name = nameInput.value.slice(0, 18);
            const nameText = root.querySelector('.odp-name-text');
            if (nameText) nameText.textContent = state.config.name || 'Pet';
            scheduleFirebaseSave();
        });

        root.querySelectorAll('[data-odp-species]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                state.config.species = btn.getAttribute('data-odp-species');
                scheduleFirebaseSave();
                render();
            });
        });

        root.querySelectorAll('[data-odp-palette]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                state.config.palette = btn.getAttribute('data-odp-palette');
                scheduleFirebaseSave();
                render();
            });
        });

        root.querySelectorAll('[data-odp-acc]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                state.config.accessory = btn.getAttribute('data-odp-acc');
                scheduleFirebaseSave();
                render();
            });
        });

        root.querySelectorAll('[data-odp-corner]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                state.config.corner = btn.getAttribute('data-odp-corner') === 'left' ? 'left' : 'right';
                state.config.pos = null; // Clear free-drag position so it snaps cleanly to corner
                scheduleFirebaseSave();
                render();
            });
        });

        if (!state.config.hidden) {
            bindDrag(root);
        }
    }

    function applyPosition(root) {
        const pal = PALETTES[state.config.palette] || PALETTES.classic;
        root.style.setProperty('--odp-glow', pal.glow);

        if (state.config.pos) {
            const clamped = clampPosToViewport(state.config.pos, root);
            root.className = 'odp-custom-pos';
            root.style.left = clamped.x + 'px';
            root.style.top = clamped.y + 'px';
            root.style.right = 'auto';
            root.style.bottom = 'auto';
        } else {
            root.className = state.config.corner === 'left' ? 'odp-left' : 'odp-right';
            root.style.left = '';
            root.style.top = '';
            root.style.right = '';
            root.style.bottom = '';
        }
    }

    function render() {
        injectStyles();
        let root = document.getElementById(ROOT_ID);
        if (!root) {
            root = document.createElement('div');
            root.id = ROOT_ID;
            document.body.appendChild(root);
        }
        applyPosition(root);

        if (state.config.hidden) {
            root.innerHTML = '<button type="button" class="odp-restore-pill" data-odp-restore title="Show your Desk Pet">🐾 Show Pet</button>';
            bindEvents(root);
            syncSettingsToggle();
            return;
        }

        const bubbleHtml = state.bubbleText
            ? '<div class="odp-bubble">' + escapeHtml(state.bubbleText) + '</div>'
            : '';
        const panelHtml = state.modalOpen ? renderPanel() : '';

        root.innerHTML =
            '<div class="odp-stage">' +
            panelHtml +
            bubbleHtml +
            '<button type="button" class="odp-pet-btn ' + (state.animClass || 'odp-float') + '" data-odp-pet title="' + escapeHtml(state.config.name || 'Pet') + ' — Click to pat • Double-click for settings • Drag to move">' +
            buildPetSvg(state.config.species, state.config.palette, state.config.accessory) +
            '</button>' +
            '</div>';

        updatePanelAlignment(root);
        bindEvents(root);
        syncSettingsToggle();
    }

    function syncSettingsToggle() {
        const btn = document.getElementById('desk-pet-toggle');
        const knob = document.getElementById('desk-pet-knob');
        if (!btn || !knob) return;
        const enabled = !state.config.hidden;
        btn.classList.toggle('bg-emerald-500', enabled);
        btn.classList.toggle('bg-slate-300', !enabled);
        knob.classList.toggle('right-1', enabled);
        knob.classList.toggle('left-1', !enabled);
        btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    }

    function watchAuth() {
        const email = getCurrentEmail();
        if (email && window.db && window.rtdb) {
            attachFirebaseForUser(email);
        }
        if (state.authPollTimer) clearInterval(state.authPollTimer);
        let tries = 0;
        state.authPollTimer = setInterval(function () {
            tries++;
            const e = getCurrentEmail();
            if (e && window.db && window.rtdb) {
                attachFirebaseForUser(e);
            }
            if (tries > 60 && state.userKey) {
                clearInterval(state.authPollTimer);
                state.authPollTimer = null;
            }
        }, 2000);
    }

    function bindEyeTracking() {
        let rafId = null;
        let lastX = null;
        let lastY = null;

        function updateEyes() {
            rafId = null;
            const root = document.getElementById(ROOT_ID);
            if (!root || state.config.hidden) return;
            const petBtn = root.querySelector('.odp-pet-btn');
            if (!petBtn) return;

            if (lastX === null || lastY === null) {
                root.style.setProperty('--odp-eye-x', '0px');
                root.style.setProperty('--odp-eye-y', '0px');
                return;
            }

            const rect = petBtn.getBoundingClientRect();
            const cx = rect.left + rect.width * 0.5;
            const cy = rect.top + rect.height * 0.5;
            const dx = lastX - cx;
            const dy = lastY - cy;
            const dist = Math.hypot(dx, dy) || 1;
            const maxOffset = 2.8;
            // Smoothly ramp from 0 near center to maxOffset at ~180px away
            const strength = Math.min(1, dist / 180) * maxOffset;
            const ox = (dx / dist) * strength;
            const oy = (dy / dist) * strength;

            root.style.setProperty('--odp-eye-x', ox.toFixed(2) + 'px');
            root.style.setProperty('--odp-eye-y', oy.toFixed(2) + 'px');
        }

        function onPointerMove(e) {
            lastX = e.clientX;
            lastY = e.clientY;
            if (!rafId) rafId = requestAnimationFrame(updateEyes);
        }

        function onPointerLeave() {
            lastX = null;
            lastY = null;
            if (!rafId) rafId = requestAnimationFrame(updateEyes);
        }

        document.addEventListener('pointermove', onPointerMove, { passive: true });
        document.addEventListener('mouseleave', onPointerLeave);
    }

    function init() {
        if (state.initialized) return;
        state.initialized = true;
        loadLocal();
        render();
        watchAuth();
        bindEyeTracking();
        window.addEventListener('resize', function () {
            if (!state.config.pos) return;
            const root = document.getElementById(ROOT_ID);
            if (!root) return;
            state.config.pos = clampPosToViewport(state.config.pos, root);
            applyPosition(root);
            updatePanelAlignment(root);
        });
    }

    window.OneDeskPet = {
        init: init,
        react: react,
        openCustomizer: function () {
            state.config.hidden = false;
            state.modalOpen = true;
            render();
        },
        show: function () {
            state.config.hidden = false;
            scheduleFirebaseSave();
            render();
        },
        hide: function () {
            state.config.hidden = true;
            state.modalOpen = false;
            scheduleFirebaseSave();
            render();
        },
        getConfig: function () {
            return { ...state.config };
        },
        isEnabled: function () {
            return !state.config.hidden;
        },
        setEnabled: function (enabled) {
            state.config.hidden = !enabled;
            if (!enabled) state.modalOpen = false;
            scheduleFirebaseSave();
            render();
        },
        toggle: function () {
            state.config.hidden = !state.config.hidden;
            if (state.config.hidden) state.modalOpen = false;
            scheduleFirebaseSave();
            render();
        }
    };

    window.toggleDeskPetVisibility = function () {
        if (window.OneDeskPet && typeof window.OneDeskPet.toggle === 'function') {
            window.OneDeskPet.toggle();
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
