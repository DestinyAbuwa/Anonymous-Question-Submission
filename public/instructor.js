const urlParams = new URLSearchParams(window.location.search);
const classId = urlParams.get('classId');
let activeSessionId = null;
let currentTagFilter = null;
let feedRequestId = 0;      // Ignores stale responses when several refreshes overlap
let feedHasLoaded = false;  // Skeletons only show before the first successful load

// The server rejects socket connections without a valid login token
const socket = io({ auth: { token: localStorage.getItem("token") } });
socket.on("connect_error", (err) => {
    if (err && err.message === "unauthorized") window.redirectToLogin();
});

// ==========================================
// ICONS
// ==========================================
const ICONS = {
    board: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="empty-state-icon" aria-hidden="true"><rect width="20" height="14" x="2" y="7" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>',
    alert: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="empty-state-icon" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>',
    user: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    pin: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.6V6a3 3 0 0 0-6 0v4.6a2 2 0 0 1-1.11 1.95l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>',
    up: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>',
    check: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
    qr: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="5" height="5" x="3" y="3" rx="1"/><rect width="5" height="5" x="16" y="3" rx="1"/><rect width="5" height="5" x="3" y="16" rx="1"/><path d="M21 16h-3a2 2 0 0 0-2 2v3"/><path d="M21 21v.01"/><path d="M12 7v3a2 2 0 0 1-2 2H7"/><path d="M3 12h.01"/><path d="M12 3h.01"/><path d="M12 16v.01"/><path d="M16 12h1"/><path d="M21 12v.01"/><path d="M12 21v-1"/></svg>',
    edit: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
    copy: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>',
    trash: '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    mic: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="22"/></svg>'
};

// ==========================================
// API HELPER
// ==========================================
// Adds the auth header, parses JSON safely, and never throws on HTTP errors.
// Returns { ok, status, data }; network failures return { ok: false, status: 0 }.
async function api(url, { method = 'GET', body } = {}) {
    const headers = { 'Authorization': `Bearer ${localStorage.getItem('token')}` };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    try {
        const response = await fetch(url, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined
        });
        let data = null;
        try { data = await response.json(); } catch { /* empty or non-JSON body */ }
        return { ok: response.ok, status: response.status, data };
    } catch (error) {
        console.error(`Network error calling ${url}:`, error);
        return { ok: false, status: 0, data: null };
    }
}

function errorMessage(result, fallback) {
    if (result.status === 0) return 'Cannot reach the server. Check your connection.';
    return (result.data && result.data.error) || fallback;
}

// ==========================================
// SOCKET EVENTS
// ==========================================
// Re-join the room after a reconnect (e.g. the server restarted mid-class)
socket.on('connect', () => {
    if (activeSessionId) socket.emit('joinSession', activeSessionId);
});

socket.on('updateFeed', () => {
    if (activeSessionId) fetchQuestions();
});

socket.on('newQuestion', (data) => {
    if (!activeSessionId || !data || String(data.session_id) !== String(activeSessionId)) return;
    if (!document.hidden) return; // Instructor is already looking at the dashboard
    fireAlerts(data.snippet);
});

socket.on('sessionAutoStarted', (startedClassId) => {
    if (String(startedClassId) === String(classId)) {
        showToast('Scheduled session is starting!', 'success');
        setTimeout(() => window.location.reload(), 1500);
    }
});

// Server closed the session (e.g. scheduled end_time passed): lock the dashboard without a refresh.
// Skipped while this tab is ending it manually, since endSession() handles that path itself.
let endingManually = false;
socket.on('sessionEnded', () => {
    if (!activeSessionId || endingManually) return;
    resetToEndedState();
    showToast('Scheduled session ended. Submissions paused.', 'info');
});

socket.on('participantCount', (count) => {
    const badge = document.getElementById('live-count-badge');
    const countText = document.getElementById('participant-count');
    if (badge && countText) {
        badge.hidden = false;
        countText.textContent = Number(count) || 0;
    }
});

// ==========================================
// SMALL HELPERS
// ==========================================
function getAvatar(id) {
    const colors = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#d35400', '#34495e'];
    const color = colors[Number(id) % colors.length] || colors[0];
    return `<div class="avatar" style="background-color: ${color};">${ICONS.user}</div>`;
}

function timeAgo(dateInput) {
    const date = new Date(dateInput);
    if (isNaN(date)) return '';
    const diffInSeconds = Math.floor((Date.now() - date) / 1000);
    if (diffInSeconds < 60) return 'Just now';
    const diffInMinutes = Math.floor(diffInSeconds / 60);
    if (diffInMinutes < 60) return `${diffInMinutes}m ago`;
    const diffInHours = Math.floor(diffInMinutes / 60);
    if (diffInHours < 24) return `${diffInHours}h ago`;
    return date.toLocaleDateString();
}

// "13:22:00" -> "1:22 PM"; returns '' for missing/invalid values
function formatTime(value) {
    const match = typeof value === 'string' && value.match(/^(\d{1,2}):(\d{2})/);
    if (!match) return '';
    const hours = Number(match[1]);
    const suffix = hours >= 12 ? 'PM' : 'AM';
    const h12 = hours % 12 === 0 ? 12 : hours % 12;
    return `${h12}:${match[2]} ${suffix}`;
}

// "M,W,F" -> "Mon · Wed · Fri"; returns '' for missing values
const DAY_NAMES = { M: 'Mon', T: 'Tue', W: 'Wed', Th: 'Thu', F: 'Fri', Sa: 'Sat', Su: 'Sun' };
function formatDays(value) {
    if (!value) return '';
    return String(value).split(',').map(d => DAY_NAMES[d.trim()] || '').filter(Boolean).join(' · ');
}

function emptyStateHTML(icon, title, text, extra = '') {
    return `
        <div class="empty-state">
            ${icon}
            <h3>${escapeHTML(title)}</h3>
            <p>${escapeHTML(text)}</p>
            ${extra}
        </div>`;
}

// Header line: "Join Code: ABC123 [Copy] [Share]". Also re-rendered after a new code is created.
let currentJoinCode = '';
function renderJoinCode(joinCode) {
    currentJoinCode = joinCode;
    const code = document.getElementById('class-join-code');
    code.innerHTML = `Join Code: <span class="join-code-value"></span>
        <button type="button" class="copy-code-btn" data-copy-code aria-label="Copy join code">${ICONS.copy} Copy</button>
        <button type="button" class="copy-code-btn" data-share aria-label="Show join link and QR code">${ICONS.qr} Share / QR</button>`;
    code.querySelector('.join-code-value').textContent = joinCode;
    code.querySelector('[data-copy-code]').addEventListener('click', (event) => copyJoinCode(currentJoinCode, event.currentTarget));
    code.querySelector('[data-share]').addEventListener('click', openShareModal);
}

// ==========================================
// SHARE MODAL: join link, QR code, new join code
// ==========================================
async function openShareModal() {
    const modal = document.getElementById('share-modal');
    const qr = document.getElementById('share-qr');
    qr.removeAttribute('src');
    document.getElementById('share-code').textContent = currentJoinCode;
    document.getElementById('share-link').value = 'Loading…';
    modal.style.display = 'flex';

    const result = await api(`/api/classes/${encodeURIComponent(classId)}/join-link`);
    if (!result.ok || !result.data) {
        modal.style.display = 'none';
        return showToast(errorMessage(result, "Couldn't create the join link."), 'error');
    }
    qr.src = result.data.qr; // data:image/svg+xml, allowed by the CSP's img-src
    document.getElementById('share-link').value = result.data.url;
    document.getElementById('share-code').textContent = result.data.join_code;
}

