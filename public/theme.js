// ==========================================
// SVG ICONS
// ==========================================
const THEME_ICON_MOON = `<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/></svg>`;
const THEME_ICON_SUN = `<svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>`;

// ==========================================
// THEME LOGIC
// ==========================================
// How it works: the choice is saved in this browser (localStorage) and applies to every page,
// logged in or not. Until someone clicks the toggle, the page follows the device's light/dark
// setting. Every page has the toggle: in the navbar, or floating top-right on the login and
// password-reset pages (which have no navbar).
const systemDark = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const currentTheme = () => localStorage.getItem('theme') || (systemDark && systemDark.matches ? 'dark' : 'light');

function renderTheme(theme) {
    // Apply the data-theme attribute to the root HTML tag so your CSS buckets update
    document.documentElement.setAttribute('data-theme', theme);

    const themeToggleButton = document.getElementById('theme-toggle');
    if (themeToggleButton) {
        // Swap the icon to show what the next click will do
        themeToggleButton.innerHTML = theme === 'dark' ? THEME_ICON_SUN : THEME_ICON_MOON;
        const label = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
        themeToggleButton.setAttribute('aria-label', label);
        themeToggleButton.title = label;
    }
}

// A click is an explicit choice: remember it (from then on the device setting is ignored)
function applyTheme(theme) {
    localStorage.setItem('theme', theme);
    renderTheme(theme);
}

// Set immediately (this script is in <head>) to prevent a white flash on load
document.documentElement.setAttribute('data-theme', currentTheme());

// Follow the device setting live while no choice has been made
systemDark?.addEventListener?.('change', () => {
    if (!localStorage.getItem('theme')) renderTheme(currentTheme());
});

// Keep other open tabs in step when the theme is switched in one of them
window.addEventListener('storage', (event) => {
    if (event.key === 'theme') renderTheme(currentTheme());
});

// Wait for the HTML to load, then attach the listener to the button
document.addEventListener('DOMContentLoaded', () => {
    renderTheme(currentTheme()); // Sets the correct initial SVG

    const themeToggleButton = document.getElementById('theme-toggle');
    if (themeToggleButton) {
        themeToggleButton.type = 'button';
        themeToggleButton.addEventListener('click', () => {
            applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
        });
    }

    enhancePasswordFields();
});

// ==========================================
// SHOW / HIDE PASSWORD
// ==========================================
const EYE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/></svg>';

// Adds an eye button inside every password field on the page
function enhancePasswordFields() {
    document.querySelectorAll('input[type="password"]').forEach((input) => {
        if (input.parentElement.classList.contains('password-field')) return;
        const wrapper = document.createElement('div');
        wrapper.className = 'password-field';
        // The input's spacing moves to the wrapper so the button stays centred on the input
        wrapper.style.marginBottom = input.style.marginBottom;
        input.style.marginBottom = '0';
        input.parentNode.insertBefore(wrapper, input);
        wrapper.appendChild(input);

        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'password-toggle';
        const sync = () => {
            const shown = input.type === 'text';
            button.innerHTML = shown ? EYE_OFF_ICON : EYE_ICON;
            button.setAttribute('aria-label', shown ? 'Hide password' : 'Show password');
            button.setAttribute('aria-pressed', String(shown));
        };
        button.addEventListener('click', () => {
            input.type = input.type === 'password' ? 'text' : 'password';
            sync();
            input.focus();
        });
        sync();
        wrapper.appendChild(button);
    });
}

// ==========================================
// GLOBAL LOGOUT FUNCTION
// ==========================================
const AUTH_KEYS = ['token', 'role', 'userId', 'name'];

// Every page's "Log Out" button is marked data-action="logout" (no inline onclick, for the CSP)
document.addEventListener('click', (event) => {
    if (event.target.closest('[data-action="logout"]')) confirmLogout();
});

