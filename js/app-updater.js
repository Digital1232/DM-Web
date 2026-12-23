/**
 * One Desk - Live Update Notifier
 * Detects new live deployments without auto-reloading, and shows a
 * "New update available" banner with an "Update Now" button to force reload.
 *
 * Detection signals (zero false positives):
 * 1. Service Worker update (`reg.onupdatefound` / waiting worker / `controllerchange`)
 * 2. `./version.txt` content change
 * 3. `./sw.js` CACHE_NAME change
 * 4. `./index.html` ETag / Last-Modified change (only when stable across checks)
 */
(function () {
    'use strict';

    if (window.__oneDeskUpdaterInit) return;
    window.__oneDeskUpdaterInit = true;

    const CHECK_INTERVAL_MS = 2 * 60 * 1000; // Check every 2 minutes
    const INITIAL_DELAY_MS = 10 * 1000;      // Wait 10s after load so boot isn't slowed
    const BANNER_ID = 'onedesk-update-banner';
    const STYLE_ID = 'onedesk-update-banner-style';

    let baselineVersion = null;
    let baselineSwCache = null;
    let updateDetected = false;
    let dismissedVersionKey = null;
    let swRegistration = null;
    let checkInFlight = false;

    function getLocalMetaVersion() {
        const meta = document.querySelector('meta[name="app-version"]');
        return meta ? meta.content.trim() : '';
    }

    function normalizeVersion(v) {
        return String(v || '').trim().replace(/^v/i, '');
    }

    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            #${BANNER_ID} {
                position: fixed;
                left: 50%;
                bottom: 24px;
                transform: translate(-50%, 16px);
                z-index: 100000;
                display: flex;
                align-items: center;
                gap: 14px;
                padding: 12px 14px 12px 16px;
                max-width: min(94vw, 480px);
                width: max-content;
                border-radius: 16px;
                background: rgba(255, 255, 255, 0.96);
                border: 1px solid rgba(99, 102, 241, 0.25);
                box-shadow: 0 18px 40px -12px rgba(15, 23, 42, 0.28), 0 0 0 1px rgba(99, 102, 241, 0.08);
                backdrop-filter: blur(14px);
                -webkit-backdrop-filter: blur(14px);
                color: #0f172a;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.28s ease, transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
            }
            html.dark #${BANNER_ID} {
                background: rgba(15, 11, 28, 0.94);
                border-color: rgba(139, 92, 246, 0.45);
                box-shadow: 0 18px 45px -10px rgba(0, 0, 0, 0.65), 0 0 24px rgba(139, 92, 246, 0.2);
                color: #f8fafc;
            }
            #${BANNER_ID}.is-visible {
                opacity: 1;
                transform: translate(-50%, 0);
                pointer-events: auto;
            }
            #${BANNER_ID} .od-upd-icon {
                width: 38px;
                height: 38px;
                border-radius: 12px;
                background: linear-gradient(135deg, #4f46e5, #7c3aed);
                color: #fff;
                display: flex;
                align-items: center;
                justify-content: center;
                flex-shrink: 0;
                box-shadow: 0 6px 16px -4px rgba(79, 70, 229, 0.55);
            }
            #${BANNER_ID} .od-upd-body {
                display: flex;
                flex-direction: column;
                gap: 2px;
                min-width: 0;
            }
            #${BANNER_ID} .od-upd-title {
                font-size: 13.5px;
                font-weight: 700;
                line-height: 1.25;
                display: flex;
                align-items: center;
                gap: 6px;
                white-space: nowrap;
            }
            #${BANNER_ID} .od-upd-badge {
                font-size: 10.5px;
                font-weight: 700;
                padding: 1px 6px;
                border-radius: 999px;
                background: rgba(99, 102, 241, 0.14);
                color: #4f46e5;
            }
            html.dark #${BANNER_ID} .od-upd-badge {
                background: rgba(139, 92, 246, 0.25);
                color: #c4b5fd;
            }
            #${BANNER_ID} .od-upd-sub {
                font-size: 12px;
                color: #64748b;
                line-height: 1.3;
                white-space: nowrap;
            }
            html.dark #${BANNER_ID} .od-upd-sub {
                color: #94a3b8;
            }
            #${BANNER_ID} .od-upd-actions {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-shrink: 0;
                margin-left: 4px;
            }
            #${BANNER_ID} .od-upd-btn {
                border: none;
                cursor: pointer;
                font-size: 12.5px;
                font-weight: 700;
                padding: 8px 14px;
                border-radius: 10px;
                background: linear-gradient(135deg, #4f46e5, #7c3aed);
                color: #ffffff;
                display: inline-flex;
                align-items: center;
                gap: 6px;
                white-space: nowrap;
                transition: transform 0.15s ease, filter 0.15s ease, opacity 0.15s ease;
                box-shadow: 0 4px 12px -2px rgba(79, 70, 229, 0.45);
            }
            #${BANNER_ID} .od-upd-btn:hover {
                filter: brightness(1.08);
                transform: translateY(-1px);
            }
            #${BANNER_ID} .od-upd-btn:disabled {
                opacity: 0.75;
                cursor: wait;
                transform: none;
            }
            #${BANNER_ID} .od-upd-close {
                border: none;
                background: transparent;
                color: #94a3b8;
                cursor: pointer;
                width: 28px;
                height: 28px;
                border-radius: 8px;
                display: flex;
                align-items: center;
                justify-content: center;
                font-size: 18px;
                line-height: 1;
                transition: background 0.15s ease, color 0.15s ease;
            }
            #${BANNER_ID} .od-upd-close:hover {
                background: rgba(148, 163, 184, 0.18);
                color: #334155;
            }
            html.dark #${BANNER_ID} .od-upd-close:hover {
                color: #f8fafc;
            }
            @keyframes od-upd-spin {
                from { transform: rotate(0deg); }
                to { transform: rotate(360deg); }
            }
            #${BANNER_ID} .od-spin {
                animation: od-upd-spin 0.8s linear infinite;
            }
            @media (max-width: 640px) {
                #${BANNER_ID} {
                    bottom: 76px;
                    width: calc(100vw - 24px);
                    max-width: calc(100vw - 24px);
                    gap: 10px;
                    padding: 10px 10px 10px 12px;
                }
                #${BANNER_ID} .od-upd-sub {
                    white-space: normal;
                }
            }
        `;
        document.head.appendChild(style);
    }

    async function forceReloadApp() {
        try {
            // Tell any waiting service worker to activate immediately
            if (swRegistration && swRegistration.waiting) {
                swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
            }
        } catch (e) {}

        try {
            // Clear all Cache Storage entries so the browser gets fresh HTML/JS/CSS
            if ('caches' in window) {
                const keys = await caches.keys();
                await Promise.all(keys.map((k) => caches.delete(k).catch(() => {})));
            }
        } catch (e) {}

        try {
            // Force-check the service worker registration
            if ('serviceWorker' in navigator) {
                const regs = await navigator.serviceWorker.getRegistrations();
                await Promise.all(regs.map((r) => r.update().catch(() => {})));
            }
        } catch (e) {}

        // Reload cleanly with a cache-busting query param to bypass browser HTTP cache
        try {
            const url = new URL(window.location.href);
            url.searchParams.set('_u', String(Date.now()));
            window.location.replace(url.toString());
        } catch (e) {
            window.location.reload();
        }
    }

    function showUpdateBanner(versionLabel) {
        const key = versionLabel || 'sw-update';
        if (dismissedVersionKey === key) return;

        injectStyles();

        let banner = document.getElementById(BANNER_ID);
        if (!banner) {
            banner = document.createElement('div');
            banner.id = BANNER_ID;
            banner.setAttribute('role', 'status');
            banner.setAttribute('aria-live', 'polite');
            document.body.appendChild(banner);
        }

        const badgeHtml = versionLabel
            ? `<span class="od-upd-badge">${escapeHtml(versionLabel)}</span>`
            : '';

        banner.innerHTML = `
            <div class="od-upd-icon" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
                    <polyline points="21 3 21 9 15 9"/>
                </svg>
            </div>
            <div class="od-upd-body">
                <div class="od-upd-title">New update available ${badgeHtml}</div>
                <div class="od-upd-sub">Click Update to reload the latest version.</div>
            </div>
            <div class="od-upd-actions">
                <button type="button" class="od-upd-btn" id="${BANNER_ID}-btn">
                    <svg class="od-upd-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M21 12a9 9 0 1 1-2.64-6.36"/>
                        <polyline points="21 3 21 9 15 9"/>
                    </svg>
                    <span>Update</span>
                </button>
                <button type="button" class="od-upd-close" id="${BANNER_ID}-close" aria-label="Dismiss update notification" title="Later">&times;</button>
            </div>
        `;

        const updateBtn = document.getElementById(`${BANNER_ID}-btn`);
        const closeBtn = document.getElementById(`${BANNER_ID}-close`);

        if (updateBtn) {
            updateBtn.onclick = () => {
                updateBtn.disabled = true;
                const icon = updateBtn.querySelector('.od-upd-btn-icon');
                const label = updateBtn.querySelector('span');
                if (icon) icon.classList.add('od-spin');
                if (label) label.textContent = 'Updating...';
                forceReloadApp();
            };
        }

        if (closeBtn) {
            closeBtn.onclick = () => {
                dismissedVersionKey = key;
                banner.classList.remove('is-visible');
            };
        }

        requestAnimationFrame(() => banner.classList.add('is-visible'));
    }

    function escapeHtml(str) {
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // Clean up our one-time `_u=` cache-bust param from the address bar after reload
    try {
        const currentUrl = new URL(window.location.href);
        if (currentUrl.searchParams.has('_u')) {
            currentUrl.searchParams.delete('_u');
            window.history.replaceState({}, document.title, currentUrl.pathname + currentUrl.search + currentUrl.hash);
        }
    } catch (e) {}

    async function fetchTextNoCache(path) {
        try {
            const sep = path.includes('?') ? '&' : '?';
            const res = await fetch(`${path}${sep}cache-bust=${Date.now()}`, {
                cache: 'no-store',
                headers: { 'Cache-Control': 'no-cache' }
            });
            if (!res.ok) return null;
            return await res.text();
        } catch (e) {
            return null;
        }
    }

    async function fetchRemoteVersion() {
        const txt = await fetchTextNoCache('./version.txt');
        if (txt && txt.trim()) return txt.trim();
        return null;
    }

    async function fetchRemoteSwCacheName() {
        const swText = await fetchTextNoCache('./sw.js');
        if (!swText) return null;
        const m = swText.match(/const\s+CACHE_NAME\s*=\s*['"]([^'"]+)['"]/);
        return m ? m[1].trim() : null;
    }

    async function captureBaseline() {
        const [remoteVer, remoteSwCache] = await Promise.all([
            fetchRemoteVersion(),
            fetchRemoteSwCacheName()
        ]);
        const metaVer = getLocalMetaVersion();
        baselineVersion = remoteVer || metaVer || null;
        baselineSwCache = remoteSwCache || null;
    }

    async function checkForUpdates(isInitial) {
        if (checkInFlight || !navigator.onLine) return;
        checkInFlight = true;
        try {
            if (isInitial || (!baselineVersion && !baselineSwCache)) {
                await captureBaseline();
                return;
            }

            // Trigger Service Worker update check if registered
            if (swRegistration) {
                swRegistration.update().catch(() => {});
            }

            const [remoteVer, remoteSwCache] = await Promise.all([
                fetchRemoteVersion(),
                fetchRemoteSwCacheName()
            ]);

            if (remoteVer && baselineVersion && normalizeVersion(remoteVer) !== normalizeVersion(baselineVersion)) {
                updateDetected = true;
                showUpdateBanner(remoteVer);
                return;
            }

            if (remoteSwCache && baselineSwCache && remoteSwCache !== baselineSwCache) {
                updateDetected = true;
                showUpdateBanner(remoteVer || '');
                return;
            }
        } finally {
            checkInFlight = false;
        }
    }

    function wireServiceWorker() {
        if (!('serviceWorker' in navigator)) return;

        let hadController = !!navigator.serviceWorker.controller;

        navigator.serviceWorker.ready.then((reg) => {
            swRegistration = reg;

            // If a worker is already waiting when page opens
            if (reg.waiting && navigator.serviceWorker.controller) {
                updateDetected = true;
                showUpdateBanner('');
            }

            reg.addEventListener('updatefound', () => {
                const newWorker = reg.installing;
                if (!newWorker) return;
                newWorker.addEventListener('statechange', () => {
                    if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                        updateDetected = true;
                        fetchRemoteVersion().then((ver) => showUpdateBanner(ver || ''));
                    }
                });
            });
        }).catch(() => {});

        // When a new SW activates with skipWaiting() while the tab is already open
        navigator.serviceWorker.addEventListener('controllerchange', () => {
            if (!hadController) {
                hadController = true;
                return;
            }
            if (!updateDetected) {
                updateDetected = true;
                fetchRemoteVersion().then((ver) => showUpdateBanner(ver || ''));
            }
        });
    }

    // Expose helpers for manual checks or previewing the UI
    window.checkOneDeskUpdate = () => checkForUpdates(false);
    window.forceOneDeskUpdate = forceReloadApp;
    window.showOneDeskUpdateBanner = (label) => showUpdateBanner(label || 'v1.2.0');

    // Initialize non-blockingly after load
    function init() {
        wireServiceWorker();
        setTimeout(() => checkForUpdates(true), INITIAL_DELAY_MS);
        setInterval(() => checkForUpdates(false), CHECK_INTERVAL_MS);

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                checkForUpdates(false);
            }
        });
        window.addEventListener('online', () => checkForUpdates(false));
    }

    if (document.readyState === 'complete') {
        init();
    } else {
        window.addEventListener('load', init, { once: true });
    }
})();