function closeShareModal() {
    document.getElementById('share-modal').style.display = 'none';
}

async function copyShareLink(event) {
    const link = document.getElementById('share-link').value;
    if (!/^https?:\/\//.test(link)) return;
    const button = event.currentTarget;
    if (!(await copyToClipboard(link))) return showToast("Couldn't copy the link.", 'error');
    showToast('Join link copied!', 'success');
    button.textContent = 'Copied';
    setTimeout(() => { button.textContent = 'Copy link'; }, 1500);
}

function confirmRegenerateCode() {
    showConfirmModal(
        `Replace join code ${currentJoinCode}? The old code and link stop working right away. Students already in the class stay in it.`,
        regenerateJoinCode,
        'Get new code'
    );
}

async function regenerateJoinCode() {
    const result = await api(`/api/classes/${encodeURIComponent(classId)}/join-code`, { method: 'POST' });
    if (!result.ok || !result.data) return showToast(errorMessage(result, "Couldn't create a new join code."), 'error');
    renderJoinCode(result.data.join_code);
    showToast(`New join code: ${result.data.join_code}`, 'success');
    if (document.getElementById('share-modal').style.display === 'flex') openShareModal(); // Refresh the QR
}

async function copyJoinCode(code, button) {
    if (!(await copyToClipboard(code))) return showToast(`Couldn't copy. The join code is ${code}.`, 'error');
    showToast(`Join code ${code} copied!`, 'success');
    // Brief "Copied" state on the button itself
    button.classList.add('copied');
    button.lastChild.textContent = ' Copied';
    setTimeout(() => {
        button.classList.remove('copied');
        button.lastChild.textContent = ' Copy';
    }, 1500);
}

function setBusy(button, busy) {
    if (button) button.disabled = busy;
}

// ==========================================
// TIME PICKERS (built on createDropdown from dropdown.js)
// ==========================================
// Each [data-time-picker] holds a hidden input with the value as 24-hour "HH:MM" and a button that
// shows it as "1:22 PM". End pickers name their start input in data-start-input.
const TIME_FIRST = 7 * 60;       // 7:00 AM
const TIME_LAST = 21 * 60 + 30;  // 9:30 PM
const TIME_STEP = 15;
const CLASS_LENGTHS = [50, 75];  // Suggested end times, in minutes after the start
const CLOCK_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>';

const toMinutes = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const toHHMM = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

// Reads a typed time: "1:22 PM", "1:22pm", "1 pm" or 24-hour "13:22".
// Returns { value: "HH:MM" } or { error }.
function parseTypedTime(text) {
    const match = text.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(?:([ap])\.?m?\.?)?$/i);
    const invalid = { error: 'Enter a time like 1:22 PM.' };
    if (!match || (!match[2] && !match[3])) return invalid;
    let hours = Number(match[1]);
    const minutes = Number(match[2] || 0);
    if (minutes > 59) return invalid;
    if (match[3]) {
        if (hours < 1 || hours > 12) return invalid;
        hours = (hours % 12) + (match[3].toLowerCase() === 'p' ? 12 : 0);
    } else {
        if (hours > 23) return invalid;
        if (hours >= 1 && hours <= 12) return { error: 'Add AM or PM.' }; // "1:22" could be either
    }
    return { value: toHHMM(hours * 60 + minutes) };
}

// Sets a picker's value ("HH:MM", or '' to clear) and updates its button
function setTimeValue(input, value) {
    const root = input.closest('[data-time-picker]');
    const trigger = root.querySelector('.time-trigger');
    const text = formatTime(value);
    input.value = value;
    trigger.innerHTML = `<span>${text || 'Set time'}</span>${CLOCK_ICON}`;
    trigger.classList.toggle('is-empty', !text);
    trigger.setAttribute('aria-label', `${root.dataset.label}: ${text || 'not set'}`);
}

function initTimePicker(root) {
    const input = root.querySelector('input[type="hidden"]');
    const trigger = root.querySelector('.time-trigger');
    const startInput = root.dataset.startInput ? document.getElementById(root.dataset.startInput) : null;
    const customId = `${input.id}-custom`;

    const slots = [];
    for (let m = TIME_FIRST; m <= TIME_LAST; m += TIME_STEP) slots.push(toHHMM(m));

    root.insertAdjacentHTML('beforeend', `
        <div class="dropdown-menu time-menu" role="dialog" aria-label="${root.dataset.label}" tabindex="-1" hidden>
            <div class="time-suggestions" role="group" aria-label="Suggested end times" hidden></div>
            <div class="time-options" role="listbox" aria-label="${root.dataset.label}" tabindex="-1">
                ${slots.map(t => `<button type="button" class="dropdown-option" role="option" data-time="${t}" tabindex="-1">${formatTime(t)}</button>`).join('')}
            </div>
            <div class="time-custom">
                <label for="${customId}">Custom time</label>
                <div class="time-custom-row">
                    <input type="text" id="${customId}" placeholder="1:22 PM" maxlength="10" autocomplete="off"
                        aria-describedby="${customId}-error">
                    <button type="button" class="time-custom-set">Set</button>
                </div>
                <small id="${customId}-error" class="time-custom-error" role="alert"></small>
            </div>
        </div>`);
    const menu = root.querySelector('.time-menu');
    const list = menu.querySelector('.time-options');
    const suggestions = menu.querySelector('.time-suggestions');
    const customInput = document.getElementById(customId);
    const customError = document.getElementById(`${customId}-error`);

    // Fixed position, so the edit dialog's scroll area can't cut the menu off
    const place = () => {
        const button = trigger.getBoundingClientRect();
        const gap = 6;
        const below = button.bottom + gap;
        const fitsBelow = below + menu.offsetHeight <= document.documentElement.clientHeight - gap;
        const top = fitsBelow ? below : button.top - gap - menu.offsetHeight;
        const left = Math.min(button.left, document.documentElement.clientWidth - menu.offsetWidth - gap);
        // An animated ancestor (.layout-container) makes "fixed" relative to itself instead of the
        // screen, so measure where 0,0 really is and subtract it
        menu.style.top = menu.style.left = '0px';
        const origin = menu.getBoundingClientRect();
        menu.style.top = `${Math.max(gap, Math.min(top, document.documentElement.clientHeight - menu.offsetHeight - gap)) - origin.top}px`;
        menu.style.left = `${Math.max(gap, left) - origin.left}px`;
    };

    const renderSuggestions = () => {
        const start = startInput?.value ? toMinutes(startInput.value) : null;
        const ends = start === null ? [] : CLASS_LENGTHS.filter(length => start + length < 24 * 60);
        suggestions.innerHTML = ends.map(length => {
            const time = toHHMM(start + length);
            return `<button type="button" class="dropdown-option time-suggestion" data-time="${time}" tabindex="-1"><span class="time-badge">+${length}m</span>${formatTime(time)}</button>`;
        }).join('');
        suggestions.hidden = ends.length === 0;
        return ends.length ? start + ends[0] : null;
    };

    const dropdown = createDropdown(root, trigger, menu, () => {
        const suggested = renderSuggestions();
        const options = [...list.children];
        options.forEach(o => o.setAttribute('aria-selected', String(o.dataset.time === input.value)));
        const selected = options.find(o => o.dataset.time === input.value);
        customInput.value = input.value && !selected ? formatTime(input.value) : ''; // e.g. 1:22 PM
        customError.textContent = '';
        place();

        // Scroll to the current value, else the suggested end, else the start time
        const target = input.value ? toMinutes(input.value) : suggested ?? (startInput?.value ? toMinutes(startInput.value) : TIME_FIRST);
        const nearest = options.findLast(o => toMinutes(o.dataset.time) <= target) || options[0];
        list.scrollTop = nearest.offsetTop - list.offsetTop;
        const focusTarget = selected || (!input.value && suggestions.querySelector('button')) || nearest;
        focusTarget.focus({ preventScroll: true });
    });

    const choose = (value) => {
        setTimeValue(input, value);
        dropdown.close(true);
    };
    const chooseCustom = () => {
        const { value, error } = parseTypedTime(customInput.value);
        if (value) return choose(value);
        customError.textContent = error;
        place();
        customInput.focus();
    };

    menu.addEventListener('click', (event) => {
        const option = event.target.closest('[data-time]');
        if (option) choose(option.dataset.time);
        else if (event.target.closest('.time-custom-set')) chooseCustom();
    });
    customInput.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault(); // Don't submit the edit form
        chooseCustom();
    });
    const follow = (event) => {
        if (!menu.hidden && event.target !== list) place();
    };
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);

    setTimeValue(input, input.value);
}

