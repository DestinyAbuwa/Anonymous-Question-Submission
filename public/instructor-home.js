document.addEventListener('DOMContentLoaded', () => {
    const role = localStorage.getItem('role');
    const token = localStorage.getItem('token');

    // 1. Basic Auth Guard
    if (!token || !role) {
        window.location.href = 'auth.html';
        return;
    }

    // 2. Role Enforcement (If they are a student, send them to the correct hub)
    if (role === 'student') {
        window.location.href = 'student-home.html';
        return;
    }

    // Now you can safely write Instructor-only code here
    const instructorName = localStorage.getItem('name');

    // Check if they have a name, and make sure it isn't the string "null"
    if (instructorName && instructorName !== 'null') {
        document.getElementById('welcome-message').textContent = `Welcome, ${instructorName}!`;
    } else {
        document.getElementById('welcome-message').textContent = `Welcome, Instructor!`;
    }

    loadClasses(); // Load the cards with active session indicators
});

// 1. Load classes and fetch active sessions to enrich them
async function loadClasses() {
    const grid = document.getElementById('class-grid');
    // Show skeleton loaders before the data arrives
    grid.innerHTML = '<div class="skeleton-box"></div><div class="skeleton-box"></div>';

    startLoader(); // Start the top progress bar

    const token = localStorage.getItem('token');

    try {
        // Fetch classes
        const classResponse = await fetch('/api/my-classes', {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (!classResponse.ok) {
            showToast('Failed to load classes.', 'error');
            grid.innerHTML = '';
            stopLoader();
            return;
        }

        const classes = await classResponse.json();

        // Fetch active sessions
        let activeSessions = [];
        try {
            const sessionsResponse = await fetch('/api/instructor/active-sessions', {
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (sessionsResponse.ok) {
                activeSessions = await sessionsResponse.json();
            }
        } catch (error) {
            console.error('Error fetching active sessions:', error);
        }

        // Build a map of class_id -> active session for quick lookup
        const activeSessionMap = {};
        activeSessions.forEach(session => {
            activeSessionMap[session.class_id] = session;
        });

        renderClasses(classes, activeSessionMap);
    } catch (error) {
        console.error('Error in loadClasses:', error);
        showToast('Failed to load classes.', 'error');
        grid.innerHTML = '';
    }

    stopLoader(); // Finish the progress bar
}

// 2. Render class cards with optional active session button
function renderClasses(classes, activeSessionMap = {}) {
    const grid = document.getElementById('class-grid');
    grid.innerHTML = '';

    if (classes.length === 0) {
        grid.innerHTML = `
            <div class="empty-state">
                <h3>No classes yet</h3>
                <p>Create a class to generate a join code for your students.</p>
            </div>`;
        return;
    }

    classes.forEach(c => {
        const card = document.createElement('div');
        card.className = 'class-card';

        const activeSession = activeSessionMap[c.class_id];

        // Build the card content with a Delete button in the header
        let cardContent = `
            <div class="class-card-header" style="display: flex; justify-content: space-between; align-items: flex-start;">
                <h3>${escapeHTML(c.class_name)}</h3>
                <button type="button" class="class-delete-btn" data-action="delete-class"
                        data-class-id="${Number(c.class_id)}" aria-label="Delete class">
                    <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                </button>
            </div>
            <div class="class-card-body">
                <div class="join-code-badge">Code: ${escapeHTML(c.join_code)}</div><button type="button"
                    class="copy-code-btn" data-action="copy-code" data-code="${escapeHTML(c.join_code)}"
                    aria-label="Copy join code for ${escapeHTML(c.class_name)}">${COPY_ICON} Copy</button>
        `;

        // Add continue button if there's an active session
        if (activeSession) {
            cardContent += `
                <div class="active-session-card-banner">
                    <div class="active-session-text">
                        <span class="pulse-dot"></span>
                        LIVE: ${escapeHTML(activeSession.session_name)}
                    </div>
                    <button type="button" data-action="open-class" data-class-id="${Number(c.class_id)}"
                        class="submit-btn" style="padding: 10px; font-size: 0.95em;">
                        Continue Session &rarr;
                    </button>
                </div>
            `;
        } else {
            // Default click behavior for cards without active sessions
            card.onclick = () => window.location.href = `instructor.html?classId=${c.class_id}`;
        }

        cardContent += '</div>';
        card.innerHTML = cardContent;
        grid.appendChild(card);
    });
}

const COPY_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';

async function copyJoinCode(code, button) {
    if (!code) return;
    if (!(await copyToClipboard(code))) return showToast(`Couldn't copy. The join code is ${code}.`, 'error');
    showToast(`Join code ${code} copied!`, 'success');
    button.classList.add('copied');
    button.lastChild.textContent = ' Copied';
    setTimeout(() => {
        button.classList.remove('copied');
        button.lastChild.textContent = ' Copy';
    }, 1500);
}

// One delegated listener for the card buttons (no inline onclick, for the CSP).
// data-class-id comes from Number(); data-code is the server-generated join code, HTML-escaped.
function handleClassGridClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    event.stopPropagation(); // Don't also trigger the card's own click
    if (button.dataset.action === 'copy-code') return copyJoinCode(button.dataset.code, button);
    const id = Number(button.dataset.classId);
    if (!Number.isInteger(id) || id <= 0) return;

    if (button.dataset.action === 'delete-class') deleteClass(id);
    else if (button.dataset.action === 'open-class') window.location.href = `instructor.html?classId=${id}`;
}

// Modal Logic
function showCreateModal() { document.getElementById('create-class-modal').style.display = 'flex'; }
function hideCreateModal() { document.getElementById('create-class-modal').style.display = 'none'; }

document.addEventListener('DOMContentLoaded', () => {
    // Capture phase: runs before the card's own onclick, so stopPropagation() keeps
    // the delete button from also opening the class
    document.getElementById('class-grid').addEventListener('click', handleClassGridClick, true);
    document.getElementById('show-create-modal-btn').addEventListener('click', showCreateModal);
    document.getElementById('cancel-create-btn').addEventListener('click', hideCreateModal);
    document.getElementById('confirm-cancel-btn').addEventListener('click', hideConfirmModal);
    document.getElementById('create-class-form').addEventListener('submit', (event) => {
        event.preventDefault();
        handleCreateClass();
    });
});

// Create logic (Auto-refreshes the grid without reloading the page!)
// 3. Update handleCreateClass() to use Toast Notifications instead of alerts
async function handleCreateClass() {
    const nameInput = document.getElementById('class-name-input');
    const token = localStorage.getItem('token');

    const className = nameInput.value.trim();
    if (!className) return showToast('Please enter a class name.', 'error');
    if (className.length > 100) return showToast('Class name must be 100 characters or fewer.', 'error');

    startLoader();
    try {
        const response = await fetch('/api/create-class', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ class_name: className })
        });

        if (response.ok) {
            hideCreateModal();
            nameInput.value = '';
            loadClasses();
            showToast('Class created successfully!', 'success');
        } else {
            const data = await response.json().catch(() => ({}));
            showToast(data.error || 'Error creating class.', 'error');
        }
    } catch (error) {
        showToast('Cannot reach the server.', 'error');
    } finally {
        stopLoader();
    }
}


async function deleteClass(classId) {
    // Call the custom modal instead of 'confirm()'
    showConfirmModal("Are you sure? This will remove the class and all associated data.", async () => {
        startLoader();
        const token = localStorage.getItem('token');
        
        try {
            const response = await fetch(`/api/classes/${classId}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${token}` }
            });

            if (response.ok) {
                showToast("Class deleted.", "success");
                loadClasses(); 
            } else {
                showToast("Failed to delete class.", "error");
            }
        } catch (error) {
            showToast("Server connection error.", "error");
        }
        stopLoader();
    });
}

function showConfirmModal(message, onConfirm) {
    const modal = document.getElementById('confirm-modal');
    const msgEl = document.getElementById('confirm-message');
    const yesBtn = document.getElementById('confirm-yes-btn');

    msgEl.textContent = message;
    modal.style.display = 'flex';

    // Set the click action
    yesBtn.onclick = () => {
        onConfirm();
        hideConfirmModal();
    };
}

function hideConfirmModal() {
    document.getElementById('confirm-modal').style.display = 'none';
}