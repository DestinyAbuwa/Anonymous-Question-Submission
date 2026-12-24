let currentSessionId = null;
let feedRequestId = 0; // Ignores stale responses when several refreshes overlap
const MAX_QUESTION_LENGTH = 250;
const urlParams = new URLSearchParams(window.location.search);
const classId = urlParams.get("classId");
// The server rejects socket connections without a valid login token
const socket = io({ auth: { token: localStorage.getItem("token") } });
socket.on("connect_error", (err) => {
    if (err && err.message === "unauthorized") window.redirectToLogin();
});

const ICONS = {
    user: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>',
    pin: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.6V6a3 3 0 0 0-6 0v4.6a2 2 0 0 1-1.11 1.95l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>',
    up: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>',
    check: '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>',
    trash: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>',
    pause: '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="4" height="16" x="6" y="4"/><rect width="4" height="16" x="14" y="4"/></svg>',
    waiting: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="empty-state-icon" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><line x1="9" y1="9" x2="15" y2="9"/><line x1="9" y1="15" x2="15" y2="15"/></svg>',
    board: '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" class="empty-state-icon" aria-hidden="true"><rect width="20" height="14" x="2" y="7" rx="2" ry="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>'
};

// Adds the auth header, parses JSON safely, and never throws.
// Returns { ok, status, data }; network failures return { ok: false, status: 0 }.
async function api(url, { method = "GET", body } = {}) {
    const headers = { Authorization: `Bearer ${localStorage.getItem("token")}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    try {
        const response = await fetch(url, {
            method,
            headers,
            body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        let data = null;
        try { data = await response.json(); } catch { /* empty body */ }
        return { ok: response.ok, status: response.status, data };
    } catch (error) {
        console.error(`Network error calling ${url}:`, error);
        return { ok: false, status: 0, data: null };
    }
}

function errorMessage(result, fallback) {
    if (result.status === 0) return "Cannot reach the server. Check your connection.";
    return (result.data && result.data.error) || fallback;
}

// ==========================================
// SOCKET EVENTS
// ==========================================
// Re-join the room after a reconnect (e.g. the server restarted mid-class)
socket.on("connect", () => {
    if (currentSessionId) socket.emit("joinSession", currentSessionId);
});

socket.on("updateFeed", () => {
    if (currentSessionId) loadStudentFeed();
});

socket.on("sessionAutoStarted", (startedClassId) => {
    if (String(startedClassId) === String(classId)) {
        showToast("Scheduled session is starting!", "success");
        setTimeout(() => window.location.reload(), 1500);
    }
});

socket.on("participantCount", (count) => {
    const badge = document.getElementById("live-count-badge");
    const countText = document.getElementById("participant-count");
    if (badge && countText) {
        badge.hidden = false;
        countText.textContent = Number(count) || 0;
    }
});

// Instantly lock the UI when the instructor ends the session
socket.on("sessionEnded", () => {
    showToast("The instructor has ended the live session.", "info");
    checkActiveSession();
});

// ==========================================
// HELPERS
// ==========================================
function getAvatar(id) {
    const colors = ["#e74c3c", "#3498db", "#2ecc71", "#f39c12", "#9b59b6", "#1abc9c", "#d35400", "#34495e"];
    const color = colors[Number(id) % colors.length] || colors[0];
    return `<div class="avatar" style="background-color: ${color};">${ICONS.user}</div>`;
}

function timeAgo(dateInput) {
    const date = new Date(dateInput);
    if (isNaN(date)) return "";
    const diffInSeconds = Math.floor((Date.now() - date) / 1000);
    if (diffInSeconds < 60) return "Just now";
    const diffInMinutes = Math.floor(diffInSeconds / 60);
    if (diffInMinutes < 60) return `${diffInMinutes}m ago`;
    const diffInHours = Math.floor(diffInMinutes / 60);
    if (diffInHours < 24) return `${diffInHours}h ago`;
    return date.toLocaleDateString();
}

function setSubmitEnabled(enabled) {
    const submitBtn = document.getElementById("submit-question-btn");
    const questionText = document.getElementById("question-text");
    if (submitBtn) submitBtn.disabled = !enabled;
    if (questionText) questionText.disabled = !enabled;
}

// ==========================================
// INIT
// ==========================================
document.addEventListener("DOMContentLoaded", () => {
    if (!classId) {
        showToast("No class selected!", "error");
        setTimeout(() => (window.location.href = "student-home.html"), 1500);
        return;
    }
    loadClassDetails();
    checkActiveSession();
});

// Character counter (maxlength on the textarea enforces the limit)
document.getElementById("question-text")?.addEventListener("input", function () {
    if (this.value.length > MAX_QUESTION_LENGTH) this.value = this.value.substring(0, MAX_QUESTION_LENGTH);
    document.getElementById("char-count").textContent = `${this.value.length} / ${MAX_QUESTION_LENGTH}`;
});

async function loadClassDetails() {
    const result = await api(`/api/classes/${encodeURIComponent(classId)}`);
    const title = document.getElementById("class-title");
    if (result.ok && result.data) {
        title.textContent = result.data.class_name;
    } else {
        title.textContent = result.status === 404 ? "Class not found" : "Class unavailable";
    }
}

async function checkActiveSession() {
    const sessionInfo = document.getElementById("session-info");
    const feedContainer = document.getElementById("student-feed-container");

    const result = await api(`/api/classes/${encodeURIComponent(classId)}/active-session`);
    if (!result.ok) {
        showToast(errorMessage(result, "Could not check the session status."), "error");
        return;
    }

    if (result.data && result.data.active) {
        currentSessionId = result.data.session.session_id;
        socket.emit("joinSession", currentSessionId);
        setSubmitEnabled(true);

        if (sessionInfo) {
            sessionInfo.innerHTML = `<span class="status-pill live"><span class="status-dot"></span><span class="session-name"></span></span>`;
            sessionInfo.querySelector(".session-name").textContent = `Live: ${result.data.session.session_name}`;
        }
        loadStudentFeed();
        loadPolls();
    } else {
        currentSessionId = null;
        setSubmitEnabled(false);
        loadPolls(); // Hides the poll panel
        document.getElementById("live-count-badge").hidden = true;

        if (sessionInfo) {
            sessionInfo.innerHTML = `<span class="status-pill">${ICONS.pause} Session Paused</span>`;
        }
        if (feedContainer) {
            feedContainer.innerHTML = `
                <div class="empty-state">
                    ${ICONS.waiting}
                    <h3>Waiting for Instructor</h3>
                    <p>The live Q&amp;A session hasn't started yet. Hang tight!</p>
                </div>`;
        }
    }
}

// ==========================================
// TAG PICKER
// ==========================================
let selectedTags = [];
document.querySelectorAll(".tag-toggle").forEach((button) => {
    button.addEventListener("click", () => {
        button.classList.toggle("selected");
        const tag = button.getAttribute("data-value");
        selectedTags = selectedTags.includes(tag)
            ? selectedTags.filter((t) => t !== tag)
            : [...selectedTags, tag];
    });
});

// ==========================================
// FEED
// ==========================================
async function loadStudentFeed() {
    const container = document.getElementById("student-feed-container");
    if (!currentSessionId) return;
    const requestId = ++feedRequestId;

    // Skeletons only on first load (not on every live refresh)
    if (!container.querySelector(".feed-card")) {
        container.innerHTML = '<div class="skeleton-box skeleton-card"></div>'.repeat(3);
    }

    const sortMode = document.getElementById("feed-sort-toggle")?.value === "recent" ? "recent" : "upvotes";
    const result = await api(`/api/questions/${currentSessionId}?sort=${sortMode}`);
    if (requestId !== feedRequestId || !currentSessionId) return;

    if (!result.ok || !Array.isArray(result.data)) {
        showToast(errorMessage(result, "Failed to sync feed."), "error");
        if (!container.querySelector(".feed-card")) {
            container.innerHTML = `<div class="empty-state"><h3>Couldn't load the feed</h3><p>It will refresh automatically when new activity arrives.</p></div>`;
        }
        return;
    }

    // Open questions in the main list; answered ones in a collapsible section below, so the
    // student who asked can see theirs was answered instead of it just disappearing
    const open = result.data.filter((q) => q.status !== "Answered");
    const answered = result.data.filter((q) => q.status === "Answered");

    const openHTML = open.length > 0
        ? open.map(renderFeedCard).join("")
        : `<div class="empty-state">
                ${ICONS.board}
                <p>${answered.length > 0 ? "No open questions right now. Ask another!" : "No questions yet. Be the first to ask!"}</p>
            </div>`;
    const answeredHTML = answered.length > 0
        ? `<details class="answered-section" ${answeredOpen ? "open" : ""}>
                <summary>Answered (${answered.length})</summary>
                ${answered.map(renderFeedCard).join("")}
            </details>`
        : "";

    container.innerHTML = openHTML + answeredHTML;
}