// ==========================================
// PAGE INIT
// ==========================================
document.addEventListener('DOMContentLoaded', async () => {
    const role = localStorage.getItem('role');
    const token = localStorage.getItem('token');
    if (!token || role !== 'instructor') return window.location.href = '/login';

    if (!classId) {
        showToast('No class selected!', 'error');
        setTimeout(() => window.location.href = '/dashboard', 1500);
        return;
    }

    document.querySelectorAll('#schedule-days .tag-toggle').forEach(btn => {
        btn.addEventListener('click', () => {
            const selected = btn.classList.toggle('selected');
            btn.setAttribute('aria-pressed', String(selected));
        });
    });

    initSortControl(fetchQuestions);
    document.querySelectorAll('[data-time-picker]').forEach(initTimePicker);
    document.getElementById('export-csv-btn').addEventListener('click', exportSessionCsv);
    document.getElementById('start-session-btn').addEventListener('click', startSession);
    document.getElementById('schedule-session-btn').addEventListener('click', scheduleSession);
    document.getElementById('end-session-btn').addEventListener('click', endSession);
    document.getElementById('clear-filter-btn').addEventListener('click', clearTagFilter);
    document.getElementById('questions-container').addEventListener('click', handleFeedClick);
    document.getElementById('session-history-container').addEventListener('click', (event) => {
        const button = event.target.closest('[data-export-id]');
        if (button) downloadSessionCsv(button.dataset.exportId, button);
    });
    document.getElementById('schedules-container').addEventListener('click', (event) => {
        const editButton = event.target.closest('[data-edit-schedule]');
        if (editButton) return openEditSchedule(editButton.dataset.editSchedule);
        const button = event.target.closest('[data-delete-schedule]');
        if (button) confirmDeleteSchedule(button);
    });
    document.getElementById('confirm-cancel-btn').addEventListener('click', hideConfirmModal);

    // Share / QR modal
    document.getElementById('close-share-btn').addEventListener('click', closeShareModal);
    document.getElementById('copy-link-btn').addEventListener('click', copyShareLink);
    document.getElementById('regenerate-code-btn').addEventListener('click', confirmRegenerateCode);

    // Roster
    document.getElementById('roster-filter').addEventListener('input', filterRoster);
    document.getElementById('roster-container').addEventListener('click', (event) => {
        const button = event.target.closest('[data-remove-student]');
        if (button) confirmRemoveStudent(button);
    });

    // Edit schedule modal
    document.getElementById('edit-schedule-form').addEventListener('submit', saveSchedule);
    document.getElementById('cancel-edit-schedule-btn').addEventListener('click', closeEditSchedule);
    document.querySelectorAll('#edit-schedule-days .tag-toggle').forEach(btn => {
        btn.addEventListener('click', () => btn.setAttribute('aria-pressed', String(btn.classList.toggle('selected'))));
    });

    // Polls
    document.getElementById('poll-form').addEventListener('submit', launchPoll);
    document.getElementById('add-poll-option-btn').addEventListener('click', () => {
        addPollOptionInput();
        document.querySelector('#poll-option-inputs .poll-option-input:last-child input').focus();
    });
    document.getElementById('poll-option-inputs').addEventListener('click', (event) => {
        const button = event.target.closest('[data-remove-option]');
        if (!button) return;
        button.closest('.poll-option-input').remove();
        syncPollOptionInputs();
    });
    document.getElementById('instructor-polls-container').addEventListener('click', handlePollAction);
    resetPollForm();

    // Escape closes whichever dialog is open
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        hideConfirmModal();
        closeShareModal();
        closeEditSchedule();
    });
    initNotificationSettings();

    showFeedSkeleton();
    loadClassDetails();
    loadSchedules();
    loadSessionHistory();
    loadRoster();
    await recoverActiveSession();
    if (!activeSessionId) renderStartPrompt();
});

async function loadClassDetails() {
    const result = await api(`/api/classes/${encodeURIComponent(classId)}`);
    const title = document.getElementById('class-title');
    const code = document.getElementById('class-join-code');

    if (result.ok && result.data) {
        title.textContent = result.data.class_name;
        renderJoinCode(result.data.join_code);
    } else {
        title.textContent = result.status === 404 ? 'Class not found' : 'Class unavailable';
        code.textContent = '';
        showToast(errorMessage(result, 'Failed to load class details.'), 'error');
    }
}

// ==========================================
// SESSION STATE
// ==========================================
function showActiveSessionUI(sessionName) {
    document.getElementById('start-session-panel').hidden = true;
    document.getElementById('active-session-panel').hidden = false;
    document.getElementById('current-session-name').textContent = sessionName;
    setExportSession(activeSessionId);
    loadInstructorPolls(); // Shows the Live Polls panel
}

// ==========================================
// CSV EXPORT
// ==========================================
// Remembers the most recent session (even after it ends) so questions can be exported after class
let exportSessionId = null;

function setExportSession(sessionId) {
    exportSessionId = sessionId;
    document.getElementById('export-csv-btn').hidden = !exportSessionId;
}

// Pulls the filename out of Content-Disposition, preferring the UTF-8 filename* form
function filenameFromDisposition(header, fallback) {
    if (!header) return fallback;
    const utf8 = header.match(/filename\*=UTF-8''([^;]+)/i);
    if (utf8) {
        try { return decodeURIComponent(utf8[1]); } catch { /* fall through */ }
    }
    const plain = header.match(/filename="([^"]+)"/i);
    return plain ? plain[1] : fallback;
}

// Feed header button: exports the current (or just-ended) session
function exportSessionCsv() {
    if (!exportSessionId) return showToast('Start a session before exporting questions.', 'info');
    return downloadSessionCsv(exportSessionId, document.getElementById('export-csv-btn'));
}

