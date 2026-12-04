/**
 * One Desk - December Snow Effect
 * Subtle icy-blue snowfall overlay active throughout December (month === 11),
 * with a floating "Hide snow ×" pill button persisted per day in localStorage.
 */
(function () {
    'use strict';

    var STORAGE_KEY = 'onedesk_snow_hidden_date';
    var CANVAS_ID = 'onedesk-snow-canvas';
    var BUTTON_ID = 'onedesk-hide-snow-btn';

    var state = {
        active: false,
        rafId: null,
        lastTime: 0,
        flakes: [],
        width: 0,
        height: 0,
        dpr: 1,
        canvas: null,
        ctx: null,
        button: null,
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
        return Math.min(95, Math.max(35, Math.floor((w * h) / 22000)));
    }

    function resizeCanvas() {
        if (!state.canvas) return;
        state.dpr = Math.min(window.devicePixelRatio || 1, 2);
        state.width = window.innerWidth;
        state.height = window.innerHeight;

        state.canvas.width = Math.floor(state.width * state.dpr);
        state.canvas.height = Math.floor(state.height * state.dpr);
        state.canvas.style.width = state.width + 'px';
        state.canvas.style.height = state.height + 'px';

        if (state.ctx) {
            state.ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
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
        if (!state.button) return;
        var dark = isDarkMode();
        if (dark) {
            state.button.style.background = 'rgba(30, 41, 59, 0.92)';
            state.button.style.color = '#e2e8f0';
            state.button.style.border = '1px solid rgba(255, 255, 255, 0.14)';
            state.button.style.boxShadow = '0 4px 14px rgba(0, 0, 0, 0.35)';
        } else {
            state.button.style.background = 'rgba(255, 255, 255, 0.95)';
            state.button.style.color = '#1e293b';
            state.button.style.border = '1px solid rgba(15, 23, 42, 0.08)';
            state.button.style.boxShadow = '0 2px 10px rgba(15, 23, 42, 0.08)';
        }
    }

    function getFlakeFill(flake, dark) {
        if (dark) {
            // Frosty ice-white / pale sky-blue on dark backgrounds
            var darkPalette = [
                'rgba(224, 242, 254, ',
                'rgba(186, 230, 253, ',
                'rgba(241, 245, 249, '
            ];
            return darkPalette[flake.paletteIndex] + flake.opacity.toFixed(3) + ')';
        }
        // Subtle icy-blue dots on light backgrounds (matching Antigravity)
        var lightPalette = [
            'rgba(96, 165, 250, ',
            'rgba(125, 185, 245, ',
            'rgba(147, 197, 253, '
        ];
        return lightPalette[flake.paletteIndex] + flake.opacity.toFixed(3) + ')';
    }

    function tick(now) {
        if (!state.active) return;

        if (!state.lastTime) state.lastTime = now;
        var dt = Math.min((now - state.lastTime) / 1000, 0.05);
        state.lastTime = now;

        var ctx = state.ctx;
        var w = state.width;
        var h = state.height;
        var t = now / 1000;
        var dark = isDarkMode();

        ctx.clearRect(0, 0, w, h);

        for (var i = 0; i < state.flakes.length; i++) {
            var f = state.flakes[i];
            f.y += f.vy * dt;
            f.x += (f.vx + Math.sin(t * f.swayFreq + f.phase) * f.swayAmp) * dt;

            if (f.y - f.radius > h) {
                state.flakes[i] = createFlake(true);
                continue;
            }
            if (f.x < -10) f.x = w + 10;
            else if (f.x > w + 10) f.x = -10;

            ctx.beginPath();
            ctx.arc(f.x, f.y, f.radius, 0, Math.PI * 2);
            ctx.fillStyle = getFlakeFill(f, dark);
            ctx.fill();
        }

        state.rafId = window.requestAnimationFrame(tick);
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

    function createUI() {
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

        var btn = document.createElement('button');
        btn.id = BUTTON_ID;
        btn.type = 'button';
        btn.setAttribute('aria-label', 'Hide snow');
        btn.title = 'Hide snow';
        btn.style.cssText = [
            'position: fixed',
            'top: 74px',
            'right: 20px',
            'z-index: 9985',
            'display: inline-flex',
            'align-items: center',
            'gap: 6px',
            'padding: 6px 12px',
            'border-radius: 9999px',
            'font-family: inherit',
            'font-size: 12.5px',
            'font-weight: 500',
            'line-height: 1',
            'cursor: pointer',
            'backdrop-filter: blur(8px)',
            '-webkit-backdrop-filter: blur(8px)',
            'transition: opacity 0.25s ease, transform 0.15s ease, box-shadow 0.15s ease',
            'opacity: 0',
            'user-select: none'
        ].join(';');

        btn.innerHTML =
            '<span>Hide snow</span>' +
            '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.65;flex-shrink:0;" aria-hidden="true">' +
            '<line x1="18" y1="6" x2="6" y2="18"></line>' +
            '<line x1="6" y1="6" x2="18" y2="18"></line>' +
            '</svg>';

        btn.addEventListener('mouseenter', function () {
            btn.style.transform = 'translateY(-1px)';
        });
        btn.addEventListener('mouseleave', function () {
            btn.style.transform = 'translateY(0)';
        });
        btn.addEventListener('click', function () {
            hideSnow(true);
        });

        document.body.appendChild(canvas);
        document.body.appendChild(btn);

        state.canvas = canvas;
        state.ctx = canvas.getContext('2d');
        state.button = btn;

        applyButtonTheme();

        // Watch for dark/light theme class toggles on <html>
        if (window.MutationObserver) {
            state.observer = new MutationObserver(applyButtonTheme);
            state.observer.observe(document.documentElement, {
                attributes: true,
                attributeFilter: ['class']
            });
        }

        // Fade in smoothly
        window.requestAnimationFrame(function () {
            if (state.canvas) state.canvas.style.opacity = '1';
            if (state.button) state.button.style.opacity = '1';
        });
    }

    function destroyUI() {
        if (state.observer) {
            state.observer.disconnect();
            state.observer = null;
        }
        if (state.canvas && state.canvas.parentNode) {
            state.canvas.parentNode.removeChild(state.canvas);
        }
        if (state.button && state.button.parentNode) {
            state.button.parentNode.removeChild(state.button);
        }
        state.canvas = null;
        state.ctx = null;
        state.button = null;
        state.flakes = [];
    }

    function startSnow(force) {
        if (state.active) return;
        if (force) clearHiddenForDate();

        state.active = true;
        createUI();
        resizeCanvas();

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
        state.active = false;
        if (state.rafId) {
            window.cancelAnimationFrame(state.rafId);
            state.rafId = null;
        }
        window.removeEventListener('resize', resizeCanvas);
        document.removeEventListener('visibilitychange', handleVisibilityChange);

        var canvas = state.canvas;
        var btn = state.button;
        if (canvas || btn) {
            if (canvas) canvas.style.opacity = '0';
            if (btn) btn.style.opacity = '0';
            window.setTimeout(destroyUI, 300);
        }
    }

    function init() {
        var now = new Date();
        var override = getQueryOverride();
        if (override === false) return;
        if (override === true) {
            startSnow(false);
            return;
        }
        if (isDecember(now) && !isHiddenForDate(now)) {
            startSnow(false);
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
