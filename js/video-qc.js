(function () {
    const section = document.getElementById('video-qc');
    if (!section) return;
    const run = document.getElementById('video-qc-run');
    const picker = document.getElementById('video-qc-file');
    const status = document.getElementById('video-qc-status');
    const results = document.getElementById('video-qc-results');
    const player = document.getElementById('video-qc-player');
    let issue = '';
    let mode = 'video';
    let videos = [];
    let controller;
    let videoUrl;
    let previewChecks = null;

    function openPreview(taskId, checks) {
        const dialog = document.createElement('dialog');
        dialog.className = 'w-full max-w-3xl rounded-2xl p-5 bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100 backdrop:bg-black/50';
        const title = document.createElement('h2');
        title.textContent = 'AI QC · ' + taskId;
        const home = section.parentNode;
        const next = section.nextSibling;
        dialog.append(title, button('Close', () => dialog.close()), section);
        document.body.append(dialog);
        previewChecks = checks.map(value => ({ value }));
        reset(taskId);
        dialog.addEventListener('close', () => {
            previewChecks = null;
            reset();
            home.insertBefore(section, next);
            dialog.remove();
        }, { once: true });
        dialog.showModal();
        return true;
    }

    function reset(taskId = '', nextMode = 'video') {
        controller?.abort();
        controller = new AbortController();
        issue = taskId;
        mode = nextMode === 'poster' ? 'poster' : 'video';
        section.hidden = !issue;
        videos = [];
        picker.replaceChildren();
        picker.hidden = true;
        picker.disabled = false;
        run.hidden = false;
        run.disabled = false;
        run.textContent = mode === 'poster' ? 'Run AI Poster QC' : 'Run AI QC';
        status.textContent = '';
        results.replaceChildren();
        if (videoUrl) {
            player.removeAttribute('src');
            player.load();
            URL.revokeObjectURL(videoUrl);
            videoUrl = undefined;
        }
        player.hidden = true;
    }

    async function request(action, data, signal) {
        const user = window.auth?.currentUser;
        if (!user) throw new Error('Sign in to run AI QC.');
        const token = await user.getIdToken();
        if (signal.aborted || user !== window.auth?.currentUser) throw new Error('Review session changed.');
        const response = await fetch('/api/video-qc', {
            method: 'POST', signal,
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ issue, action, mode, ...data })
        }).catch(error => {
            if (signal.aborted) throw error;
            throw new Error('Cannot reach the AI QC server. Check the connection and try again.');
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({}));
            throw new Error(error.error || 'Video QC is unavailable. Try again.');
        }
        return action === 'preview' ? response.blob() : response.json();
    }

    function button(label, handler) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'text-sm font-semibold text-indigo-600 px-2 py-2';
        element.textContent = label;
        element.addEventListener('click', handler);
        return element;
    }

    async function jump(video, seconds, signal) {
        if (!videoUrl) {
            const parts = [];
            let offset = 0;
            while (offset < video.size) {
                status.textContent = 'Loading video… ' + Math.floor(offset * 100 / video.size) + '%';
                const part = await request('preview', { attachment: video.id, offset }, signal);
                if (signal.aborted) return;
                if (!part.size || offset + part.size > video.size) throw new Error('Incomplete video preview.');
                parts.push(part);
                offset += part.size;
            }
            videoUrl = URL.createObjectURL(new Blob(parts, { type: video.mimeType }));
            player.src = videoUrl;
            player.hidden = false;
        }
        player.currentTime = seconds;
        player.scrollIntoView({ block: 'nearest' });
        await player.play();
        status.textContent = video.filename;
    }

    async function ensureVideoLoaded(video, signal) {
        if (videoUrl) return;
        const parts = [];
        let offset = 0;
        while (offset < video.size) {
            status.textContent = 'Loading video… ' + Math.floor(offset * 100 / video.size) + '%';
            const part = await request('preview', { attachment: video.id, offset }, signal);
            if (signal.aborted) return;
            if (!part.size || offset + part.size > video.size) throw new Error('Incomplete video preview.');
            parts.push(part);
            offset += part.size;
        }
        videoUrl = URL.createObjectURL(new Blob(parts, { type: video.mimeType }));
        player.src = videoUrl;
        player.hidden = false;
        await new Promise((resolve, reject) => {
            if (player.readyState >= 2) return resolve();
            const timer = setTimeout(() => reject(new Error('Video preview timed out.')), 15000);
            player.addEventListener('loadeddata', () => { clearTimeout(timer); resolve(); }, { once: true });
            player.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Could not decode video.')); }, { once: true });
        });
    }

    async function captureFrame(video, seconds, signal) {
        await ensureVideoLoaded(video, signal);
        if (signal.aborted) return null;
        player.pause();
        const target = Math.max(0, Math.min(seconds, Number.isFinite(player.duration) ? Math.max(0, player.duration - 0.1) : seconds));
        await new Promise((resolve, reject) => {
            if (Math.abs(player.currentTime - target) < 0.05 && player.readyState >= 2) return resolve();
            const timer = setTimeout(() => reject(new Error('Frame seek timed out.')), 10000);
            player.addEventListener('seeked', () => { clearTimeout(timer); resolve(); }, { once: true });
            player.currentTime = target;
        });
        const srcW = player.videoWidth || 640;
        const srcH = player.videoHeight || 360;
        const scale = srcW > 1280 ? 1280 / srcW : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(srcW * scale);
        canvas.height = Math.round(srcH * scale);
        canvas.getContext('2d').drawImage(player, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
        if (!blob) throw new Error('Could not capture frame.');
        return { blob, dataUrl: canvas.toDataURL('image/png') };
    }

    function openFeedbackPopup(video, items, signal) {
        let dialog = document.getElementById('video-qc-feedback-modal');
        if (dialog) dialog.remove();
        dialog = document.createElement('dialog');
        dialog.id = 'video-qc-feedback-modal';
        dialog.className = 'w-full max-w-3xl rounded-2xl border border-slate-200 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-black/50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100';

        const header = document.createElement('div');
        header.className = 'flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-700';
        const heading = document.createElement('div');
        const h3 = document.createElement('h3');
        h3.className = 'text-base font-bold';
        h3.textContent = `QC Feedback — ${issue}`;
        const sub = document.createElement('p');
        sub.className = 'text-xs text-slate-500';
        sub.textContent = video.filename;
        heading.append(h3, sub);
        const closeBtn = button('Close', () => { dialog.close(); dialog.remove(); });
        header.append(heading, closeBtn);

        const body = document.createElement('div');
        body.className = 'max-h-[75vh] space-y-4 overflow-y-auto p-5';

        const reviewer = window.auth?.currentUser?.email || 'reviewer';
        const notesText = previewChecks ? '' : (document.getElementById('qc-notes')?.value || '').trim();
        const textLines = items.length
            ? items.map(it => `• ${it.time} · ${it.label} — ${it.reason}`)
            : (notesText ? notesText.split(/\r?\n/).filter(Boolean).map(l => '• ' + l) : []);
        const feedbackText = [
            `AI Video QC Feedback — ${issue} (${video.filename})`,
            `Reviewed by: ${reviewer}`,
            '',
            ...(textLines.length ? textLines : ['No issues selected.'])
        ].join('\n');

        const textWrap = document.createElement('div');
        textWrap.className = 'space-y-2';
        const textHeader = document.createElement('div');
        textHeader.className = 'flex items-center justify-between gap-2';
        const textLabel = document.createElement('strong');
        textLabel.className = 'text-sm';
        textLabel.textContent = 'Copyable QC Text';
        const copyTextBtn = document.createElement('button');
        copyTextBtn.type = 'button';
        copyTextBtn.className = 'rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white';
        copyTextBtn.textContent = 'Copy Text';
        const textarea = document.createElement('textarea');
        textarea.rows = Math.min(10, Math.max(5, feedbackText.split('\n').length + 1));
        textarea.className = 'w-full rounded-xl border border-slate-200 bg-slate-50 p-3 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100';
        textarea.value = feedbackText;
        copyTextBtn.addEventListener('click', async () => {
            try {
                await navigator.clipboard.writeText(textarea.value);
                copyTextBtn.textContent = 'Copied!';
                setTimeout(() => { copyTextBtn.textContent = 'Copy Text'; }, 1800);
            } catch {
                textarea.select();
                document.execCommand('copy');
                copyTextBtn.textContent = 'Copied!';
                setTimeout(() => { copyTextBtn.textContent = 'Copy Text'; }, 1800);
            }
        });
        textHeader.append(textLabel, copyTextBtn);
        textWrap.append(textHeader, textarea);
        body.append(textWrap);

        if (items.length && mode !== 'poster') {
            const shotWrap = document.createElement('div');
            shotWrap.className = 'space-y-3';
            const shotHeader = document.createElement('div');
            shotHeader.className = 'flex items-center justify-between gap-2';
            const shotLabel = document.createElement('strong');
            shotLabel.className = 'text-sm';
            shotLabel.textContent = 'Timestamps & Screenshots';
            const captureAllBtn = document.createElement('button');
            captureAllBtn.type = 'button';
            captureAllBtn.className = 'rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white';
            captureAllBtn.textContent = 'Capture All Screenshots';
            shotHeader.append(shotLabel, captureAllBtn);
            shotWrap.append(shotHeader);

            const captureHandlers = [];
            for (const item of items) {
                const card = document.createElement('div');
                card.className = 'rounded-xl border border-slate-200 p-3 space-y-2 dark:border-slate-700';
                const cardTitle = document.createElement('div');
                cardTitle.className = 'text-sm font-semibold';
                cardTitle.textContent = `${item.time} · ${item.label}`;
                const cardReason = document.createElement('p');
                cardReason.className = 'text-xs text-slate-600 dark:text-slate-300';
                cardReason.textContent = item.reason;
                const preview = document.createElement('img');
                preview.alt = `${item.time} frame`;
                preview.hidden = true;
                preview.className = 'max-h-60 w-full rounded-lg border border-slate-200 object-contain bg-black dark:border-slate-700';
                const actions = document.createElement('div');
                actions.className = 'flex flex-wrap items-center gap-2';
                const shotStatus = document.createElement('span');
                shotStatus.className = 'text-xs text-slate-500';
                let latestBlob = null;

                async function runCapture() {
                    if (grabBtn.disabled) return;
                    grabBtn.disabled = true;
                    shotStatus.textContent = 'Capturing…';
                    try {
                        const frame = await captureFrame(video, item.seconds, signal);
                        if (!frame || signal.aborted) return;
                        latestBlob = frame.blob;
                        preview.src = frame.dataUrl;
                        preview.hidden = false;
                        copyImgBtn.hidden = false;
                        dlBtn.hidden = false;
                        shotStatus.textContent = 'Ready';
                    } catch (err) {
                        shotStatus.textContent = err?.message || 'Capture failed';
                    } finally {
                        grabBtn.disabled = false;
                    }
                }
                const grabBtn = button('Capture frame', runCapture);
                const copyImgBtn = button('Copy image', async () => {
                    if (!latestBlob) return;
                    try {
                        if (!window.ClipboardItem || !navigator.clipboard?.write) {
                            throw new Error('Image copy not supported — use Download PNG.');
                        }
                        await navigator.clipboard.write([new ClipboardItem({ 'image/png': latestBlob })]);
                        shotStatus.textContent = 'Image copied! Paste in Jira.';
                    } catch (err) {
                        shotStatus.textContent = err?.message || 'Could not copy image — use Download PNG.';
                    }
                });
                copyImgBtn.hidden = true;
                const dlBtn = button('Download PNG', () => {
                    if (!latestBlob) return;
                    const a = document.createElement('a');
                    const url = URL.createObjectURL(latestBlob);
                    a.href = url;
                    a.download = `${issue}-${item.time.replace(':', 'm')}s.png`;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                });
                dlBtn.hidden = true;
                captureHandlers.push(async () => {
                    if (!latestBlob) await runCapture();
                });
                actions.append(grabBtn, copyImgBtn, dlBtn, shotStatus);
                card.append(cardTitle, cardReason, preview, actions);
                shotWrap.append(card);
            }

            captureAllBtn.addEventListener('click', async () => {
                captureAllBtn.disabled = true;
                captureAllBtn.textContent = 'Capturing…';
                for (const fn of captureHandlers) {
                    if (signal.aborted) break;
                    await fn();
                }
                captureAllBtn.disabled = false;
                captureAllBtn.textContent = 'Capture All Screenshots';
            });
            body.append(shotWrap);
        }

        dialog.append(header, body);
        dialog.addEventListener('cancel', () => dialog.remove());
        document.body.append(dialog);
        dialog.showModal();
    }

    function showFindings(report, video, checks, signal) {
        const isPoster = mode === 'poster';
        status.textContent = video.filename + ' · ' + report.findings.length + ' suggested issues';
        const activeItems = [];
        for (const finding of report.findings) {
            const check = checks[finding.index];
            const label = check.value.replace('|', ' · ');
            const time = isPoster ? 'Poster' : (Math.floor(finding.seconds / 60) + ':' + String(finding.seconds % 60).padStart(2, '0'));
            const item = { seconds: finding.seconds, time, label, reason: finding.reason, added: false, dismissed: false };
            activeItems.push(item);
            const row = document.createElement('article');
            row.className = 'rounded-xl border border-slate-200 p-3 text-sm';
            const title = document.createElement('strong');
            title.textContent = label;
            const reason = document.createElement('p');
            reason.textContent = finding.reason;
            const seek = isPoster ? null : button('Play ' + time, async () => {
                if (player.dataset.loading) return;
                player.dataset.loading = 'true';
                try { await jump(video, finding.seconds, signal); }
                catch (error) { if (!signal.aborted) status.textContent = error.message; }
                finally { delete player.dataset.loading; }
            });
            const accept = button('Add to report', () => {
                if (signal.aborted || !check.isConnected) return;
                check.checked = true;
                check.dispatchEvent(new Event('change', { bubbles: true }));
                item.added = true;
                const notes = document.getElementById('qc-notes');
                notes.value = [notes.value, video.filename + (isPoster ? '' : ' · ' + time) + ' · ' + finding.reason].filter(Boolean).join('\n');
                notes.dispatchEvent(new Event('input', { bubbles: true }));
                row.replaceChildren(title, reason, ...(seek ? [seek] : []), document.createTextNode('Added to report'));
            });
            const dismiss = button('Dismiss', () => {
                item.dismissed = true;
                row.remove();
            });
            row.append(title, reason, ...(seek ? [seek] : []), ...(previewChecks ? [] : [accept]), dismiss);
            results.append(row);
        }
        const popupBtn = document.createElement('button');
        popupBtn.type = 'button';
        popupBtn.className = 'rounded-xl bg-emerald-600 text-white px-4 py-2 font-bold text-sm';
        popupBtn.textContent = isPoster ? 'Copy Poster QC Feedback' : 'Copy QC Feedback & Screenshots';
        popupBtn.addEventListener('click', () => {
            const added = activeItems.filter(it => it.added && !it.dismissed);
            const items = added.length ? added : activeItems.filter(it => !it.dismissed);
            openFeedbackPopup(video, items, signal);
        });
        results.append(popupBtn);
        const limitations = document.createElement('p');
        limitations.className = 'text-xs text-slate-500';
        limitations.textContent = [isPoster ? 'Check the poster manually before approval.' : 'Check the video manually before approval.', ...report.limitations].join(' ');
        results.append(limitations);
    }

    run.addEventListener('click', async () => {
        if (!issue || run.disabled) return;
        if (location.protocol === 'file:') {
            const link = document.createElement('a');
            link.href = 'http://127.0.0.1:3001/#qc';
            link.textContent = 'Open local One Desk QC';
            link.className = 'underline font-semibold';
            const live = document.createElement('a');
            live.href = 'https://onedesk.vilpower.com/#qc';
            live.textContent = 'Open live One Desk QC';
            live.className = link.className;
            status.replaceChildren('Choose a server to review ' + issue + '. ', link, ' · ', live);
            return;
        }
        const signal = controller.signal;
        run.disabled = true;
        picker.disabled = true;
        try {
            if (!videos.length) {
                status.textContent = 'Checking Jira attachments…';
                const data = await request('list', {}, signal);
                if (signal.aborted) return;
                videos = data.videos;
                if (!videos.length) {
                    throw new Error(mode === 'poster'
                        ? 'No supported poster image (PNG/JPG/WebP) found in Jira.'
                        : 'No supported video attachment found. Check the Jira issue for a video file.');
                }
                picker.replaceChildren(...videos.map(video => new Option(video.filename + ' · ' +
                    (video.size / 1048576).toFixed(1) + ' MB', video.id)));
                picker.hidden = false;
                if (videos.length > 1) {
                    picker.selectedIndex = -1;
                    status.textContent = mode === 'poster'
                        ? 'Select the poster to review, then choose Run AI Poster QC.'
                        : 'Select the version to review, then choose Run AI QC.';
                    return;
                }
            }
            const video = videos.find(file => file.id === picker.value);
            if (!video) throw new Error(mode === 'poster' ? 'Select a poster first.' : 'Select a video first.');
            const checks = (previewChecks || Array.from(document.querySelectorAll('#qc-checklist-grid input[name="qc_item"]')))
                .filter(check => !check.value.startsWith('Final Approval|'));
            const data = { attachment: video.id, checklist: checks.map(check => check.value) };
            status.textContent = mode === 'poster' ? 'Sending the Jira poster to Gemini…' : 'Sending the Jira video to Gemini…';
            const job = await request('start', data, signal);
            if (signal.aborted) return;
            let report;
            if (Array.isArray(job.findings)) {
                report = job;
            } else {
                status.textContent = 'Reviewing the video and audio…';
                do {
                    await new Promise(resolve => setTimeout(resolve, 4000));
                    if (signal.aborted) return;
                    report = await request('status', { ...data, token: job.token }, signal);
                } while (report.processing && !signal.aborted);
            }
            if (signal.aborted) return;
            showFindings(report, video, checks, signal);
            run.hidden = true;
        } catch (error) {
            if (!signal.aborted) {
                status.textContent = error.message;
                if (/Verify your email/i.test(error.message) && typeof window.sendOneDeskEmailVerification === 'function') {
                    const verifyBtn = button('Send verification email', async () => {
                        verifyBtn.disabled = true;
                        verifyBtn.textContent = 'Sending…';
                        try {
                            await window.sendOneDeskEmailVerification();
                            status.textContent = 'Verification email sent! Open the link in your inbox, then sign out and sign back in.';
                        } catch (sendErr) {
                            status.textContent = 'Could not send verification email: ' + (sendErr?.message || sendErr);
                        }
                    });
                    status.append(' ', verifyBtn);
                }
            }
        } finally {
            if (!signal.aborted) {
                run.disabled = false;
                picker.disabled = false;
            }
        }
    });
    picker.addEventListener('change', () => {
        if (run.hidden) {
            const selected = picker.value;
            const files = videos;
            const options = Array.from(picker.options);
            reset(issue, mode);
            videos = files;
            picker.replaceChildren(...options);
            picker.value = selected;
            picker.hidden = false;
        }
        status.textContent = '';
    });
    window.OneDeskVideoQC = { reset, openPreview, start: () => run.click() };
})();
