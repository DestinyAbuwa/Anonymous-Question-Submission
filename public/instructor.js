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

function setBusy(button, busy) {
    if (button) button.disabled = busy;
}

// ==========================================
// PAGE INIT
// ==========================================
document.addEventListener('DOMContentLoaded', async () => {
    const role = localStorage.getItem('role');
    const token = localStorage.getItem('token');
    if (!token || role !== 'instructor') return window.location.href = 'auth.html';

    if (!classId) {
        showToast('No class selected!', 'error');
        setTimeout(() => window.location.href = 'instructor-home.html', 1500);
        return;
    }

    document.querySelectorAll('#schedule-days .tag-toggle').forEach(btn => {
        btn.addEventListener('click', () => {
            const selected = btn.classList.toggle('selected');
            btn.setAttribute('aria-pressed', String(selected));
        });
    });

    document.getElementById('feed-sort-toggle')?.addEventListener('change', fetchQuestions);
    document.getElementById('export-csv-btn').addEventListener('click', exportSessionCsv);
    document.getElementById('start-session-btn').addEventListener('click', startSession);
    document.getElementById('schedule-session-btn').addEventListener('click', scheduleSession);
    document.getElementById('end-session-btn').addEventListener('click', endSession);
    document.getElementById('clear-filter-btn').addEventListener('click', clearTagFilter);
    document.getElementById('questions-container').addEventListener('click', handleFeedClick);
    initNotificationSettings();

    showFeedSkeleton();
    loadClassDetails();
    loadSchedules();
    await recoverActiveSession();
    if (!activeSessionId) renderStartPrompt();
});

async function loadClassDetails() {
    const result = await api(`/api/classes/${encodeURIComponent(classId)}`);
    const title = document.getElementById('class-title');
    const code = document.getElementById('class-join-code');

    if (result.ok && result.data) {
        title.textContent = result.data.class_name;
        code.textContent = `Join Code: ${result.data.join_code}`;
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

async function exportSessionCsv() {
    if (!exportSessionId) return showToast('Start a session before exporting questions.', 'info');

    const button = document.getElementById('export-csv-btn');
    setBusy(button, true);
    startLoader();
    try {
        // Not using api(): that helper parses JSON, and this response is a file
        const response = await fetch(`/api/sessions/${encodeURIComponent(exportSessionId)}/export`, {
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
            `session-${exportSessionId}-questions.csv`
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
    const sortMode = document.getElementById('feed-sort-toggle')?.value === 'recent' ? 'recent' : 'upvotes';

    if (!feedHasLoaded) showFeedSkeleton();

    const result = await api(`/api/questions/${activeSessionId}?sort=${sortMode}`);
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
    let questions = result.data;
    if (currentTagFilter) {
        questions = questions.filter(q => q.tags && q.tags.split(',').includes(currentTagFilter));
    }

    if (questions.length === 0) {
        container.innerHTML = currentTagFilter
            ? emptyStateHTML(ICONS.board, 'No matching questions', `No open questions are tagged "${currentTagFilter}".`)
            : emptyStateHTML(ICONS.board, 'Waiting for questions...', 'Questions will appear here as soon as students submit them.');
        return;
    }

    container.innerHTML = questions.map(renderQuestionCard).join('');
}

function renderQuestionCard(q) {
    const id = Number(q.question_id);
    const isLive = q.status === 'Displayed';
    const tags = q.tags ? q.tags.split(',') : [];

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
        pin: { url: `/api/questions/${id}/pin` }
    };
    const route = routes[action];
    if (!route) return;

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
                    ${s.is_active ? '<span class="schedule-live-tag">Live now</span>' : ''}
                </div>
                <div class="schedule-item-class">${escapeHTML(s.class_name)}</div>
                <div class="schedule-item-meta">${escapeHTML([daysText, timeText].filter(Boolean).join(' • '))}</div>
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
        startInput.value = '';
        endInput.value = '';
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