// Remembers whether the Answered section is expanded across live re-renders
let answeredOpen = false;
document.getElementById("student-feed-container")?.addEventListener("toggle", (event) => {
    if (event.target.classList.contains("answered-section")) answeredOpen = event.target.open;
}, true);

function renderFeedCard(q) {
    const id = Number(q.question_id);
    const isAnswered = q.status === "Answered";
    const tagsHTML = (q.tags ? q.tags.split(",") : [])
        .map((tag) => `<span class="tag-badge" data-tag="${escapeHTML(tag)}">${escapeHTML(tag)}</span>`)
        .join(" ");
    const liveBadge = q.status === "Displayed" ? '<span class="live-badge">Answering Live</span>' : "";
    const answeredBadge = isAnswered ? `<span class="answered-badge">${ICONS.check} Answered</span>` : "";
    const pinIcon = q.is_pinned && !isAnswered ? `<span class="pinned-label">${ICONS.pin}</span>` : "";
    // Only the author sees this (the server computes is_mine per viewer); everyone else sees "Anonymous"
    const mineBadge = q.is_mine ? '<span class="mine-badge">You asked this</span>' : "";
    const deleteBtn = q.is_mine
        ? `<button type="button" class="question-delete-btn" data-delete-id="${id}" aria-label="Delete your question" title="Delete your question">${ICONS.trash}</button>`
        : "";

    return `
        <div class="feed-card ${q.is_pinned && !isAnswered ? "pinned" : ""} ${isAnswered ? "is-answered" : ""} ${q.is_mine ? "is-mine" : ""}">
            <div class="upvote-column">
                <button type="button" class="upvote-btn ${q.my_upvote ? "upvoted" : ""}" data-id="${id}"
                    aria-label="${q.my_upvote ? "Remove your upvote" : "Upvote"}" aria-pressed="${Boolean(q.my_upvote)}"
                    ${isAnswered ? "disabled" : ""}>${ICONS.up}</button>
                <span class="upvote-count">${Number(q.upvotes) || 0}</span>
            </div>
            <div class="question-body">
                <div class="question-header">
                    <div class="question-meta">
                        ${getAvatar(id)}
                        ${pinIcon}
                        <span class="question-time">${escapeHTML(timeAgo(q.timestamp))}</span>
                        ${mineBadge}
                        ${answeredBadge}
                    </div>
                    ${deleteBtn}
                </div>
                <div class="question-content">${liveBadge}${escapeHTML(q.content)}</div>
                ${tagsHTML ? `<div class="question-tags feed-card-tags">${tagsHTML}</div>` : ""}
            </div>
        </div>`;
}

