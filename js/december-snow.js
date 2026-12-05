/**
 * One Desk - December Snow Effect
 * Subtle icy-blue snowfall overlay active throughout December (month === 11),
 * with a floating tick-style "Hide snow" checkbox pill persisted per day in localStorage.
 */
(function () {
    'use strict';

    var STORAGE_KEY = 'onedesk_snow_hidden_date';
    var CANVAS_ID = 'onedesk-snow-canvas';
    var BUTTON_ID = 'onedesk-hide-snow-btn';

    var FRAME_INTERVAL_MS = 1000 / 24;
    var DARK_PALETTE = [
        'rgba(224, 242, 254, 0.48)',
        'rgba(186, 230, 253, 0.40)',
        'rgba(241, 245, 249, 0.56)'
    ];
    var LIGHT_PALETTE = [
        'rgba(96, 165, 250, 0.42)',
        'rgba(125, 185, 245, 0.36)',
        'rgba(147, 197, 253, 0.50)'
    ];

    var state = {
        active: false,
        hidden: false,
        rafId: null,
        lastTime: 0,
        lastDraw: 0,
        dark: false,
        flakes: [],
        width: 0,
        height: 0,
        dpr: 1,
        canvas: null,
        ctx: null,
        button: null,
        tickBox: null,
        observer: null
    };

    function isDecember(date) {
        var d = date || new Date();
        return d.getMonth() === 11;
    }

    function getQueryOverride() {
        try {
            var val = new URLSearchParams(window.location.search).get('snow');
            if (val === '1' || val === 'true') return true;
            if (val === '0' || val === 'false') return false;
        } catch (e) { /* ignore */ }
        return null;
    }

    function getLocalDateKey(date) {
        var d = date || new Date();
        return d.getFullYear() + '-' +
            String(d.getMonth() + 1).padStart(2, '0') + '-' +
            String(d.getDate()).padStart(2, '0');
    }

    function isHiddenForDate(date) {
        try {
            return localStorage.getItem(STORAGE_KEY) === getLocalDateKey(date);
        } catch (e) {
            return false;
        }
    }

    function setHiddenForDate(date) {
        try {
            localStorage.setItem(STORAGE_KEY, getLocalDateKey(date));
        } catch (e) { /* ignore */ }
    }

    function clearHiddenForDate() {
        try {
            localStorage.removeItem(STORAGE_KEY);
        } catch (e) { /* ignore */ }
    }

    function isDarkMode() {
        return document.documentElement.classList.contains('dark');
    }

    function createFlake(startAtTop) {
        var depth = Math.random(); // 0 = far/small/slow, 1 = near/larger/faster
        var radius = 1.0 + depth * 1.6;
        var opacity = 0.24 + depth * 0.44;
        var vy = 18 + depth * 28; // px per second
        var vx = (Math.random() - 0.5) * 10;
        var swayAmp = 6 + Math.random() * 14;
        var swayFreq = 0.4 + Math.random() * 0.7;
        var phase = Math.random() * Math.PI * 2;
        var paletteIndex = Math.floor(Math.random() * 3);

        return {
            x: Math.random() * (state.width || window.innerWidth),
            y: startAtTop ? -radius * 2 - Math.random() * 40 : Math.random() * (state.height || window.innerHeight),
            radius: radius,
            opacity: opacity,
            vy: vy,
            vx: vx,
            swayAmp: swayAmp,
            swayFreq: swayFreq,
            phase: phase,
            paletteIndex: paletteIndex
        };
    }

    function getTargetFlakeCount(w, h) {
        return Math.min(45, Math.max(18, Math.floor((w * h) / 48000)));
    }

    function resizeCanvas() {
        if (!state.canvas) return;
        state.dpr = 1;
        state.width = window.innerWidth;
        state.height = window.innerHeight;

        state.canvas.width = state.width;
        state.canvas.height = state.height;
        state.canvas.style.width = state.width + 'px';
        state.canvas.style.height = state.height + 'px';

        if (state.ctx) {
            state.ctx.setTransform(1, 0, 0, 1, 0, 0);
        }

        var target = getTargetFlakeCount(state.width, state.height);
        while (state.flakes.length < target) {
            state.flakes.push(createFlake(false));
        }
        if (state.flakes.length > target) {
            state.flakes.length = target;
        }
    }

    function applyButtonTheme() {
        state.dark = isDarkMode();
        if (!state.button) return;
        if (state.dark) {
            state.button.style.background = 'rgba(30, 41, 59, 0.94)';
            state.button.style.color = '#e2e8f0';
            state.button.style.border = '1px solid rgba(255, 255, 255, 0.14)';
            state.button.style.boxShadow = '0 4px 14px rgba(0, 0, 0, 0.35)';
        } else {
            state.button.style.background = 'rgba(255, 255, 255, 0.96)';
            state.button.style.color = '#1e293b';
            state.button.style.border = '1px solid rgba(15, 23, 42, 0.08)';
            state.button.style.boxShadow = '0 2px 10px rgba(15, 23, 42, 0.08)';
        }
        updateTickVisual();
    }

    function updateTickVisual() {
        if (!state.button || !state.tickBox) return;
        var isTicked = !!state.hidden;
        state.button.setAttribute('aria-pressed', isTicked ? 'true' : 'false');
        state.button.setAttribute('aria-label', isTicked ? 'Snow hidden (click to show)' : 'Hide snow');
        state.button.title = isTicked ? 'Click to show snow' : 'Hide snow';
        if (isTicked) {
            state.tickBox.style.background = '#4f46e5';
            state.tickBox.style.borderColor = '#4f46e5';
            state.tickBox.style.color = '#ffffff';
            state.tickBox.innerHTML =
                '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
                '<polyline points="20 6 9 17 4 12"></polyline>' +
                '</svg>';
        } else {
            state.tickBox.style.background = state.dark ? 'rgba(15, 23, 42, 0.7)' : '#ffffff';
            state.tickBox.style.borderColor = state.dark ? 'rgba(148, 163, 184, 0.55)' : 'rgba(100, 116, 139, 0.45)';
            state.tickBox.style.color = 'transparent';
            state.tickBox.innerHTML = '';
        }
    }

    function tick(now) {
        if (!state.active) return;
        state.rafId = window.requestAnimationFrame(tick);

        if (state.lastDraw && (now - state.lastDraw) < FRAME_INTERVAL_MS) {
            return;
        }
        state.lastDraw = now;

        if (!state.lastTime) state.lastTime = now;
        var dt = Math.min((now - state.lastTime) / 1000, 0.08);
        state.lastTime = now;

        var ctx = state.ctx;
        var w = state.width;
        var h = state.height;
        var t = now / 1000;
        var palette = state.dark ? DARK_PALETTE : LIGHT_PALETTE;

        ctx.clearRect(0, 0, w, h);

        for (var p = 0; p < 3; p++) {
            ctx.beginPath();
            ctx.fillStyle = palette[p];
            for (var i = 0; i < state.flakes.length; i++) {
                var f = state.flakes[i];
                if (f.paletteIndex !== p) continue;
                f.y += f.vy * dt;
                f.x += (f.vx + Math.sin(t * f.swayFreq + f.phase) * f.swayAmp) * dt;

                if (f.y - f.radius > h) {
                    state.flakes[i] = createFlake(true);
                    continue;
                }
                if (f.x < -10) f.x = w + 10;
                else if (f.x > w + 10) f.x = -10;

                ctx.moveTo(f.x + f.radius, f.y);
                ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
            }
            ctx.fill();
        }
    }

    function handleVisibilityChange() {
        if (!state.active) return;
        if (document.hidden) {
            if (state.rafId) {
                window.cancelAnimationFrame(state.rafId);
                state.rafId = null;
            }
            state.lastTime = 0;
        } else if (!state.rafId) {
            state.lastTime = 0;
            state.rafId = window.requestAnimationFrame(tick);
        }
    }

    function ensureButton() {
        if (state.button && document.getElementById(BUTTON_ID)) return;
        var existing = document.getElementById(BUTTON_ID);
        if (existing && existing.parentNode) {
            existing.parentNode.removeChild(existing);
        }

        var btn = document.createElement('button');
        btn.id = BUTTON_ID;
        btn.type = 'button';
        btn.setAttribute('aria-label', 'Hide snow');
        btn.setAttribute('aria-pressed', 'false');
        btn.title = 'Hide snow';
        btn.style.cssText = [
            'position: fixed',
            'top: 74px',
            'right: 20px',
            'z-index: 9985',
            'display: inline-flex',
            'align-items: center',
            'gap: 7px',
            'padding: 6px 12px 6px 9px',
            'border-radius: 9999px',
            'font-family: inherit',
            'font-size: 12.5px',
            'font-weight: 500',
            'line-height: 1',
            'cursor: pointer',
            'transition: opacity 0.25s ease, transform 0.15s ease, box-shadow 0.15s ease',
            'opacity: 0',
            'user-select: none'
        ].join(';');

        var tickBox = document.createElement('span');
        tickBox.setAttribute('aria-hidden', 'true');
        tickBox.style.cssText = [
            'width: 15px',
            'height: 15px',
            'border-radius: 4px',
            'border: 1.5px solid rgba(100, 116, 139, 0.45)',
            'display: inline-flex',
            'align-items: center',
            'justify-content: center',
            'flex-shrink: 0',
            'transition: background 0.15s ease, border-color 0.15s ease'
        ].join(';');

        var label = document.createElement('span');
        label.textContent = 'Hide snow';

        btn.appendChild(tickBox);
        btn.appendChild(label);

        btn.addEventListener('mouseenter', function () {
            btn.style.transform = 'translateY(-1px)';
        });
        btn.addEventListener('mouseleave', function () {
            btn.style.transform = 'translateY(0)';
        });
        btn.addEventListener('click', function () {
            if (state.hidden) {
                startSnow(true);
            } else {
                hideSnow(true);
            }
        });

        document.body.appendChild(btn);
        state.button = btn;
        state.tickBox = tickBox;

        applyButtonTheme();

        if (!state.observer && window.MutationObserver) {
            state.observer = new MutationObserver(applyButtonTheme);
            state.observer.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ['class']
            });
        }

        window.requestAnimationFrame(function () {
            if (state.button) state.button.style.opacity = '1';
        });
    }

    function createUI() {
        ensureButton();
        if (document.getElementById(CANVAS_ID)) return;

        var canvas = document.createElement('canvas');
        canvas.id = CANVAS_ID;
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.cssText = [
            'position: fixed',
            'inset: 0',
            'width: 100%',
            'height: 100%',
            'pointer-events: none',
            'z-index: 9980',
            'opacity: 0',
            'transition: opacity 0.45s ease'
        ].join(';');

        document.body.appendChild(canvas);

        state.canvas = canvas;
        state.ctx = canvas.getContext('2d');

        // Fade in smoothly
        window.requestAnimationFrame(function () {
            if (state.canvas) state.canvas.style.opacity = '1';
        });
    }

    function destroyCanvas() {
        if (state.canvas && state.canvas.parentNode) {
            state.canvas.parentNode.removeChild(state.canvas);
        }
        state.canvas = null;
        state.ctx = null;
        state.flakes = [];
    }

    function startSnow(force) {
        if (force) clearHiddenForDate();
        state.hidden = false;
        if (state.active) {
            updateTickVisual();
            return;
        }

        state.active = true;
        createUI();
        resizeCanvas();
        updateTickVisual();

        window.addEventListener('resize', resizeCanvas);
        document.addEventListener('visibilitychange', handleVisibilityChange);

        state.lastTime = 0;
        if (!document.hidden) {
            state.rafId = window.requestAnimationFrame(tick);
        }
    }

    function hideSnow(persist) {
        if (persist !== false) {
            setHiddenForDate(new Date());
        }
        state.hidden = true;
        state.active = false;
        if (state.rafId) {
            window.cancelAnimationFrame(state.rafId);
            state.rafId = null;
        }
        window.removeEventListener('resize', resizeCanvas);
        document.removeEventListener('visibilitychange', handleVisibilityChange);

        ensureButton();
        updateTickVisual();

        var canvas = state.canvas;
        if (canvas) {
            canvas.style.opacity = '0';
            window.setTimeout(function () {
                if (!state.active) destroyCanvas();
            }, 300);
        }
    }

    function init() {
        if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            return;
        }
        var now = new Date();
        var override = getQueryOverride();
        if (override === false) return;
        if (override === true) {
            startSnow(false);
            return;
        }
        if (isDecember(now)) {
            if (isHiddenForDate(now)) {
                state.hidden = true;
                ensureButton();
            } else {
                startSnow(false);
            }
        }
    }

    window.OneDeskSnow = {
        show: function () { startSnow(true); },
        hide: function () { hideSnow(true); },
        isDecember: isDecember
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
