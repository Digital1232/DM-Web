(function () {
    const section = document.getElementById('video-qc');
    if (!section) return;
    const run = document.getElementById('video-qc-run');
    const picker = document.getElementById('video-qc-file');
    const status = document.getElementById('video-qc-status');
    const results = document.getElementById('video-qc-results');
    const player = document.getElementById('video-qc-player');
    let issue = '';
    let videos = [];
    let controller;
    let videoUrl;

    function reset(taskId = '') {
        controller?.abort();
        controller = new AbortController();
        issue = taskId;
        section.hidden = !issue;
        videos = [];
        picker.replaceChildren();
        picker.hidden = true;
        picker.disabled = false;
        run.hidden = false;
        run.disabled = false;
        run.textContent = 'Run AI QC';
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
        if (location.protocol === 'file:') {
            throw new Error('Open One Desk at http://localhost:3000/#qc to use AI QC. Local files cannot connect to the API.');
        }
        const user = window.auth?.currentUser;
        if (!user) throw new Error('Sign in to run AI QC.');
        const token = await user.getIdToken();
        if (signal.aborted || user !== window.auth?.currentUser) throw new Error('Review session changed.');
        const response = await fetch('/api/video-qc', {
            method: 'POST', signal,
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
            body: JSON.stringify({ issue, action, ...data })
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

    function showFindings(report, video, checks, signal) {
        status.textContent = video.filename + ' · ' + report.findings.length + ' suggested issues';
        const accepted = [];
        for (const finding of report.findings) {
            const check = checks[finding.index];
            const row = document.createElement('article');
            row.className = 'rounded-xl border border-slate-200 p-3 text-sm';
            const title = document.createElement('strong');
            title.textContent = check.value.replace('|', ' · ');
            const reason = document.createElement('p');
            reason.textContent = finding.reason;
            const time = Math.floor(finding.seconds / 60) + ':' + String(finding.seconds % 60).padStart(2, '0');
            const seek = button('Play ' + time, async () => {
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
                const line = `${time} · ${check.value.replace('|', ' · ')} — ${finding.reason}`;
                accepted.push(line);
                const notes = document.getElementById('qc-notes');
                notes.value = [notes.value, video.filename + ' · ' + time + ' · ' + finding.reason].filter(Boolean).join('\n');
                notes.dispatchEvent(new Event('input', { bubbles: true }));
                row.replaceChildren(title, reason, seek, document.createTextNode('Added to report'));
            });
            row.append(title, reason, seek, accept, button('Dismiss', () => row.remove()));
            results.append(row);
        }
        const postJira = document.createElement('button');
        postJira.type = 'button';
        postJira.className = 'rounded-xl bg-emerald-600 text-white px-4 py-2 font-bold text-sm';
        postJira.textContent = 'Post QC corrections to Jira comments';
        postJira.addEventListener('click', async () => {
            if (postJira.disabled) return;
            const notesText = (document.getElementById('qc-notes')?.value || '').trim();
            const bodyLines = accepted.length ? accepted : (notesText ? [notesText] : []);
            if (!bodyLines.length) {
                status.textContent = 'Click "Add to report" on at least one finding (or enter QC notes) first.';
                return;
            }
            const reviewer = window.auth?.currentUser?.email || 'reviewer';
            const comment = [
                `AI Video QC Corrections (${video.filename}) — reviewed by ${reviewer}`,
                ...bodyLines.map(line => '• ' + line)
            ].join('\n');
            postJira.disabled = true;
            postJira.textContent = 'Posting to Jira…';
            try {
                await request('comment', { comment }, signal);
                if (signal.aborted) return;
                postJira.textContent = 'Posted to Jira';
                status.textContent = `QC corrections posted to Jira comments on ${issue}.`;
            } catch (error) {
                if (!signal.aborted) {
                    postJira.disabled = false;
                    postJira.textContent = 'Post QC corrections to Jira comments';
                    status.textContent = error.message;
                }
            }
        });
        results.append(postJira);
        const limitations = document.createElement('p');
        limitations.className = 'text-xs text-slate-500';
        limitations.textContent = ['Check the video manually before approval.', ...report.limitations].join(' ');
        results.append(limitations);
    }

    run.addEventListener('click', async () => {
        if (!issue || run.disabled) return;
        const signal = controller.signal;
        run.disabled = true;
        picker.disabled = true;
        try {
            if (!videos.length) {
                status.textContent = 'Checking Jira attachments…';
                const data = await request('list', {}, signal);
                if (signal.aborted) return;
                videos = data.videos;
                if (!videos.length) throw new Error('No supported video attachment found. Check the Jira issue for a video file.');
                picker.replaceChildren(...videos.map(video => new Option(video.filename + ' · ' +
                    (video.size / 1048576).toFixed(1) + ' MB', video.id)));
                picker.hidden = false;
                if (videos.length > 1) {
                    picker.selectedIndex = -1;
                    status.textContent = 'Select the version to review, then choose Run AI QC.';
                    return;
                }
            }
            const video = videos.find(file => file.id === picker.value);
            if (!video) throw new Error('Select a video first.');
            const checks = Array.from(document.querySelectorAll('#qc-checklist-grid input[name="qc_item"]'))
                .filter(check => !check.value.startsWith('Final Approval|'));
            const data = { attachment: video.id, checklist: checks.map(check => check.value) };
            status.textContent = 'Sending the Jira video to Gemini…';
            const job = await request('start', data, signal);
            if (signal.aborted) return;
            status.textContent = 'Reviewing the video and audio…';
            let report;
            do {
                await new Promise(resolve => setTimeout(resolve, 4000));
                if (signal.aborted) return;
                report = await request('status', { ...data, token: job.token }, signal);
            } while (report.processing && !signal.aborted);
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
            reset(issue);
            videos = files;
            picker.replaceChildren(...options);
            picker.value = selected;
            picker.hidden = false;
        }
        status.textContent = '';
    });
    window.OneDeskVideoQC = { reset, start: () => run.click() };
})();