// Shared by the feed header button and the Past Sessions list
async function downloadSessionCsv(sessionId, button) {
    setBusy(button, true);
    startLoader();
    try {
        // Not using api(): that helper parses JSON, and this response is a file
        const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/export`, {
            headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
        });

        if (response.status === 204) {
            return showToast('No questions in this session yet, so there is nothing to export.', 'info');
        }
        if (!response.ok) {
            let data = null;
            try { data = await response.json(); } catch { /* non-JSON error */ }
            return showToast(errorMessage({ status: response.status, data }, 'Failed to export questions.'), 'error');
        }

        const blob = await response.blob();
        const filename = filenameFromDisposition(
            response.headers.get('Content-Disposition'),
            `session-${sessionId}-questions.csv`
        );

        // Trigger the browser download, then free the object URL
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);

        showToast('CSV downloaded.', 'success');
    } catch (error) {
        console.error('CSV export failed:', error);
        showToast('Cannot reach the server. Check your connection.', 'error');
    } finally {
        setBusy(button, false);
        stopLoader();
    }
}

function showStartSessionUI() {
    document.getElementById('start-session-panel').hidden = false;
    document.getElementById('active-session-panel').hidden = true;
    document.getElementById('live-count-badge').hidden = true;
}

async function recoverActiveSession() {
    const result = await api(`/api/classes/${encodeURIComponent(classId)}/active-session`);
    if (!result.ok) {
        showToast(errorMessage(result, 'Could not check for an active session.'), 'error');
        return;
    }
    if (result.data && result.data.active && result.data.session) {
        activeSessionId = result.data.session.session_id;
        socket.emit('joinSession', activeSessionId);
        showActiveSessionUI(result.data.session.session_name);
        showToast(`Rejoined active session: ${result.data.session.session_name}`, 'success');
        fetchQuestions();
    }
}

async function startSession() {
    const input = document.getElementById('session-name-input');
    const sessionName = input.value.trim() || 'Live Session';
    if (sessionName.length > 100) return showToast('Session topic must be 100 characters or fewer.', 'error');

    const button = document.getElementById('start-session-btn');
    setBusy(button, true);
    startLoader();
    try {
        const result = await api('/api/sessions/start', {
            method: 'POST',
            body: { class_id: classId, session_name: sessionName }
        });

        if (!result.ok) return showToast(errorMessage(result, 'Failed to start session.'), 'error');

        activeSessionId = result.data.session_id;
        socket.emit('joinSession', activeSessionId);
        showActiveSessionUI(sessionName);
        input.value = '';
        feedHasLoaded = false;
        showFeedSkeleton();
        showToast('Live session started!', 'success');
        fetchQuestions();
        loadSessionHistory();
    } finally {
        setBusy(button, false);
        stopLoader();
    }
}

async function endSession() {
    if (!activeSessionId) return;
    endingManually = true;
    const button = document.getElementById('end-session-btn');
    setBusy(button, true);
    startLoader();
    try {
        const result = await api(`/api/sessions/${activeSessionId}/end`, { method: 'PATCH' });
        if (!result.ok) return showToast(errorMessage(result, 'Failed to end session.'), 'error');

        resetToEndedState();
        showToast('Session closed. Submissions paused.', 'info');
    } finally {
        endingManually = false;
        setBusy(button, false);
        stopLoader();
    }
}

// Shared by the End button and the server's sessionEnded event (scheduled auto-end)
function resetToEndedState() {
    activeSessionId = null;
    feedHasLoaded = false;
    stopTitleBlink();
    showStartSessionUI();
    renderStartPrompt();
    loadSchedules(); // An auto-started schedule returns to "upcoming"
    loadSessionHistory(); // Final question counts for the session that just ended
    loadInstructorPolls(); // No session: hides the Live Polls panel
}

// ==========================================
// QUESTION FEED
// ==========================================
function showFeedSkeleton() {
    document.getElementById('questions-container').innerHTML =
        '<div class="skeleton-box skeleton-card"></div>'.repeat(3);
}

function renderStartPrompt() {
    document.getElementById('questions-container').innerHTML =
        emptyStateHTML(ICONS.board, 'Start a Session', "Click 'Start Live' to open the floor to student questions.");
}

function setTagFilter(tag) {
    currentTagFilter = tag;
    document.getElementById('active-filters').hidden = false;
    const badge = document.getElementById('current-filter-badge');
    badge.textContent = tag;
    badge.setAttribute('data-tag', tag);
    fetchQuestions();
}

function clearTagFilter() {
    currentTagFilter = null;
    document.getElementById('active-filters').hidden = true;
    fetchQuestions();
}

async function fetchQuestions() {
    if (!activeSessionId) return;
    const container = document.getElementById('questions-container');
    const requestId = ++feedRequestId;

    if (!feedHasLoaded) showFeedSkeleton();

    const result = await api(`/api/questions/${activeSessionId}?sort=${feedSort}`);
    if (requestId !== feedRequestId || !activeSessionId) return; // A newer refresh is in flight

    if (!result.ok || !Array.isArray(result.data)) {
        if (!feedHasLoaded) {
            container.innerHTML = emptyStateHTML(ICONS.alert, "Couldn't load questions",
                errorMessage(result, 'Something went wrong while syncing the feed.'),
                '<button type="button" class="action-btn" data-action="retry">Try again</button>');
        } else {
            showToast(errorMessage(result, 'Failed to sync questions.'), 'error');
        }
        return;
    }

    feedHasLoaded = true;
    // Answered questions go in a collapsible section (with Reopen) instead of disappearing
    const answered = result.data.filter(q => q.status === 'Answered');
    let questions = result.data.filter(q => q.status !== 'Answered');
    if (currentTagFilter) {
        questions = questions.filter(q => q.tags && q.tags.split(',').includes(currentTagFilter));
    }

    const answeredHTML = answered.length > 0
        ? `<details class="answered-section" ${answeredOpen ? 'open' : ''}>
                <summary>Answered (${answered.length})</summary>
                ${answered.map(renderQuestionCard).join('')}
            </details>`
        : '';

    if (questions.length === 0) {
        container.innerHTML = (currentTagFilter
            ? emptyStateHTML(ICONS.board, 'No matching questions', `No open questions are tagged "${currentTagFilter}".`)
            : emptyStateHTML(ICONS.board, answered.length > 0 ? 'All caught up' : 'Waiting for questions...',
                answered.length > 0 ? 'Every question so far has been answered.' : 'Questions will appear here as soon as students submit them.'))
            + answeredHTML;
        return;
    }

    container.innerHTML = questions.map(renderQuestionCard).join('') + answeredHTML;
}

// Remembers whether the Answered section is expanded across live re-renders
// ("toggle" doesn't bubble, so listen in the capture phase)
let answeredOpen = false;
document.addEventListener('toggle', (event) => {
    if (event.target.classList && event.target.classList.contains('answered-section')) answeredOpen = event.target.open;
}, true);

function renderQuestionCard(q) {
    const id = Number(q.question_id);
    const isLive = q.status === 'Displayed';
    const tags = q.tags ? q.tags.split(',') : [];
    if (q.status === 'Answered') return renderAnsweredCard(q, id, tags);

    const tagsHTML = tags.map(tag => {
        const safe = escapeHTML(tag);
        return `<button type="button" class="tag-badge is-clickable" data-action="filter" data-tag="${safe}">${safe}</button>`;
    }).join(' ');

    const liveBadge = isLive
        ? '<span class="status-pill live inline"><span class="status-dot"></span>Answering Live</span>'
        : '';
    const pinnedLabel = q.is_pinned ? `<span class="pinned-label">${ICONS.pin} Pinned</span>` : '';

    return `
        <div class="question-card ${q.is_pinned ? 'pinned' : ''}">
            <div class="question-header">
                <div class="question-meta">
                    ${getAvatar(id)}
                    ${pinnedLabel}
                    <span class="question-time">${escapeHTML(timeAgo(q.timestamp))}</span>
                    <span class="upvote-pill" title="Upvotes">${ICONS.up} ${Number(q.upvotes) || 0}</span>
                </div>
                <div class="question-tags">${tagsHTML}</div>
            </div>
            <div class="question-content">${liveBadge}${escapeHTML(q.content)}</div>
            <div class="question-actions">
                <button type="button" class="mark-answered-btn" data-action="answer" data-id="${id}">
                    ${ICONS.check} Answered
                </button>
                <button type="button" class="action-btn ${isLive ? 'is-on' : ''}" data-action="live" data-id="${id}" data-status="${isLive ? 'Pending' : 'Displayed'}">
                    ${ICONS.mic} ${isLive ? 'Stop Live' : 'Answer Live'}
                </button>
                <button type="button" class="action-btn" data-action="pin" data-id="${id}">
                    ${ICONS.pin} ${q.is_pinned ? 'Unpin' : 'Pin'}
                </button>
                <button type="button" class="action-btn action-btn-danger" data-action="remove" data-id="${id}"
                    title="Hide this question from everyone">
                    ${ICONS.trash} Remove
                </button>
            </div>
        </div>`;
}

function renderAnsweredCard(q, id, tags) {
    const tagsHTML = tags.map(tag => `<span class="tag-badge" data-tag="${escapeHTML(tag)}">${escapeHTML(tag)}</span>`).join(' ');
    return `
        <div class="question-card is-answered">
            <div class="question-header">
                <div class="question-meta">
                    ${getAvatar(id)}
                    <span class="question-time">${escapeHTML(timeAgo(q.timestamp))}</span>
                    <span class="upvote-pill" title="Upvotes">${ICONS.up} ${Number(q.upvotes) || 0}</span>
                </div>
                <div class="question-tags">${tagsHTML}</div>
            </div>
            <div class="question-content">${escapeHTML(q.content)}</div>
            <div class="question-actions">
                <button type="button" class="action-btn" data-action="live" data-id="${id}" data-status="Pending"
                    title="Move it back to the open questions">Reopen</button>
            </div>
        </div>`;
}

// One delegated listener for every button in the feed (no inline onclick with user data)
async function handleFeedClick(event) {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const { action, id, tag, status } = button.dataset;

    if (action === 'filter') return setTagFilter(tag);
    if (action === 'retry') return fetchQuestions();

    const routes = {
        answer: { url: `/api/questions/${id}/answer`, success: 'Question marked answered!' },
        live: { url: `/api/questions/${id}/live`, body: { status } },
        pin: { url: `/api/questions/${id}/pin` },
        remove: { url: `/api/questions/${id}/remove`, success: 'Question removed.' }
    };
    const route = routes[action];
    if (!route) return;

    if (action === 'remove' && !button.dataset.confirmed) {
        return showConfirmModal(
            "Remove this question? It disappears from every student's feed. It stays in the CSV export, marked Removed.",
            () => { button.dataset.confirmed = '1'; handleFeedClick({ target: button }); },
            'Remove'
        );
    }

    setBusy(button, true);
    const result = await api(route.url, { method: 'PATCH', body: route.body });
    setBusy(button, false);

    if (!result.ok) return showToast(errorMessage(result, 'Failed to update question.'), 'error');
    if (route.success) showToast(route.success, 'success');
    fetchQuestions();
}

// ==========================================
// UPCOMING SCHEDULES SIDEBAR
// ==========================================
async function loadSchedules() {
    const container = document.getElementById('schedules-container');
    container.innerHTML = '<div class="skeleton-box skeleton-line"></div>'.repeat(2);

    const result = await api('/api/instructor/schedules');
    if (!result.ok || !Array.isArray(result.data)) {
        container.innerHTML = `
            <div class="inline-error">
                <p>${escapeHTML(errorMessage(result, "Couldn't load schedules."))}</p>
                <button type="button" class="action-btn" id="retry-schedules">Retry</button>
            </div>`;
        document.getElementById('retry-schedules').addEventListener('click', loadSchedules);
        return;
    }

    // Server already excludes one-off live sessions; guard anyway in case of old rows
    const schedules = result.data.filter(s => s.recurring_days && s.start_time);
    loadedSchedules.clear();
    schedules.forEach(s => loadedSchedules.set(Number(s.session_id), s));

    if (schedules.length === 0) {
        container.innerHTML = '<div class="empty-state compact"><p>No recurring sessions yet. Pick days and times, then click Schedule.</p></div>';
        return;
    }

    container.innerHTML = `<ul class="schedule-list">${schedules.map(s => {
        const start = formatTime(s.start_time);
        const end = formatTime(s.end_time);
        const timeText = end ? `${start} – ${end}` : `Starts ${start}`;
        const daysText = formatDays(s.recurring_days);
        return `
            <li class="schedule-item">
                <div class="schedule-item-title">
                    <span>${escapeHTML(s.session_name)}</span>
                    <span class="schedule-item-actions">
                        ${s.is_active ? '<span class="schedule-live-tag">Live now</span>' : ''}
                        <button type="button" class="schedule-delete-btn" data-edit-schedule="${Number(s.session_id)}"
                            aria-label="Edit schedule ${escapeHTML(s.session_name)}" title="Edit schedule">${ICONS.edit}</button>
                        <button type="button" class="schedule-delete-btn" data-delete-schedule="${Number(s.session_id)}"
                            data-name="${escapeHTML(s.session_name)}"
                            aria-label="Delete schedule ${escapeHTML(s.session_name)}" title="Delete schedule">${ICONS.trash}</button>
                    </span>
                </div>
                <div class="schedule-item-class">${escapeHTML(s.class_name)}</div>
                <div class="schedule-item-meta">${escapeHTML([daysText, timeText].filter(Boolean).join(' • '))}</div>
            </li>`;
    }).join('')}</ul>`;
}

function confirmDeleteSchedule(button) {
    const name = button.dataset.name || 'this schedule';
    showConfirmModal(
        `Delete the recurring schedule "${name}"? It won't start again. Past meetings and their questions stay under Past Sessions.`,
        () => deleteSchedule(button.dataset.deleteSchedule, button)
    );
}

