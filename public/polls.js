// Shared live-poll rendering for the student and instructor pages.
// A poll comes from GET /api/sessions/:id/polls. votes/total_votes are null while results are
// hidden (a student who hasn't voted on an open poll), so nobody is swayed by early counts.
// Load after theme.js (uses escapeHTML).

window.PollUI = {
    // canVote: show the choices as buttons (students, open polls). Clicks are handled by the page
    // through data-poll-id / data-option-id. actionsHTML: extra buttons (instructor close/delete).
    render(poll, { canVote = false, actionsHTML = '' } = {}) {
        const total = Number(poll.total_votes) || 0;
        const options = poll.options.map((option) => {
            const isMine = poll.my_option_id === option.option_id;
            const votes = Number(option.votes) || 0;
            const percent = poll.results_visible && total > 0 ? Math.round((votes / total) * 100) : 0;
            const result = poll.results_visible
                ? `<span class="poll-option-result">${percent}%<small> · ${votes}</small></span>`
                : '';
            const inner = `
                <span class="poll-option-fill" style="width: ${percent}%"></span>
                <span class="poll-option-label">${escapeHTML(option.label)}${isMine ? ' <em>(your vote)</em>' : ''}</span>
                ${result}`;
            return canVote
                ? `<button type="button" class="poll-option ${isMine ? 'is-mine' : ''}" data-poll-id="${Number(poll.poll_id)}"
                       data-option-id="${Number(option.option_id)}" aria-pressed="${isMine}">${inner}</button>`
                : `<div class="poll-option ${isMine ? 'is-mine' : ''}">${inner}</div>`;
        }).join('');

        let footer;
        if (!poll.results_visible) footer = 'Vote to see the results.';
        else footer = `${total} vote${total === 1 ? '' : 's'}${canVote && poll.my_option_id ? ' · tap another choice to change your vote' : ''}`;

        return `
            <article class="poll-card ${poll.is_open ? 'is-open' : 'is-closed'}">
                <div class="poll-card-header">
                    <span class="status-pill ${poll.is_open ? 'live' : ''}">
                        ${poll.is_open ? '<span class="status-dot"></span>Live poll' : 'Closed'}
                    </span>
                    ${actionsHTML ? `<span class="poll-card-actions">${actionsHTML}</span>` : ''}
                </div>
                <h3 class="poll-question">${escapeHTML(poll.question)}</h3>
                <div class="poll-options">${options}</div>
                <p class="poll-footer">${escapeHTML(footer)}</p>
            </article>`;
    }
};