// Asks before logging out. A native <dialog> opened with showModal() handles Escape, keeps Tab
// inside the dialog, and gives focus back to the Log Out button when it closes.
function confirmLogout() {
    let dialog = document.getElementById('logout-dialog');
    if (!dialog) {
        document.body.insertAdjacentHTML('beforeend', `
            <dialog id="logout-dialog" class="logout-dialog" aria-labelledby="logout-dialog-title" aria-describedby="logout-dialog-text">
                <div class="logout-dialog-body">
                    <h3 id="logout-dialog-title">Log out of ClassQ&amp;A?</h3>
                    <p id="logout-dialog-text">You'll need to log in again to get back to your classes.</p>
                    <div class="logout-dialog-actions">
                        <button type="button" class="logout-cancel-btn" data-logout-cancel>Cancel</button>
                        <button type="button" class="btn-danger" data-logout-confirm>Log Out</button>
                    </div>
                </div>
            </dialog>`);
        dialog = document.getElementById('logout-dialog');
        dialog.addEventListener('click', (event) => {
            if (event.target.closest('[data-logout-confirm]')) return logout();
            // The body fills the dialog, so a click on the dialog itself is a click on the backdrop
            if (event.target === dialog || event.target.closest('[data-logout-cancel]')) dialog.close();
        });
    }
    if (!dialog.open) dialog.showModal();
}

function logout() {
    AUTH_KEYS.forEach(key => localStorage.removeItem(key));
    window.location.href = '/';
}

// Clears the stored login and sends the user to the login page with an "expired" notice
window.redirectToLogin = function () {
    AUTH_KEYS.forEach(key => localStorage.removeItem(key));
    if (!/^\/login\/?$/.test(window.location.pathname)) window.location.href = '/login?expired=1';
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
// Repeats of a toast that is still showing don't stack: the existing one gets a "×N" counter and
// stays up longer (e.g. a student mashing Submit on a rejected question). At most MAX_TOASTS show
// at once; the oldest is dropped first.
const TOAST_DURATION_MS = 3500;
const MAX_TOASTS = 3;
const openToasts = new Map(); // "type|message" -> { el, timer, count }

function dismissToast(key) {
    const entry = openToasts.get(key);
    if (!entry) return;
    openToasts.delete(key);
    clearTimeout(entry.timer);
    entry.el.classList.remove('toast-bump'); // Its animation would override the fade-out
    entry.el.classList.add('toast-fade-out');
    entry.el.addEventListener('animationend', () => entry.el.remove(), { once: true });
    setTimeout(() => entry.el.remove(), 500); // In case animations are disabled (no animationend)
}

window.showToast = function (message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;

    const key = `${type}|${message}`;
    const existing = openToasts.get(key);
    if (existing) {
        existing.count++;
        const counter = existing.el.querySelector('.toast-count');
        counter.textContent = `\u00D7${existing.count}`; // "×N"
        counter.hidden = false;
        // Restart the bump animation so the repeat is noticeable
        existing.el.classList.remove('toast-bump');
        void existing.el.offsetWidth;
        existing.el.classList.add('toast-bump');
        clearTimeout(existing.timer);
        existing.timer = setTimeout(() => dismissToast(key), TOAST_DURATION_MS);
        return;
    }

    // Make room: drop the oldest toasts (Map keeps insertion order)
    while (openToasts.size >= MAX_TOASTS) dismissToast(openToasts.keys().next().value);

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
    // role="status" so screen readers announce it; errors use "alert"
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.innerHTML = `<span style="display: flex; align-items: center;">${icon}</span> <span class="toast-message" style="font-weight: 500; font-size: 0.95rem;"></span><span class="toast-count" hidden></span>`;
    // Message is set as text so server/user strings can never inject HTML
    toast.querySelector('.toast-message').textContent = String(message);

    container.appendChild(toast);
    openToasts.set(key, { el: toast, count: 1, timer: setTimeout(() => dismissToast(key), TOAST_DURATION_MS) });
};

// Copies text to the clipboard. navigator.clipboard needs a secure context (https or localhost),
// so plain-http LAN testing falls back to a hidden textarea. Resolves true on success.
window.copyToClipboard = async function (text) {
    try {
        if (navigator.clipboard && window.isSecureContext) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch { /* permission denied: try the fallback */ }
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    area.remove();
    return ok;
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