async function deleteSchedule(scheduleId, button) {
    setBusy(button, true);
    startLoader();
    try {
        const result = await api(`/api/schedules/${encodeURIComponent(scheduleId)}`, { method: 'DELETE' });
        if (!result.ok) return showToast(errorMessage(result, 'Failed to delete schedule.'), 'error');
        showToast('Schedule deleted.', 'success');
        loadSchedules();
        loadSessionHistory();
    } finally {
        setBusy(button, false);
        stopLoader();
    }
}

// Same confirm dialog as the dashboard's class delete (instructor-home.js)
function showConfirmModal(message, onConfirm, yesLabel = 'Yes, Delete') {
    document.getElementById('confirm-message').textContent = message;
    document.getElementById('confirm-yes-btn').textContent = yesLabel;
    document.getElementById('confirm-modal').style.display = 'flex';
    document.getElementById('confirm-yes-btn').onclick = () => {
        hideConfirmModal();
        onConfirm();
    };
}

function hideConfirmModal() {
    document.getElementById('confirm-modal').style.display = 'none';
}

// ==========================================
// PAST SESSIONS SIDEBAR
// ==========================================
function formatDate(iso) {
    const date = new Date(iso);
    return isNaN(date) ? '' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// Dated by when it went live. Older sessions have no started_at, so they're dated by their
// questions; a schedule from before per-meeting sessions holds every meeting, so it can span dates.
function sessionDateText(s) {
    if (s.started_at) return formatDate(s.started_at);
    if (!s.first_question_at) return '';
    const first = formatDate(s.first_question_at);
    const last = formatDate(s.last_question_at);
    return first === last ? first : `${first} – ${last}`;
}

async function loadSessionHistory() {
    const container = document.getElementById('session-history-container');
    if (!container.querySelector('.schedule-list')) {
        container.innerHTML = '<div class="skeleton-box skeleton-line"></div>'.repeat(2);
    }

    const result = await api(`/api/classes/${encodeURIComponent(classId)}/sessions`);
    if (!result.ok || !Array.isArray(result.data)) {
        container.innerHTML = `
            <div class="inline-error">
                <p>${escapeHTML(errorMessage(result, "Couldn't load past sessions."))}</p>
                <button type="button" class="action-btn" id="retry-history">Retry</button>
            </div>`;
        document.getElementById('retry-history').addEventListener('click', loadSessionHistory);
        return;
    }

    if (result.data.length === 0) {
        container.innerHTML = '<div class="empty-state compact"><p>No sessions yet. Sessions you run will be listed here.</p></div>';
        return;
    }

    container.innerHTML = `<ul class="schedule-list">${result.data.map(s => {
        const count = s.question_count;
        const stats = count === 0
            ? 'No questions'
            : `${count} question${count === 1 ? '' : 's'} · ${s.answered_count} answered`;
        const meta = [sessionDateText(s), s.recurring_days ? `Recurring (${formatDays(s.recurring_days)})` : '']
            .filter(Boolean).join(' • ');
        return `
            <li class="schedule-item history-item">
                <div class="schedule-item-title">
                    <span>${escapeHTML(s.session_name)}</span>
                    ${s.is_active ? '<span class="schedule-live-tag">Live now</span>' : ''}
                </div>
                ${meta ? `<div class="schedule-item-class">${escapeHTML(meta)}</div>` : ''}
                <div class="history-item-footer">
                    <span class="schedule-item-meta">${escapeHTML(stats)}</span>
                    ${count > 0
                        ? `<button type="button" class="action-btn btn-compact" data-export-id="${Number(s.session_id)}"
                               aria-label="Download CSV for ${escapeHTML(s.session_name)}">CSV</button>`
                        : ''}
                </div>
            </li>`;
    }).join('')}</ul>`;
}

async function scheduleSession() {
    const nameInput = document.getElementById('session-name-input');
    const startInput = document.getElementById('session-start-time');
    const endInput = document.getElementById('session-end-time');
    const sessionName = nameInput.value.trim() || 'Scheduled Session';
    const startTime = startInput.value;
    const endTime = endInput.value;
    const selectedDays = [...document.querySelectorAll('#schedule-days .tag-toggle.selected')]
        .map(btn => btn.getAttribute('data-value'));

    if (selectedDays.length === 0) return showToast('Select at least one day.', 'error');
    if (!startTime || !endTime) return showToast('Choose a start and end time.', 'error');
    if (endTime <= startTime) return showToast('End time must be after start time.', 'error');
    if (sessionName.length > 100) return showToast('Session topic must be 100 characters or fewer.', 'error');

    const button = document.getElementById('schedule-session-btn');
    setBusy(button, true);
    startLoader();
    try {
        const result = await api('/api/sessions/schedule', {
            method: 'POST',
            body: {
                class_id: classId,
                session_name: sessionName,
                start_time: startTime,
                end_time: endTime,
                recurring_days: selectedDays.join(',')
            }
        });

        if (!result.ok) return showToast(errorMessage(result, 'Failed to save schedule.'), 'error');

        showToast(`Recurring schedule saved for ${formatDays(selectedDays.join(','))}!`, 'success');
        nameInput.value = '';
        setTimeValue(startInput, '');
        setTimeValue(endInput, '');
        document.querySelectorAll('#schedule-days .tag-toggle').forEach(btn => {
            btn.classList.remove('selected');
            btn.setAttribute('aria-pressed', 'false');
        });
        loadSchedules();
    } finally {
        setBusy(button, false);
        stopLoader();
    }
}

// ==========================================
// STUDENTS (ROSTER)
// ==========================================
const ROSTER_FILTER_MIN = 8; // Smaller classes don't need the filter box

async function loadRoster() {
    const container = document.getElementById('roster-container');
    const count = document.getElementById('roster-count');
    const filter = document.getElementById('roster-filter');
    const result = await api(`/api/classes/${encodeURIComponent(classId)}/students`);
    if (!result.ok || !Array.isArray(result.data)) {
        filter.hidden = true;
        container.innerHTML = `
            <div class="inline-error">
                <p>${escapeHTML(errorMessage(result, "Couldn't load students."))}</p>
                <button type="button" class="action-btn" id="retry-roster">Retry</button>
            </div>`;
        document.getElementById('retry-roster').addEventListener('click', loadRoster);
        return;
    }

    count.textContent = `(${result.data.length})`;
    filter.hidden = result.data.length < ROSTER_FILTER_MIN;
    if (filter.hidden) filter.value = '';
    if (result.data.length === 0) {
        container.innerHTML = '<div class="empty-state compact"><p>No students yet. Share the join code or QR code.</p></div>';
        return;
    }
    container.innerHTML = `<ul class="roster-list">${result.data.map(s => {
        const name = s.full_name ? `${s.full_name} (${s.email})` : s.email;
        return `
            <li class="roster-item">
                <span class="roster-name">${escapeHTML(name)}</span>
                <button type="button" class="schedule-delete-btn" data-remove-student="${Number(s.user_id)}"
                    data-name="${escapeHTML(name)}" aria-label="Remove ${escapeHTML(name)} from the class"
                    title="Remove from class">${ICONS.trash}</button>
            </li>`;
    }).join('')}</ul>
        <p id="roster-no-match" class="sidebar-empty" role="status"></p>`;
    filterRoster(); // Keeps the filter applied when the list reloads, e.g. after removing someone
}

// Shows only the students whose name or email contains the filter text
function filterRoster() {
    const query = document.getElementById('roster-filter').value.trim().toLowerCase();
    const items = [...document.querySelectorAll('.roster-item')];
    items.forEach(item => {
        item.hidden = !item.querySelector('.roster-name').textContent.toLowerCase().includes(query);
    });
    const noMatch = document.getElementById('roster-no-match');
    if (noMatch) noMatch.textContent = items.every(item => item.hidden) ? 'No students match.' : '';
}

function confirmRemoveStudent(button) {
    showConfirmModal(
        `Remove ${button.dataset.name} from this class? They can rejoin with the join code, so get a new code too if they shouldn't come back. Their past questions stay, still anonymous.`,
        async () => {
            const result = await api(
                `/api/classes/${encodeURIComponent(classId)}/students/${encodeURIComponent(button.dataset.removeStudent)}`,
                { method: 'DELETE' }
            );
            if (!result.ok) return showToast(errorMessage(result, "Couldn't remove the student."), 'error');
            showToast('Student removed.', 'success');
            loadRoster();
        },
        'Remove'
    );
}

// ==========================================
// EDIT SCHEDULE MODAL
// ==========================================
const loadedSchedules = new Map(); // session_id -> schedule, filled by loadSchedules()
let editingScheduleId = null;

function openEditSchedule(scheduleId) {
    const s = loadedSchedules.get(Number(scheduleId));
    if (!s) return;
    editingScheduleId = s.session_id;
    document.getElementById('edit-schedule-name').value = s.session_name;
    setTimeValue(document.getElementById('edit-schedule-start'), String(s.start_time || '').slice(0, 5));
    setTimeValue(document.getElementById('edit-schedule-end'), String(s.end_time || '').slice(0, 5));
    const days = String(s.recurring_days || '').split(',');
    document.querySelectorAll('#edit-schedule-days .tag-toggle').forEach(btn => {
        const on = days.includes(btn.dataset.value);
        btn.classList.toggle('selected', on);
        btn.setAttribute('aria-pressed', String(on));
    });
    document.getElementById('edit-schedule-modal').style.display = 'flex';
    document.getElementById('edit-schedule-name').focus();
}

function closeEditSchedule() {
    editingScheduleId = null;
    document.getElementById('edit-schedule-modal').style.display = 'none';
}

async function saveSchedule(event) {
    event.preventDefault();
    if (!editingScheduleId) return;
    const days = [...document.querySelectorAll('#edit-schedule-days .tag-toggle.selected')].map(b => b.dataset.value);
    const body = {
        session_name: document.getElementById('edit-schedule-name').value.trim(),
        start_time: document.getElementById('edit-schedule-start').value,
        end_time: document.getElementById('edit-schedule-end').value,
        recurring_days: days.join(',')
    };
    if (days.length === 0) return showToast('Select at least one day.', 'error');
    if (!body.start_time || !body.end_time) return showToast('Choose a start and end time.', 'error');
    if (body.end_time <= body.start_time) return showToast('End time must be after start time.', 'error');

    const button = document.getElementById('save-schedule-btn');
    setBusy(button, true);
    const result = await api(`/api/schedules/${editingScheduleId}`, { method: 'PATCH', body });
    setBusy(button, false);
    if (!result.ok) return showToast(errorMessage(result, "Couldn't save the schedule."), 'error');
    closeEditSchedule();
    showToast('Schedule updated.', 'success');
    loadSchedules();
}

// ==========================================
// LIVE POLLS (instructor)
// ==========================================
const MIN_POLL_OPTIONS = 2;
const MAX_POLL_OPTIONS = 6;
let instructorPollsRequestId = 0;

socket.on('pollsUpdated', (data) => {
    if (activeSessionId && data && String(data.session_id) === String(activeSessionId)) loadInstructorPolls();
});

function addPollOptionInput(value = '') {
    const list = document.getElementById('poll-option-inputs');
    if (list.children.length >= MAX_POLL_OPTIONS) return;
    const row = document.createElement('div');
    row.className = 'poll-option-input';
    row.innerHTML = `
        <input type="text" class="form-input" maxlength="100" required>
        <button type="button" class="schedule-delete-btn" data-remove-option aria-label="Remove this choice">${ICONS.trash}</button>`;
    row.querySelector('input').value = value;
    list.appendChild(row);
    syncPollOptionInputs();
}

// Numbers the placeholders, and hides remove / add buttons at the 2 and 6 choice limits
function syncPollOptionInputs() {
    const rows = [...document.getElementById('poll-option-inputs').children];
    rows.forEach((row, i) => {
        row.querySelector('input').placeholder = `Choice ${i + 1}`;
        row.querySelector('input').setAttribute('aria-label', `Choice ${i + 1}`);
        row.querySelector('[data-remove-option]').hidden = rows.length <= MIN_POLL_OPTIONS;
    });
    document.getElementById('add-poll-option-btn').hidden = rows.length >= MAX_POLL_OPTIONS;
}

function resetPollForm() {
    document.getElementById('poll-question-input').value = '';
    document.getElementById('poll-option-inputs').innerHTML = '';
    for (let i = 0; i < MIN_POLL_OPTIONS; i++) addPollOptionInput();
}

async function launchPoll(event) {
    event.preventDefault();
    if (!activeSessionId) return showToast('Start a session before launching a poll.', 'info');
    const question = document.getElementById('poll-question-input').value.trim();
    const options = [...document.querySelectorAll('#poll-option-inputs input')].map(i => i.value.trim());
    if (options.some(o => !o)) return showToast('Fill in every choice, or remove the empty ones.', 'error');

    const button = document.getElementById('launch-poll-btn');
    setBusy(button, true);
    const result = await api(`/api/sessions/${activeSessionId}/polls`, { method: 'POST', body: { question, options } });
    setBusy(button, false);
    if (!result.ok) return showToast(errorMessage(result, "Couldn't launch the poll."), 'error');
    showToast('Poll launched!', 'success');
    resetPollForm();
    loadInstructorPolls();
}

async function loadInstructorPolls() {
    const panel = document.getElementById('instructor-poll-panel');
    const container = document.getElementById('instructor-polls-container');
    if (!activeSessionId) {
        panel.hidden = true;
        return;
    }
    const requestId = ++instructorPollsRequestId;
    const result = await api(`/api/sessions/${activeSessionId}/polls`);
    if (requestId !== instructorPollsRequestId) return;
    if (result.status === 503) { // Polls not set up on this server (database not migrated)
        panel.hidden = true;
        return;
    }
    panel.hidden = false;
    if (!result.ok || !Array.isArray(result.data)) {
        container.innerHTML = `<p class="inline-error">${escapeHTML(errorMessage(result, "Couldn't load polls."))}</p>`;
        return;
    }
    container.innerHTML = result.data.map(poll => PollUI.render(poll, {
        actionsHTML: `
            ${poll.is_open ? `<button type="button" class="action-btn btn-compact" data-poll-action="close" data-poll-id="${Number(poll.poll_id)}">Close poll</button>` : ''}
            <button type="button" class="schedule-delete-btn" data-poll-action="delete" data-poll-id="${Number(poll.poll_id)}"
                aria-label="Delete poll" title="Delete poll">${ICONS.trash}</button>`
    })).join('');
}

async function handlePollAction(event) {
    const button = event.target.closest('[data-poll-action]');
    if (!button) return;
    const pollId = encodeURIComponent(button.dataset.pollId);
    if (button.dataset.pollAction === 'close') {
        setBusy(button, true);
        const result = await api(`/api/polls/${pollId}/close`, { method: 'PATCH' });
        setBusy(button, false);
        if (!result.ok) return showToast(errorMessage(result, "Couldn't close the poll."), 'error');
        showToast('Poll closed. Students can now see the results.', 'success');
        loadInstructorPolls();
    } else if (button.dataset.pollAction === 'delete') {
        showConfirmModal('Delete this poll and all its votes?', async () => {
            const result = await api(`/api/polls/${pollId}`, { method: 'DELETE' });
            if (!result.ok) return showToast(errorMessage(result, "Couldn't delete the poll."), 'error');
            showToast('Poll deleted.', 'success');
            loadInstructorPolls();
        });
    }
}

// ==========================================
// NOTIFICATION SETTINGS & BACKGROUND-TAB ALERTS
// ==========================================
const BASE_TITLE = 'Live Session - ClassQ&A';
const ALERT_TITLE = '(New Question) Live Session - ClassQ&A';
const PREFS_KEY = 'classqa.instructorAlertPrefs';
const DEFAULT_PREFS = { chime: false, desktop: false, title: true };
const notificationsSupported = 'Notification' in window;

let prefs = loadPrefs();
let titleBlinkTimer = null;
let audioCtx = null;

function loadPrefs() {
    try {
        const saved = JSON.parse(localStorage.getItem(PREFS_KEY));
        if (saved && typeof saved === 'object') return { ...DEFAULT_PREFS, ...saved };
    } catch { /* corrupted value: fall back to defaults */ }
    // Carry over the chime setting from the earlier single toggle, if present
    return { ...DEFAULT_PREFS, chime: localStorage.getItem('instructorChimeEnabled') === 'true' };
}

function savePrefs() {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
}

function permission() {
    return notificationsSupported ? Notification.permission : 'unsupported';
}

function desktopActive() {
    return prefs.desktop && permission() === 'granted';
}

function initNotificationSettings() {
    const button = document.getElementById('notify-settings-btn');
    const popover = document.getElementById('notify-popover');

    const setOpen = (open) => {
        popover.hidden = !open;
        button.setAttribute('aria-expanded', String(open));
        if (open) renderNotificationSettings();
    };

    button.addEventListener('click', (e) => {
        e.stopPropagation();
        setOpen(popover.hidden);
    });
    document.addEventListener('click', (e) => {
        if (!popover.hidden && !popover.contains(e.target) && e.target !== button) setOpen(false);
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !popover.hidden) {
            setOpen(false);
            button.focus();
        }
    });

    document.getElementById('pref-chime').addEventListener('change', (e) => {
        prefs.chime = e.target.checked;
        savePrefs();
        if (prefs.chime) playChime(); // Preview, and unlocks audio from this click
    });

    document.getElementById('pref-title').addEventListener('change', (e) => {
        prefs.title = e.target.checked;
        savePrefs();
        if (!prefs.title) stopTitleBlink();
    });

    document.getElementById('pref-desktop').addEventListener('change', async (e) => {
        if (!e.target.checked) {
            prefs.desktop = false;
        } else if (permission() === 'granted') {
            prefs.desktop = true;
        } else if (permission() === 'default') {
            try {
                prefs.desktop = (await Notification.requestPermission()) === 'granted';
            } catch (err) {
                console.error('Notification permission request failed:', err);
                prefs.desktop = false;
            }
            if (prefs.desktop) showToast('Desktop notifications enabled!', 'success');
        } else {
            prefs.desktop = false; // Blocked or unsupported
        }
        savePrefs();
        renderNotificationSettings();
    });

    document.getElementById('notify-test-btn').addEventListener('click', sendTestAlert);

    // Keep the panel accurate if permission changes in browser settings while the page is open
    if (navigator.permissions && navigator.permissions.query) {
        navigator.permissions.query({ name: 'notifications' })
            .then(status => { status.onchange = renderNotificationSettings; })
            .catch(() => { });
    }

    renderNotificationSettings();
}

