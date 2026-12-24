// Landing page: swap the login buttons for "Go to Dashboard" when the user is already signed in.
// (Kept in a file rather than an inline <script> so the Content-Security-Policy can block inline scripts.)
document.addEventListener('DOMContentLoaded', () => {
    const token = localStorage.getItem('token');
    const role = localStorage.getItem('role');

    if (token && role) {
        const dashboardUrl = role === 'instructor' ? 'instructor-home.html' : 'student-home.html';
        const navBtn = document.getElementById('nav-login-btn');
        navBtn.textContent = 'Go to Dashboard';
        navBtn.href = dashboardUrl;
        const heroBtn = document.getElementById('hero-cta-btn');
        heroBtn.textContent = 'Go to Dashboard';
        heroBtn.href = dashboardUrl;
    }
});