// One delegated listener for upvotes and deleting your own question (no inline onclick)
document.getElementById("student-feed-container")?.addEventListener("click", async (event) => {
    const deleteButton = event.target.closest("[data-delete-id]");
    if (deleteButton) return confirmDeleteQuestion(deleteButton.dataset.deleteId);

    const button = event.target.closest(".upvote-btn");
    if (!button) return;
    button.disabled = true;
    const result = await api(`/api/questions/${button.dataset.id}/upvote`, { method: "POST" });
    button.disabled = false;
    if (!result.ok) return showToast(errorMessage(result, "Error processing upvote."), "error");
    loadStudentFeed();
});

// ==========================================
// DELETE YOUR OWN QUESTION
// ==========================================
function confirmDeleteQuestion(questionId) {
    document.getElementById("confirm-message").textContent =
        "Delete your question? It will be removed for everyone, including its upvotes.";
    document.getElementById("confirm-modal").style.display = "flex";
    document.getElementById("confirm-yes-btn").onclick = async () => {
        hideConfirmModal();
        const result = await api(`/api/questions/${encodeURIComponent(questionId)}`, { method: "DELETE" });
        if (!result.ok) return showToast(errorMessage(result, "Could not delete your question."), "error");
        showToast("Your question was deleted.", "success");
        loadStudentFeed();
    };
}