function renderNotificationSettings() {
    document.getElementById('pref-chime').checked = prefs.chime;
    document.getElementById('pref-title').checked = prefs.title;

    const desktopInput = document.getElementById('pref-desktop');
    const desktopRow = document.getElementById('pref-desktop-row');
    const status = document.getElementById('notify-permission-status');
    const perm = permission();
    const unavailable = perm === 'unsupported' || perm === 'denied' || !window.isSecureContext;

    desktopInput.checked = desktopActive();
    desktopInput.disabled = unavailable;
    desktopRow.classList.toggle('is-disabled', unavailable);
    status.classList.remove('is-blocked');
    status.hidden = false;

    if (perm === 'unsupported') {
        status.textContent = "This browser doesn't support desktop notifications. Chime and tab title alerts still work.";
    } else if (!window.isSecureContext) {
        status.textContent = 'Desktop notifications need HTTPS or http://localhost. Open the app from one of those to enable them.';
    } else if (perm === 'denied') {
        status.classList.add('is-blocked');
        status.innerHTML = `
            <strong>Blocked by your browser.</strong> To allow popups in Chrome:
            <ol>
                <li>Click the site settings icon to the left of the address bar.</li>
                <li>Choose <em>Site settings</em> and set <em>Notifications</em> to <em>Allow</em>.</li>
                <li>Reload this page, then turn this switch on.</li>
            </ol>`;
    } else if (perm === 'default') {
        status.textContent = 'Turning this on will ask your browser for permission.';
    } else {
        status.hidden = true; // Granted: nothing to explain
    }
}

