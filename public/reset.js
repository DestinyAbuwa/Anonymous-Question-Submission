// Password reset page: reads the emailed token from the URL and sets a new password
// via POST /api/update-password.

const params = new URLSearchParams(window.location.search);
const resetToken = params.get('token') || '';

document.addEventListener('DOMContentLoaded', () => {
    const form = document.getElementById('reset-form');

    // Tokens are 64 hex characters; anything else can't be valid, so skip the form
    if (!/^[a-f0-9]{64}$/.test(resetToken)) {
        document.getElementById('reset-invalid').hidden = false;
        return;
    }

    // Remove the token from the address bar and history now that it's in memory
    history.replaceState(null, '', 'reset.html');
    form.hidden = false;
    form.addEventListener('submit', handleResetSubmit);
});

async function handleResetSubmit(event) {
    event.preventDefault();
    const newPassword = document.getElementById('new-password').value;
    const confirmPassword = document.getElementById('confirm-password').value;

    if (newPassword.length < 6 || newPassword.length > 128) {
        return showToast('Password must be 6-128 characters.', 'error');
    }
    if (newPassword !== confirmPassword) {
        return showToast('The two passwords do not match.', 'error');
    }

    const button = document.getElementById('reset-submit-btn');
    button.disabled = true;
    startLoader();
    try {
        const response = await fetch('/api/update-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: resetToken, newPassword })
        });
        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            showToast(data.error || 'Could not reset your password.', 'error');
            if (response.status === 400 && /token/i.test(data.error || '')) {
                // The link expired or was already used: offer a fresh start
                document.getElementById('reset-form').hidden = true;
                document.getElementById('reset-invalid').hidden = false;
            }
            return;
        }

        showToast('Password updated! Redirecting to log in...', 'success');
        setTimeout(() => { window.location.href = 'auth.html'; }, 1500);
    } catch (error) {
        showToast('Cannot reach the server. Check your connection.', 'error');
    } finally {
        button.disabled = false;
        stopLoader();
    }
}
