document.addEventListener('DOMContentLoaded', () => {
    const role = localStorage.getItem('role');
    const token = localStorage.getItem('token');

    if (!token || !role) return window.location.href = 'auth.html';
    if (role === 'instructor') return window.location.href = 'instructor-home.html';

    document.getElementById('welcome-message').textContent = `Welcome, Student!`;
    loadEnrolledClasses();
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
            <div class="class-card-header"><h3>${escapeHTML(c.class_name)}</h3></div>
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
    document.getElementById('join-class-form').addEventListener('submit', (event) => {
        event.preventDefault();
        handleJoinClass();
    });
});

async function handleJoinClass() {
    const codeInput = document.getElementById('join-code-input');
    const token = localStorage.getItem('token');

    const code = codeInput.value.trim().toUpperCase();
    if (!code) return showToast('Please enter a join code.', 'error');

    startLoader();
    try {
        const response = await fetch('/api/join-class', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
            body: JSON.stringify({ join_code: code })
        });

        if (response.ok) {
            hideJoinModal();
            codeInput.value = '';
            loadEnrolledClasses();
            showToast("Successfully joined class!", "success");
        } else {
            const data = await response.json().catch(() => ({}));
            showToast(data.error || 'Error joining class.', "error");
        }
    } catch (error) {
        showToast("Cannot reach the server.", "error");
    } finally {
        stopLoader();
    }
}