function fireAlerts(snippet) {
    if (desktopActive()) showDesktopNotification(snippet);
    if (prefs.title) startTitleBlink();
    if (prefs.chime) playChime();
}

function sendTestAlert() {
    if (!desktopActive() && !prefs.title && !prefs.chime) {
        return showToast('All alerts are off. Turn one on to test it.', 'info');
    }
    fireAlerts('This is a test question preview from ClassQ&A.');
    // The tab is focused during a test, so stop the title blink after a few seconds
    if (prefs.title) setTimeout(() => { if (!document.hidden) stopTitleBlink(); }, 4000);
    showToast('Test alert sent.', 'success');
}

function showDesktopNotification(snippet) {
    try {
        const notification = new Notification('New question in your live session', {
            body: snippet || 'A student just asked a question.',
            tag: 'classqa-new-question', // Collapses bursts into a single popup
            renotify: true
        });
        notification.onclick = () => {
            window.focus();
            notification.close();
        };
    } catch (err) {
        console.error('Notification failed:', err);
    }
}

function startTitleBlink() {
    if (titleBlinkTimer) return;
    let showAlert = true;
    document.title = ALERT_TITLE;
    titleBlinkTimer = setInterval(() => {
        showAlert = !showAlert;
        document.title = showAlert ? ALERT_TITLE : BASE_TITLE;
    }, 1000);
}

function stopTitleBlink() {
    if (titleBlinkTimer) {
        clearInterval(titleBlinkTimer);
        titleBlinkTimer = null;
    }
    document.title = BASE_TITLE;
}

document.addEventListener('visibilitychange', () => {
    if (!document.hidden) stopTitleBlink();
});
window.addEventListener('focus', stopTitleBlink);

// Soft two-tone chime generated with Web Audio (no audio file needed)
function getAudioContext() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => { });
    return audioCtx;
}

function playChime() {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [880, 1320].forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = now + i * 0.15;
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.4);
        osc.connect(gain).connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.45);
    });
}

// Browsers only allow audio after a user gesture; unlock it on the first click if chime is on
document.addEventListener('pointerdown', () => { if (prefs.chime) getAudioContext(); }, { once: true });
