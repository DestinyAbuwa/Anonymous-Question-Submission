// ==========================================
// SVG ICONS
// ==========================================
const THEME_ICON_MOON = `<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/></svg>`;
const THEME_ICON_SUN = `<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`;

// ==========================================
// THEME LOGIC
// ==========================================
function applyTheme(theme) {
    // Apply the data-theme attribute to the root HTML tag so your CSS buckets update
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);

    const themeToggleButton = document.getElementById('theme-toggle');
    if (themeToggleButton) {
        // Swap the icon to show what the next click will do
        themeToggleButton.innerHTML = theme === 'dark' ? THEME_ICON_SUN : THEME_ICON_MOON;
    }
}

// Check storage immediately to prevent a white flash on load
const savedTheme = localStorage.getItem('theme') || 'light';
document.documentElement.setAttribute('data-theme', savedTheme);

// Wait for the HTML to load, then attach the listener to the button
document.addEventListener('DOMContentLoaded', () => {
    applyTheme(savedTheme); // Sets the correct initial SVG

    const themeToggleButton = document.getElementById('theme-toggle');
    if (themeToggleButton) {
        themeToggleButton.addEventListener('click', () => {
            const currentTheme = document.documentElement.getAttribute('data-theme');
            applyTheme(currentTheme === 'dark' ? 'light' : 'dark');
        });
    }
});

// ==========================================
// GLOBAL LOGOUT FUNCTION
// ==========================================
const AUTH_KEYS = ['token', 'role', 'userId', 'name'];

// Every page's "Log Out" button is marked data-action="logout" (no inline onclick, for the CSP)
document.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="logout"]')) logout();
});

function logout() {
    AUTH_KEYS.forEach(key => localStorage.removeItem(key));
    window.location.href = 'index.html';
}

// Clears the stored login and sends the user to the login page with an "expired" notice
window.redirectToLogin = function () {
    AUTH_KEYS.forEach(key => localStorage.removeItem(key));
    if (!window.location.pathname.endsWith('auth.html')) window.location.href = 'auth.html?expired=1';
};

// Any authenticated API call that comes back 401 means the token expired or was revoked.
// Wrapping fetch here covers every page's API calls in one place. Requests without an
// Authorization header (login, register, password reset) are left alone, so a wrong
// password still shows its normal error.
(function () {
    const originalFetch = window.fetch.bind(window);
    window.fetch = async function (input, init = {}) {
        const response = await originalFetch(input, init);
        const headers = new Headers(init.headers || {});
        if (response.status === 401 && headers.has('Authorization')) window.redirectToLogin();
        return response;
    };
})();

// ==========================================
// GLOBAL SECURITY HELPER
// ==========================================
// Escape any user-provided text before placing it inside an HTML template string
window.escapeHTML = function (value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
};

// ==========================================
// GLOBAL UI COMPONENTS (PHASE 5)
// ==========================================

document.addEventListener('DOMContentLoaded', () => {
    // Inject the loading bar and toast container into the page automatically
    document.body.insertAdjacentHTML('beforeend', `
        <div id="top-loader"></div>
        <div id="toast-container"></div>
    `);
});

// Toast Notification Engine
window.showToast = function (message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    // Default Info SVG
    let icon = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="toast-icon info"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>`;

    if (type === 'success') {
        icon = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="toast-icon success"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/></svg>`;
    }
    if (type === 'error') {
        icon = `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="toast-icon error"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>`;
    }

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.innerHTML = `<span style="display: flex; align-items: center;">${icon}</span> <span class="toast-message" style="font-weight: 500; font-size: 0.95rem;"></span>`;
    // Message is set as text so server/user strings can never inject HTML
    toast.querySelector('.toast-message').textContent = String(message);

    container.appendChild(toast);

    // Automatically dismiss after 3.5 seconds
    setTimeout(() => {
        toast.classList.add('toast-fade-out');
        toast.addEventListener('animationend', () => toast.remove());
    }, 3500);
};

// Animated Network Loading Bar
window.startLoader = function () {
    const loader = document.getElementById('top-loader');
    if (loader) {
        loader.style.opacity = '1';
        loader.style.width = '60%';
    }
};

window.stopLoader = function () {
    const loader = document.getElementById('top-loader');
    if (loader) {
        loader.style.width = '100%';
        setTimeout(() => {
            loader.style.opacity = '0';
            setTimeout(() => { loader.style.width = '0'; }, 400); // Reset after fade
        }, 300);
    }
};