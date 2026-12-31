// Rounded dropdowns shared by the instructor and student session pages. Load before the page script.

let openDropdown = null; // The one open dropdown: { root, close }

// Opens/closes `menu` from `trigger` (both inside `root`). Only one is open at a time; a click
// outside, Escape, or tabbing away closes it. Arrow keys, Home and End move between options.
function createDropdown(root, trigger, menu, onOpen) {
    const close = (refocus = false) => {
        if (menu.hidden) return;
        menu.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
        if (openDropdown === dropdown) openDropdown = null;
        if (refocus) trigger.focus();
    };
    const open = () => {
        openDropdown?.close();
        menu.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        openDropdown = dropdown;
        onOpen();
    };
    const dropdown = { root, menu, close };

    trigger.addEventListener('click', () => (menu.hidden ? open() : close()));
    trigger.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        if (menu.hidden) open();
    });
    menu.addEventListener('keydown', (event) => {
        if (event.target.matches('input')) return; // Let the text field use its own keys
        const options = [...menu.querySelectorAll('.dropdown-option')];
        const current = options.indexOf(document.activeElement);
        const next = {
            ArrowDown: Math.min(current + 1, options.length - 1),
            ArrowUp: Math.max(current - 1, 0),
            Home: 0,
            End: options.length - 1
        }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        options[next].focus();
    });
    root.addEventListener('focusout', (event) => {
        if (event.relatedTarget && !root.contains(event.relatedTarget)) close();
    });
    return dropdown;
}

document.addEventListener('pointerdown', (event) => {
    if (openDropdown && !openDropdown.root.contains(event.target)) openDropdown.close();
}, true);

// Capture phase + stopPropagation: Escape closes just the dropdown, not the dialog it sits in
document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !openDropdown) return;
    event.preventDefault();
    event.stopPropagation();
    openDropdown.close(true);
}, true);

// ==========================================
// QUESTION SORT (Top Voted / Most Recent)
// ==========================================
let feedSort = 'upvotes'; // or 'recent'; sent to the server as ?sort=

// Wires up the #feed-sort control; onChange runs after feedSort changes
function initSortControl(onChange) {
    const trigger = document.getElementById('feed-sort-toggle');
    const menu = document.getElementById('feed-sort-menu');
    const dropdown = createDropdown(document.getElementById('feed-sort'), trigger, menu,
        () => menu.querySelector('[aria-selected="true"]').focus());

    menu.addEventListener('click', (event) => {
        const option = event.target.closest('[data-sort]');
        if (!option) return;
        dropdown.close(true);
        if (option.dataset.sort === feedSort) return;
        feedSort = option.dataset.sort;
        menu.querySelectorAll('[data-sort]').forEach(o => o.setAttribute('aria-selected', String(o === option)));
        document.getElementById('feed-sort-label').textContent = option.textContent;
        trigger.setAttribute('aria-label', `Sort questions: ${option.textContent}`);
        onChange();
    });
}