function hideConfirmModal() {
    document.getElementById("confirm-modal").style.display = "none";
}
document.getElementById("confirm-cancel-btn")?.addEventListener("click", hideConfirmModal);

// ==========================================
// LIVE POLLS
// ==========================================
let pollsRequestId = 0;

socket.on("pollsUpdated", (data) => {
    if (currentSessionId && data && String(data.session_id) === String(currentSessionId)) loadPolls();
});

async function loadPolls() {
    const panel = document.getElementById("poll-panel");
    const container = document.getElementById("student-polls-container");
    if (!currentSessionId) {
        panel.hidden = true;
        return;
    }
    const requestId = ++pollsRequestId;
    const result = await api(`/api/sessions/${currentSessionId}/polls`);
    if (requestId !== pollsRequestId) return;
    // 503 = polls not set up on this server: just keep the panel hidden
    if (!result.ok || !Array.isArray(result.data) || result.data.length === 0) {
        panel.hidden = true;
        return;
    }
    panel.hidden = false;
    // Open poll first (there's at most one), then the most recent closed ones
    container.innerHTML = result.data
        .map((poll) => PollUI.render(poll, { canVote: poll.is_open }))
        .join("");
}

document.getElementById("student-polls-container")?.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-option-id]");
    if (!button || button.disabled) return;
    const options = button.closest(".poll-options").querySelectorAll("button");
    options.forEach((b) => (b.disabled = true));
    const result = await api(`/api/polls/${button.dataset.pollId}/vote`, {
        method: "POST",
        body: { option_id: Number(button.dataset.optionId) },
    });
    options.forEach((b) => (b.disabled = false));
    if (!result.ok) showToast(errorMessage(result, "Could not record your vote."), "error");
    loadPolls();
});

// ==========================================
// SUBMIT
// ==========================================
document.getElementById("question-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const textArea = document.getElementById("question-text");
    const submitBtn = document.getElementById("submit-question-btn");
    const content = textArea.value.trim();

    if (!currentSessionId) return showToast("The session isn't live right now.", "error");
    if (!content) return showToast("Please type a question first.", "error");
    if (content.length > MAX_QUESTION_LENGTH) {
        return showToast(`Questions must be ${MAX_QUESTION_LENGTH} characters or fewer.`, "error");
    }

    submitBtn.disabled = true;
    const result = await api("/api/questions", {
        method: "POST",
        body: { session_id: currentSessionId, content, tags: selectedTags },
    });
    submitBtn.disabled = !currentSessionId;

    if (!result.ok) {
        showToast(errorMessage(result, "Failed to submit question."), "error");
        if (result.status === 403) checkActiveSession(); // Session was closed meanwhile
        return;
    }

    textArea.value = "";
    document.getElementById("char-count").textContent = `0 / ${MAX_QUESTION_LENGTH}`;
    selectedTags = [];
    document.querySelectorAll(".tag-toggle").forEach((btn) => btn.classList.remove("selected"));
    showToast("Question submitted!", "success");
    loadStudentFeed();
});

document.getElementById("feed-sort-toggle")?.addEventListener("change", loadStudentFeed);
