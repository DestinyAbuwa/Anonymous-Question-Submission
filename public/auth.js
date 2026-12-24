// Sent here by redirectToLogin() (theme.js) after a token expired or was revoked.
// Runs after theme.js's DOMContentLoaded handler, which creates the toast container.
document.addEventListener('DOMContentLoaded', () => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('expired') === '1') {
        showToast('Your session expired. Please log in again.', 'info');
        history.replaceState(null, '', 'auth.html'); // Don't re-show it on refresh
    }
    // Arrived from a class join link (saved by student-home.js): joined right after logging in
    const pendingJoin = sessionStorage.getItem('pendingJoinCode');
    if (pendingJoin) showToast(`Log in or sign up to join class ${pendingJoin}.`, 'info');
});

// 1. UI Toggle Logic
const tabLogin = document.getElementById('tab-login');
const tabRegister = document.getElementById('tab-register');
const formLogin = document.getElementById('form-login');
const formRegister = document.getElementById('form-register');

tabLogin.addEventListener('click', () => {
    tabLogin.classList.add('active');
    tabRegister.classList.remove('active');
    formLogin.classList.remove('hidden-form');
    formRegister.classList.add('hidden-form');
});

tabRegister.addEventListener('click', () => {
    tabRegister.classList.add('active');
    tabLogin.classList.remove('active');
    formRegister.classList.remove('hidden-form');
    formLogin.classList.add('hidden-form');
});

// 2. Role Selector Logic
let selectedRole = 'Student';
document.querySelectorAll('.role-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
        // Handle active button styling
        document.querySelectorAll('.role-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');

        // Grab the exact role string to send to the server
        selectedRole = btn.getAttribute('data-role');

        // Safely check the role for the UI toggle by forcing it to lowercase
        const roleCheck = selectedRole.toLowerCase();
        const nameGroup = document.getElementById('name-input-group');

        // Show the name field only if they select instructor
        if (roleCheck === 'instructor') {
            nameGroup.style.display = 'block';
        } else {
            nameGroup.style.display = 'none';
        }
    });
});

// 3. Centralized Auth Handler
async function handleAuth(url, bodyData) {
    startLoader(); // Start the green network bar!

    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(bodyData)
        });

        const data = await response.json();

        if (response.ok) {
            localStorage.setItem('token', data.token);
            localStorage.setItem('role', data.role.toLowerCase());
            localStorage.setItem('userId', data.user_id);

            // NEW: Save the name if the server sends it back!
            if (data.name) {
                localStorage.setItem('name', data.name);
            } else {
                localStorage.removeItem('name'); // Clear it if they are just a student
            }

            setTimeout(() => {
                const role = String(data.role).toLowerCase();
                if (role === 'instructor') {
                    sessionStorage.removeItem('pendingJoinCode'); // Join links are for students
                    window.location.href = 'instructor-home.html';
                } else {
                    window.location.href = 'student-home.html';
                }
            }, 500);
        } else {
            showToast(data.error || "Authentication failed", "error");
        }
    } catch (error) {
        showToast("Server connection error.", "error");
    }

    stopLoader(); // Hide the network bar
}

// 4. Form Submit Listeners
formLogin.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = document.getElementById('login-email').value;
    const password = document.getElementById('login-password').value;
    handleAuth('/api/login', { email, password });
});

formRegister.addEventListener('submit', (e) => {
    e.preventDefault();
    const email = document.getElementById('reg-email').value;
    const password = document.getElementById('reg-password').value;
    const confirmPassword = document.getElementById('reg-password-confirm').value;
    // Catches a typo'd password before the account is created with it
    if (password !== confirmPassword) {
        document.getElementById('reg-password-confirm').focus();
        return showToast('The two passwords do not match.', 'error');
    }
    const full_name = document.getElementById('reg-name').value; // NEW: Grab the name!
    const body = { email, password, role: selectedRole, full_name };
    // Instructors must enter the invite code their administrator shared (checked on the server)
    if (selectedRole === 'Instructor') {
        body.instructor_code = document.getElementById('reg-instructor-code').value.trim();
    }
    handleAuth('/api/register', body);
});

// ==========================================
// FORGOT PASSWORD LOGIC
// ==========================================
function showResetModal() {
    document.getElementById('forgot-password-modal').style.display = 'flex';
}

function hideResetModal() {
    document.getElementById('forgot-password-modal').style.display = 'none';
}

async function handlePasswordReset() {
    const email = document.getElementById('reset-email-input').value;
    if (!email) return showToast('Please enter an email address.', 'error');

    startLoader();

    try {
        const response = await fetch('/api/reset-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email })
        });

        if (response.status === 429 || response.status === 400) {
            const data = await response.json().catch(() => null);
            showToast((data && data.error) || 'Please try again later.', 'error');
            return stopLoader();
        }

        // Even if the email isn't in the database, we show success to prevent email enumeration hacking
        showToast('If an account exists, a reset link has been sent.', 'success');
        hideResetModal();
        document.getElementById('reset-email-input').value = '';
    } catch (error) {
        showToast('Failed to send reset link.', 'error');
    }

    stopLoader();
}
// Wire up buttons here instead of inline onclick="" attributes (blocked by the Content-Security-Policy)
document.getElementById('forgot-password-link').addEventListener('click', (e) => {
    e.preventDefault();
    showResetModal();
});
document.getElementById('send-reset-btn').addEventListener('click', handlePasswordReset);
document.getElementById('cancel-reset-btn').addEventListener('click', hideResetModal);
document.getElementById('google-signin-btn').addEventListener('click', () => {
    showToast('Google sign-in is coming soon!', 'info');
});
