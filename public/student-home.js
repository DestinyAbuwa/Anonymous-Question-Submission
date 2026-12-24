// Join links (/join/CODE, from the instructor's QR code) land here as ?join=CODE. The code is kept
// in sessionStorage so it survives the trip through log in / sign up, then the class is joined.
const PENDING_JOIN_KEY = 'pendingJoinCode';

document.addEventListener('DOMContentLoaded', () => {
    const joinParam = (new URLSearchParams(window.location.search).get('join') || '').toUpperCase();
    if (/^[A-Z0-9]{4,10}$/.test(joinParam)) sessionStorage.setItem(PENDING_JOIN_KEY, joinParam);
    if (joinParam) history.replaceState(null, '', 'student-home.html');

    const role = localStorage.getItem('role');
    const token = localStorage.getItem('token');

    if (!token || !role) return window.location.href = 'auth.html';
    if (role === 'instructor') {
        sessionStorage.removeItem(PENDING_JOIN_KEY); // Join links are for students
        return window.location.href = 'instructor-home.html';
    }

    document.getElementById('welcome-message').textContent = `Welcome, Student!`;

    const pending = sessionStorage.getItem(PENDING_JOIN_KEY);
    sessionStorage.removeItem(PENDING_JOIN_KEY);
    if (pending) joinClass(pending); // Loads the class list itself
    else loadEnrolledClasses();
});

async function loadEnrolledClasses() {
    const grid = document.getElementById('class-grid');
    // Show skeletons while fetching
    grid.innerHTML = '<div class="skeleton-box"></div><div class="skeleton-box"></div>';
    startLoader();

    const token = localStorage.getItem('token');
    try {
        const response = await fetch('/api/enrolled-classes', {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (response.ok) {
            const classes = await response.json();
            renderClasses(Array.isArray(classes) ? classes : []);
        } else {
            showToast("Failed to load classes.", "error");
            grid.innerHTML = '<div class="empty-state"><h3>Couldn\'t load your classes</h3><p>Refresh the page to try again.</p></div>';
        }
    } catch (error) {
        console.error('Error loading classes:', error);
        showToast("Cannot reach the server.", "error");
        grid.innerHTML = '<div class="empty-state"><h3>Couldn\'t load your classes</h3><p>Check your connection and refresh.</p></div>';
    } finally {
        stopLoader();
    }
}

function renderClasses(classes) {
    const grid = document.getElementById('class-grid');
    grid.innerHTML = '';

    if (classes.length === 0) {
        grid.innerHTML = `
            <div class="empty-state">
                <h3>No classes yet</h3>
                <p>Click "+ Join Class" and enter your instructor's code.</p>
            </div>`;
        return;
    }

    classes.forEach(c => {
        const card = document.createElement('div');
        card.className = 'class-card';
        card.onclick = () => window.location.href = `student.html?classId=${c.class_id}`;
        card.innerHTML = `
            <div class="class-card-header" style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px;">
                <h3>${escapeHTML(c.class_name)}</h3>
                <button type="button" class="leave-class-btn" data-leave-class="${Number(c.class_id)}"
                    data-name="${escapeHTML(c.class_name)}" aria-label="Leave ${escapeHTML(c.class_name)}">Leave</button>
            </div>
            <div class="class-card-body">
                <!-- Use the new name, fallback to "Instructor" if they didn't set one -->
                <p style="color: var(--muted-text); font-weight: 500;">
                    Instructor: ${escapeHTML(c.instructor_name || 'Instructor')}
                </p>
                <div class="join-code-badge">Joined</div>
            </div>
        `;
        grid.appendChild(card);
    });
}

function showJoinModal() { document.getElementById('join-class-modal').style.display = 'flex'; }
function hideJoinModal() { document.getElementById('join-class-modal').style.display = 'none'; }

// Wired here instead of inline onclick/onsubmit attributes (blocked by the Content-Security-Policy)
document.addEventListener('DOMContentLoaded', () => {
    document.getElementById('show-join-modal-btn').addEventListener('click', showJoinModal);
    document.getElementById('cancel-join-btn').addEventListener('click', hideJoinModal);
    document.getElementById('confirm-cancel-btn').addEventListener('click', () => {
        document.getElementById('confirm-modal').style.display = 'none';
    });
    // Capture phase: runs before the card's own onclick, so the card doesn't also open
    document.getElementById('class-grid').addEventListener('click', (event) => {
        const button = event.target.closest('[data-leave-class]');
        if (!button) return;
        event.stopPropagation();
        confirmLeaveClass(button.dataset.leaveClass, button.dataset.name);
    }, true);
    document.getElementById('join-class-form').addEventListener('submit', (event) => {
        event.preventDefault();
        handleJoinClass();
    });
});

async function handleJoinClass() {
    const codeInput = document.getElementById('join-code-input');
    const code = codeInput.value.trim().toUpperCase();
    if (!code) return showToast('Please enter a join code.', 'error');
    if (await joinClass(code)) {
        hideJoinModal();
        codeInput.value = '';
    }
}

// Shared by the Join modal and join links. Resolves true on success.
async function joinClass(code) {
    startLoader();
    try {
        const response = await fetch('/api/join-class', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${localStorage.getItem('token')}` },
            body: JSON.stringify({ join_code: code })
        });

        if (response.ok) {
            showToast("Successfully joined class!", "success");
            return true;
        }
        const data = await response.json().catch(() => ({}));
        showToast(response.status === 404 ? `No class uses the code ${code}. Check it with your instructor.` : (data.error || 'Error joining class.'), "error");
        return false;
    } catch (error) {
        showToast("Cannot reach the server.", "error");
        return false;
    } finally {
        stopLoader();
        loadEnrolledClasses();
    }
}

// ==========================================
// LEAVE A CLASS
// ==========================================
function confirmLeaveClass(classId, className) {
    document.getElementById('confirm-message').textContent =
        `Leave "${className}"? You'll need the join code to come back. Questions you asked stay in the class, still anonymous.`;
    document.getElementById('confirm-modal').style.display = 'flex';
    document.getElementById('confirm-yes-btn').onclick = () => {
        document.getElementById('confirm-modal').style.display = 'none';
        leaveClass(classId);
    };
}

async function leaveClass(classId) {
    startLoader();
    try {
        const response = await fetch(`/api/classes/${encodeURIComponent(classId)}/enrollment`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${localStorage.getItem('token')}` }
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) return showToast(data.error || 'Could not leave the class.', 'error');
        showToast('You left the class.', 'success');
        loadEnrolledClasses();
    } catch (error) {
        showToast('Cannot reach the server.', 'error');
    } finally {
        stopLoader();
    }
}