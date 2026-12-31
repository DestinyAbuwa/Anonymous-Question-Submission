// End-to-end smoke tests: boots the real server against MySQL and exercises the main flows.
// Run with:  npm test
//
// Uses the database from .env, or TEST_DB_NAME if set (recommended: a separate database
// created with `npm run db:init`). Every user it creates has a zz_test_<random>@example.test
// email, and everything it creates is deleted again in after(), even when tests fail.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
const { connectionOptions } = require('../config/connection');

const ROOT = path.join(__dirname, '..');
const PORT = 5000 + Math.floor(Math.random() * 1000);
const BASE = `http://localhost:${PORT}`;
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const INVITE_CODE = 'smoke-test-invite-code';
const PASSWORD = 'secret123';
const email = (who) => `zz_test_${RUN}_${who}@example.test`;

let server;
let serverOutput = '';
let db;
const created = { emails: [], classIds: [] };
const users = {}; // who -> { token, id }

// ---------- helpers ----------
async function api(pathname, { method = 'GET', token, body, raw = false } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${BASE}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (raw) return response;
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data, headers: response.headers };
}

async function register(who, extra = {}) {
    created.emails.push(email(who));
    return api('/api/register', { method: 'POST', body: { email: email(who), password: PASSWORD, ...extra } });
}

async function waitFor(check, timeoutMs, label) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try { if (await check()) return; } catch { /* not ready yet */ }
        await new Promise(r => setTimeout(r, 200));
    }
    throw new Error(`Timed out waiting for ${label}.\nServer output:\n${serverOutput}`);
}

// Minimal Socket.IO client over the raw WebSocket protocol (no extra dependency).
// Returns every packet received within `ms`.
function socketSession({ token, joinSessionId, ms = 1500 }) {
    return new Promise((resolve) => {
        const ws = new WebSocket(`ws://localhost:${PORT}/socket.io/?EIO=4&transport=websocket`);
        const packets = [];
        ws.onmessage = (event) => {
            const msg = String(event.data);
            packets.push(msg);
            if (msg.startsWith('0{')) ws.send(token ? `40${JSON.stringify({ token })}` : '40');
            else if (msg.startsWith('40{') && joinSessionId) ws.send(`42["joinSession",${joinSessionId}]`);
            else if (msg === '2') ws.send('3'); // Heartbeat
        };
        setTimeout(() => { ws.close(); resolve(packets); }, ms);
    });
}

// ---------- lifecycle ----------
before(async () => {
    const dbName = process.env.TEST_DB_NAME || process.env.DB_NAME;
    db = await mysql.createConnection({ ...connectionOptions(), database: dbName });

    server = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: {
            ...process.env,
            PORT: String(PORT),
            NODE_ENV: 'test',
            DB_NAME: dbName,
            INSTRUCTOR_SIGNUP_CODE: INVITE_CODE,
            SMTP_HOST: '',             // Never send real email: reset links are printed instead
            APP_URL: BASE
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    server.stdout.on('data', (chunk) => { serverOutput += chunk; });
    server.stderr.on('data', (chunk) => { serverOutput += chunk; });

    await waitFor(async () => (await api('/healthz')).status === 200, 30000, 'GET /healthz to return 200');

    // Cast: instructor, enrolled student, outsider student
    const inst = await register('inst', { role: 'Instructor', full_name: 'Smoke Test', instructor_code: INVITE_CODE });
    assert.equal(inst.status, 201, JSON.stringify(inst.data));
    const stu = await register('stu');
    const out = await register('out');
    users.inst = { token: inst.data.token, id: inst.data.user_id };
    users.stu = { token: stu.data.token, id: stu.data.user_id };
    users.out = { token: out.data.token, id: out.data.user_id };
});

after(async () => {
    try {
        // Deleting a class removes its sessions, questions, tags, votes and enrollments
        for (const classId of created.classIds) {
            await api(`/api/classes/${classId}`, { method: 'DELETE', token: users.inst?.token });
        }
        if (created.emails.length) {
            await db.query('DELETE FROM Users WHERE email IN (?)', [created.emails]);
        }
    } finally {
        await db?.end();
        server?.kill();
    }
});

// ---------- tests ----------
describe('health', () => {
    it('reports the database as up', async () => {
        const res = await api('/healthz');
        assert.equal(res.status, 200);
        assert.equal(res.data.database, 'up');
    });

    it('serves pages at clean URLs and redirects the old .html paths', async () => {
        const pages = {
            '/login': 'auth.html',
            '/reset': 'reset.html',
            '/dashboard': 'instructor-home.html',
            '/instructor': 'instructor.html',
            '/classes': 'student-home.html',
            '/student': 'student.html'
        };
        for (const [clean, file] of Object.entries(pages)) {
            const page = await fetch(`${BASE}${clean}?classId=1`, { redirect: 'manual' });
            assert.equal(page.status, 200, clean);
            assert.match(page.headers.get('content-type'), /text\/html/);
            assert.equal(await page.text(), fs.readFileSync(path.join(ROOT, 'public', file), 'utf8'), clean);

            const old = await fetch(`${BASE}/${file}?classId=1&token=a%20b`, { redirect: 'manual' });
            assert.equal(old.status, 301, file);
            assert.equal(old.headers.get('location'), `${clean}?classId=1&token=a%20b`);
        }
        const home = await fetch(`${BASE}/index.html`, { redirect: 'manual' });
        assert.equal(home.status, 301);
        assert.equal(home.headers.get('location'), '/');
    });

    it('sends security headers with a strict CSP', async () => {
        const res = await api('/healthz');
        const csp = res.headers.get('content-security-policy');
        assert.match(csp, /script-src 'self'/);
        assert.match(csp, /script-src-attr 'none'/);
        assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    });
});

describe('auth', () => {
    it('gives the same error for a wrong password and an unknown email', async () => {
        const wrong = await api('/api/login', { method: 'POST', body: { email: email('stu'), password: 'nope' } });
        const unknown = await api('/api/login', { method: 'POST', body: { email: email('nobody'), password: 'nope' } });
        assert.equal(wrong.status, 401);
        assert.equal(unknown.status, 401);
        assert.equal(wrong.data.error, unknown.data.error);
    });

    it('returns 401 for garbage and expired tokens', async () => {
        assert.equal((await api('/api/my-classes', { token: 'not.a.token' })).status, 401);
        const expired = jwt.sign({ user_id: users.stu.id, role: 'Student' }, process.env.JWT_SECRET, { expiresIn: -10 });
        assert.equal((await api('/api/my-classes', { token: expired })).status, 401);
    });

    it('requires the invite code for instructor sign-up', async () => {
        const missing = await register('inst_nocode', { role: 'Instructor' });
        const wrong = await register('inst_badcode', { role: 'Instructor', instructor_code: 'wrong-code' });
        assert.equal(missing.status, 403);
        assert.equal(wrong.status, 403);
    });

    it('does not require a code for student sign-up', async () => {
        const res = await register('stu2');
        assert.equal(res.status, 201);
        assert.equal(res.data.role, 'Student');
    });
});

describe('classes, sessions and access control', () => {
    const ctx = {};

    before(async () => {
        const cls = await api('/api/create-class', { method: 'POST', token: users.inst.token, body: { class_name: 'Smoke Test Class' } });
        assert.equal(cls.status, 201, JSON.stringify(cls.data));
        const mine = await api('/api/my-classes', { token: users.inst.token });
        ctx.classId = mine.data.find(c => c.join_code === cls.data.join_code).class_id;
        created.classIds.push(ctx.classId);

        const joined = await api('/api/join-class', { method: 'POST', token: users.stu.token, body: { join_code: cls.data.join_code } });
        assert.equal(joined.status, 200, JSON.stringify(joined.data));

        const session = await api('/api/sessions/start', { method: 'POST', token: users.inst.token, body: { class_id: ctx.classId, session_name: 'Smoke' } });
        assert.equal(session.status, 201);
        ctx.sessionId = session.data.session_id;
    });

    it('lets members read questions and blocks everyone else', async () => {
        assert.equal((await api(`/api/questions/${ctx.sessionId}`)).status, 401);
        assert.equal((await api(`/api/questions/${ctx.sessionId}`, { token: users.out.token })).status, 403);
        assert.equal((await api(`/api/questions/${ctx.sessionId}`, { token: users.stu.token })).status, 200);
        assert.equal((await api(`/api/questions/${ctx.sessionId}`, { token: users.inst.token })).status, 200);
    });

    it('hides class details (and the join code) from non-members', async () => {
        assert.equal((await api(`/api/classes/${ctx.classId}`, { token: users.out.token })).status, 404);
        assert.equal((await api(`/api/classes/${ctx.classId}`, { token: users.stu.token })).status, 200);
    });

    it('exports an empty session as 204', async () => {
        const res = await api(`/api/sessions/${ctx.sessionId}/export`, { token: users.inst.token, raw: true });
        assert.equal(res.status, 204);
    });

    it('only lets members post and upvote', async () => {
        const outsiderPost = await api('/api/questions', { method: 'POST', token: users.out.token, body: { session_id: ctx.sessionId, content: 'hi' } });
        assert.equal(outsiderPost.status, 403);

        const posts = [
            { content: 'Plain question', tags: ['Urgent', 'Clarification'] },
            { content: 'Has, commas and "quotes"\nand a newline' },
            { content: '=HYPERLINK("http://example.test")', tags: ['Exam-Related'] }
        ];
        for (const body of posts) {
            const res = await api('/api/questions', { method: 'POST', token: users.stu.token, body: { session_id: ctx.sessionId, ...body } });
            assert.equal(res.status, 201, JSON.stringify(res.data));
        }

        const list = await api(`/api/questions/${ctx.sessionId}?sort=recent`, { token: users.stu.token });
        ctx.questionIds = list.data.map(q => q.question_id).sort((a, b) => a - b);
        assert.equal(ctx.questionIds.length, 3);

        assert.equal((await api(`/api/questions/${ctx.questionIds[0]}/upvote`, { method: 'POST', token: users.out.token })).status, 403);
        assert.equal((await api(`/api/questions/${ctx.questionIds[0]}/upvote`, { method: 'POST', token: users.stu.token })).status, 200);
    });

    it('exports a valid, safely escaped CSV to the owner only', async () => {
        await api(`/api/questions/${ctx.questionIds[0]}/answer`, { method: 'PATCH', token: users.inst.token });
        await api(`/api/questions/${ctx.questionIds[1]}/pin`, { method: 'PATCH', token: users.inst.token });

        assert.equal((await api(`/api/sessions/${ctx.sessionId}/export`, { token: users.stu.token })).status, 404);
        assert.equal((await api(`/api/sessions/${ctx.sessionId}/export`, { token: users.out.token })).status, 404);

        const res = await api(`/api/sessions/${ctx.sessionId}/export`, { token: users.inst.token, raw: true });
        assert.equal(res.status, 200);
        assert.match(res.headers.get('content-type'), /^text\/csv; charset=utf-8/);
        assert.match(res.headers.get('content-disposition'), /^attachment; filename=".+\.csv"; filename\*=UTF-8''/);

        const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
        assert.equal(csv.charCodeAt(0), 0xFEFF, 'starts with a UTF-8 BOM');
        const lines = csv.slice(1).split('\r\n');
        assert.equal(lines[0], '"Question ID","Submitted At (UTC)","Question","Tags","Upvotes","Status","Answered","Pinned"');
        assert.match(lines[1], /,"Plain question","Clarification; Urgent","1","Answered","Yes","No"$/);
        assert.match(csv, /"Has, commas and ""quotes""\nand a newline","","0","Pending","No","Yes"/);
        assert.match(csv, /"'=HYPERLINK\(""http:\/\/example\.test""\)"/, 'formula is neutralized');
        assert.ok(csv.endsWith('\r\n'));
    });

    it('lists past sessions with counts to the owner only', async () => {
        assert.equal((await api(`/api/classes/${ctx.classId}/sessions`, { token: users.stu.token })).status, 404);
        assert.equal((await api(`/api/classes/${ctx.classId}/sessions`, { token: users.out.token })).status, 404);

        const res = await api(`/api/classes/${ctx.classId}/sessions`, { token: users.inst.token });
        assert.equal(res.status, 200);
        const session = res.data.find(s => s.session_id === ctx.sessionId);
        assert.ok(session, 'the session is listed');
        assert.equal(session.session_name, 'Smoke');
        assert.equal(session.is_active, true);
        assert.equal(session.question_count, 3);
        assert.equal(session.answered_count, 1);
        assert.match(session.first_question_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    });

    it('rate-limits question spam per user', async () => {
        // 3 questions already posted this minute; the limit is 5
        const statuses = [];
        for (let i = 0; i < 3; i++) {
            const res = await api('/api/questions', { method: 'POST', token: users.stu.token, body: { session_id: ctx.sessionId, content: `spam ${i}` } });
            statuses.push(res.status);
        }
        assert.deepEqual(statuses, [201, 201, 429]);
    });

    it('authenticates sockets and only lets members join a session room', { skip: typeof WebSocket === 'undefined' && 'needs Node 22+ (global WebSocket)' }, async () => {
        const anonymous = await socketSession({ joinSessionId: ctx.sessionId });
        assert.ok(anonymous.some(p => p.startsWith('44') && p.includes('unauthorized')), 'no-token socket is rejected');

        const outsider = await socketSession({ token: users.out.token, joinSessionId: ctx.sessionId });
        assert.ok(outsider.some(p => p.startsWith('40{')), 'outsider connects');
        assert.ok(!outsider.some(p => p.includes('participantCount')), 'but is never added to the session room');

        const member = await socketSession({ token: users.stu.token, joinSessionId: ctx.sessionId });
        assert.ok(member.some(p => p.includes('"participantCount"')), 'member joins the session room');
    });
});

describe('recurring schedules', () => {
    const ctx = {};

    // Creates a schedule through the API and returns its session_id
    async function createSchedule(name) {
        const res = await api('/api/sessions/schedule', {
            method: 'POST', token: users.inst.token,
            body: { class_id: ctx.classId, session_name: name, start_time: '03:00', end_time: '04:00', recurring_days: 'M,W' }
        });
        assert.equal(res.status, 201, JSON.stringify(res.data));
        const list = await api('/api/instructor/schedules', { token: users.inst.token });
        return list.data.find(s => s.class_id === ctx.classId && s.session_name === name).session_id;
    }
    const history = async () => (await api(`/api/classes/${ctx.classId}/sessions`, { token: users.inst.token })).data;
    const schedules = async () => (await api('/api/instructor/schedules', { token: users.inst.token })).data;

    before(async () => {
        const cls = await api('/api/create-class', { method: 'POST', token: users.inst.token, body: { class_name: 'Smoke Schedules' } });
        const mine = await api('/api/my-classes', { token: users.inst.token });
        ctx.classId = mine.data.find(c => c.join_code === cls.data.join_code).class_id;
        created.classIds.push(ctx.classId);

        // Own student so the question rate limit of the other suite doesn't interfere
        const stu = await register('sched_stu');
        ctx.student = stu.data.token;
        await api('/api/join-class', { method: 'POST', token: ctx.student, body: { join_code: cls.data.join_code } });

        const [cols] = await db.query(
            "SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Sessions' AND COLUMN_NAME IN ('schedule_id', 'started_at', 'ends_at')"
        );
        ctx.migrated = cols.length === 3;
    });

    it('lists an idle schedule under Upcoming but not Past Sessions, and deletes it for the owner only', async () => {
        const id = await createSchedule('Idle schedule');
        assert.ok(!(await history()).some(s => s.session_id === id), 'an empty schedule template is not a past session');

        assert.equal((await api(`/api/schedules/${id}`, { method: 'DELETE', token: ctx.student })).status, 404);
        assert.equal((await api(`/api/schedules/${id}`, { method: 'DELETE', token: users.out.token })).status, 404);

        const res = await api(`/api/schedules/${id}`, { method: 'DELETE', token: users.inst.token });
        assert.equal(res.status, 200);
        assert.equal(res.data.kept_as_past_session, false);
        assert.ok(!(await schedules()).some(s => s.session_id === id), 'gone from Upcoming Schedules');
        assert.equal((await api(`/api/schedules/${id}`, { method: 'DELETE', token: users.inst.token })).status, 404);
    });

    it('refuses to delete a one-off session as a schedule', async () => {
        const live = await api('/api/sessions/start', { method: 'POST', token: users.inst.token, body: { class_id: ctx.classId, session_name: 'One-off' } });
        assert.equal((await api(`/api/schedules/${live.data.session_id}`, { method: 'DELETE', token: users.inst.token })).status, 404);
        await api(`/api/sessions/${live.data.session_id}/end`, { method: 'PATCH', token: users.inst.token });
    });

    it('keeps the questions of an old-style schedule when it is deleted', async () => {
        // Before per-meeting sessions, the schedule row itself went live and held questions
        const id = await createSchedule('Old-style schedule');
        await db.query('UPDATE Sessions SET is_active = TRUE WHERE session_id = ?', [id]);
        const post = await api('/api/questions', { method: 'POST', token: ctx.student, body: { session_id: id, content: 'Old-style question' } });
        assert.equal(post.status, 201, JSON.stringify(post.data));

        const res = await api(`/api/schedules/${id}`, { method: 'DELETE', token: users.inst.token });
        assert.equal(res.status, 200);
        assert.equal(res.data.kept_as_past_session, true);
        assert.ok(!(await schedules()).some(s => s.session_id === id), 'no longer scheduled');

        const past = (await history()).find(s => s.session_id === id);
        assert.ok(past, 'still listed under Past Sessions');
        assert.equal(past.question_count, 1);
        assert.equal(past.is_active, false);
        assert.equal(past.recurring_days, null);
    });

    it('shows a running meeting as live and keeps past meetings when the schedule is deleted', async (t) => {
        if (!ctx.migrated) return t.skip('database not migrated (npm run db:migrate)');
        const id = await createSchedule('Per-meeting schedule');

        // What the scheduler inserts when a meeting starts (ends_at in the future)
        const [meeting] = await db.query(
            `INSERT INTO Sessions (class_id, session_name, is_active, schedule_id, started_at, ends_at)
             VALUES (?, 'Per-meeting schedule', TRUE, ?, NOW(), NOW() + INTERVAL 1 HOUR)`,
            [ctx.classId, id]
        );
        const meetingId = meeting.insertId;

        assert.equal((await schedules()).find(s => s.session_id === id).is_active, 1, 'schedule shows Live now');
        const active = await api(`/api/classes/${ctx.classId}/active-session`, { token: ctx.student });
        assert.equal(active.data.session.session_id, meetingId, 'students are sent to the meeting, not the schedule');
        assert.equal((await api('/api/questions', { method: 'POST', token: ctx.student, body: { session_id: meetingId, content: 'Meeting question' } })).status, 201);

        const res = await api(`/api/schedules/${id}`, { method: 'DELETE', token: users.inst.token });
        assert.equal(res.data.kept_as_past_session, false, 'the template itself held no questions');

        const past = (await history()).find(s => s.session_id === meetingId);
        assert.ok(past, 'the meeting is kept');
        assert.equal(past.question_count, 1);
        assert.equal(past.is_active, true, 'a running meeting is not cut off');
        assert.match(past.started_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        const [[row]] = await db.query('SELECT schedule_id FROM Sessions WHERE session_id = ?', [meetingId]);
        assert.equal(row.schedule_id, null, 'detached from the deleted schedule');

        await api(`/api/sessions/${meetingId}/end`, { method: 'PATCH', token: users.inst.token });
    });
});

describe('moderation, class management and polls', () => {
    const ctx = {};
    const listAs = async (token) => (await api(`/api/questions/${ctx.sessionId}`, { token })).data;
    const ask = (token, content) => api('/api/questions', { method: 'POST', token, body: { session_id: ctx.sessionId, content } });

    before(async () => {
        const cls = await api('/api/create-class', { method: 'POST', token: users.inst.token, body: { class_name: 'Smoke Moderation' } });
        ctx.joinCode = cls.data.join_code;
        const mine = await api('/api/my-classes', { token: users.inst.token });
        ctx.classId = mine.data.find(c => c.join_code === ctx.joinCode).class_id;
        created.classIds.push(ctx.classId);

        for (const who of ['mod_a', 'mod_b']) {
            const reg = await register(who);
            ctx[who] = { token: reg.data.token, id: reg.data.user_id };
            await api('/api/join-class', { method: 'POST', token: reg.data.token, body: { join_code: ctx.joinCode } });
        }
        const session = await api('/api/sessions/start', { method: 'POST', token: users.inst.token, body: { class_id: ctx.classId, session_name: 'Moderation' } });
        ctx.sessionId = session.data.session_id;
    });

    it('marks your own questions and upvotes without revealing authors', async () => {
        assert.equal((await ask(ctx.mod_a.token, 'Question from A')).status, 201);
        const id = (await listAs(ctx.mod_a.token))[0].question_id;
        ctx.questionA = id;
        await api(`/api/questions/${id}/upvote`, { method: 'POST', token: ctx.mod_b.token });

        const [forA] = await listAs(ctx.mod_a.token);
        const [forB] = await listAs(ctx.mod_b.token);
        assert.equal(forA.is_mine, true);
        assert.equal(forA.my_upvote, false);
        assert.equal(forB.is_mine, false);
        assert.equal(forB.my_upvote, true);
        assert.ok(!('user_id' in forA), 'the author id is never sent');
    });

    it('keeps answered questions in the feed with their status', async () => {
        await api(`/api/questions/${ctx.questionA}/answer`, { method: 'PATCH', token: users.inst.token });
        const [q] = await listAs(ctx.mod_b.token);
        assert.equal(q.status, 'Answered');
        await api(`/api/questions/${ctx.questionA}/live`, { method: 'PATCH', token: users.inst.token, body: { status: 'Pending' } });
        assert.equal((await listAs(ctx.mod_b.token))[0].status, 'Pending', 'reopened');
    });

    it('lets only the instructor remove a question, and hides it everywhere', async () => {
        assert.equal((await ask(ctx.mod_b.token, 'Rude but clean question')).status, 201);
        const id = (await listAs(ctx.mod_b.token)).find(q => q.content === 'Rude but clean question').question_id;

        assert.equal((await api(`/api/questions/${id}/remove`, { method: 'PATCH', token: ctx.mod_a.token })).status, 403);
        assert.equal((await api(`/api/questions/${id}/remove`, { method: 'PATCH', token: users.inst.token })).status, 200);

        assert.ok(!(await listAs(ctx.mod_a.token)).some(q => q.question_id === id), 'hidden from students');
        assert.ok(!(await listAs(users.inst.token)).some(q => q.question_id === id), 'hidden from the instructor feed');
        assert.equal((await api(`/api/questions/${id}/upvote`, { method: 'POST', token: ctx.mod_a.token })).status, 404);

        const csv = await (await api(`/api/sessions/${ctx.sessionId}/export`, { token: users.inst.token, raw: true })).text();
        assert.match(csv, /"Rude but clean question","","0","Removed"/);
    });

    it("lets students delete only their own questions", async () => {
        assert.equal((await api(`/api/questions/${ctx.questionA}`, { method: 'DELETE', token: ctx.mod_b.token })).status, 404);
        assert.equal((await api(`/api/questions/${ctx.questionA}`, { method: 'DELETE', token: users.inst.token })).status, 404);
        assert.equal((await api(`/api/questions/${ctx.questionA}`, { method: 'DELETE', token: ctx.mod_a.token })).status, 200);
        assert.ok(!(await listAs(ctx.mod_a.token)).some(q => q.question_id === ctx.questionA));
    });

    it('only lets instructors create classes', async () => {
        const res = await api('/api/create-class', { method: 'POST', token: ctx.mod_a.token, body: { class_name: 'Sneaky' } });
        assert.equal(res.status, 403);
    });

    it('gives the instructor a join link with a QR code, and redirects /join/CODE', async () => {
        assert.equal((await api(`/api/classes/${ctx.classId}/join-link`, { token: ctx.mod_a.token })).status, 404);
        const res = await api(`/api/classes/${ctx.classId}/join-link`, { token: users.inst.token });
        assert.equal(res.status, 200);
        assert.equal(res.data.url, `${BASE}/join/${ctx.joinCode}`);
        assert.match(res.data.qr, /^data:image\/svg\+xml;base64,/);

        const redirect = await fetch(`${BASE}/join/${ctx.joinCode.toLowerCase()}`, { redirect: 'manual' });
        assert.equal(redirect.status, 302);
        assert.equal(redirect.headers.get('location'), `/classes?join=${ctx.joinCode}`);
    });

    it('regenerates the join code so the old one stops working', async () => {
        assert.equal((await api(`/api/classes/${ctx.classId}/join-code`, { method: 'POST', token: ctx.mod_a.token })).status, 404);
        const res = await api(`/api/classes/${ctx.classId}/join-code`, { method: 'POST', token: users.inst.token });
        assert.equal(res.status, 200);
        assert.match(res.data.join_code, /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/);
        assert.notEqual(res.data.join_code, ctx.joinCode);

        assert.equal((await api('/api/join-class', { method: 'POST', token: users.out.token, body: { join_code: ctx.joinCode } })).status, 404);
        ctx.joinCode = res.data.join_code;
    });

    it('lists students, lets the instructor remove one, and lets a student leave', async () => {
        assert.equal((await api(`/api/classes/${ctx.classId}/students`, { token: ctx.mod_a.token })).status, 404);
        const roster = await api(`/api/classes/${ctx.classId}/students`, { token: users.inst.token });
        assert.deepEqual(roster.data.map(s => s.user_id).sort(), [ctx.mod_a.id, ctx.mod_b.id].sort());

        const removed = await api(`/api/classes/${ctx.classId}/students/${ctx.mod_a.id}`, { method: 'DELETE', token: users.inst.token });
        assert.equal(removed.status, 200);
        assert.equal((await api(`/api/questions/${ctx.sessionId}`, { token: ctx.mod_a.token })).status, 403, 'removed student loses access');

        // Rejoin for the poll tests below, then check leaving works
        await api('/api/join-class', { method: 'POST', token: ctx.mod_a.token, body: { join_code: ctx.joinCode } });
        assert.equal((await api(`/api/classes/${ctx.classId}/enrollment`, { method: 'DELETE', token: users.out.token })).status, 404);
        await api('/api/join-class', { method: 'POST', token: users.out.token, body: { join_code: ctx.joinCode } });
        assert.equal((await api(`/api/classes/${ctx.classId}/enrollment`, { method: 'DELETE', token: users.out.token })).status, 200);
        assert.equal((await api(`/api/questions/${ctx.sessionId}`, { token: users.out.token })).status, 403);
    });

    it('edits a recurring schedule for its owner only', async () => {
        await api('/api/sessions/schedule', {
            method: 'POST', token: users.inst.token,
            body: { class_id: ctx.classId, session_name: 'Editable', start_time: '03:00', end_time: '04:00', recurring_days: 'M' }
        });
        const id = (await api('/api/instructor/schedules', { token: users.inst.token })).data
            .find(s => s.class_id === ctx.classId && s.session_name === 'Editable').session_id;
        const edit = { session_name: 'Edited', start_time: '05:30', end_time: '06:45', recurring_days: 'F,T' };

        assert.equal((await api(`/api/schedules/${id}`, { method: 'PATCH', token: ctx.mod_a.token, body: edit })).status, 404);
        assert.equal((await api(`/api/schedules/${id}`, { method: 'PATCH', token: users.inst.token, body: { ...edit, end_time: '05:00' } })).status, 400);
        assert.equal((await api(`/api/schedules/${ctx.sessionId}`, { method: 'PATCH', token: users.inst.token, body: edit })).status, 404, 'not a schedule');
        assert.equal((await api(`/api/schedules/${id}`, { method: 'PATCH', token: users.inst.token, body: edit })).status, 200);

        const s = (await api('/api/instructor/schedules', { token: users.inst.token })).data.find(x => x.session_id === id);
        assert.equal(s.session_name, 'Edited');
        assert.equal(s.recurring_days, 'T,F');
        assert.match(String(s.start_time), /^05:30/);
    });

    it('runs a poll: hidden results until you vote, one changeable vote, closes with the session', async () => {
        const polls = () => api(`/api/sessions/${ctx.sessionId}/polls`, { token: ctx.mod_a.token }).then(r => r.data);
        const launch = (body, token = users.inst.token) => api(`/api/sessions/${ctx.sessionId}/polls`, { method: 'POST', token, body });

        assert.equal((await launch({ question: 'Pace?', options: ['Slow', 'Fast'] }, ctx.mod_a.token)).status, 404);
        assert.equal((await launch({ question: 'Pace?', options: ['Only one'] })).status, 400);
        assert.equal((await launch({ question: 'Pace?', options: ['Same', 'same'] })).status, 400);
        const first = await launch({ question: 'Pace?', options: ['Too slow', 'Just right', 'Too fast'] });
        assert.equal(first.status, 201);

        let [poll] = await polls();
        assert.equal(poll.is_open, true);
        assert.equal(poll.results_visible, false);
        assert.equal(poll.options[0].votes, null, 'counts hidden before voting');

        const vote = (token, optionIndex, pollData = poll) =>
            api(`/api/polls/${pollData.poll_id}/vote`, { method: 'POST', token, body: { option_id: pollData.options[optionIndex].option_id } });
        assert.equal((await vote(users.inst.token, 0)).status, 403, "instructors can't vote");
        assert.equal((await vote(users.out.token, 0)).status, 404, 'outsiders cannot vote');
        assert.equal((await vote(ctx.mod_a.token, 0)).status, 200);
        assert.equal((await vote(ctx.mod_a.token, 1)).status, 200, 'changing a vote');
        assert.equal((await vote(ctx.mod_b.token, 1)).status, 200);

        [poll] = await polls();
        assert.equal(poll.results_visible, true);
        assert.equal(poll.my_option_id, poll.options[1].option_id);
        assert.deepEqual(poll.options.map(o => o.votes), [0, 2, 0]);
        assert.equal(poll.total_votes, 2);

        // A new poll closes the previous one
        await launch({ question: 'Second?', options: ['Yes', 'No'] });
        const [second, closedFirst] = await polls();
        assert.equal(closedFirst.is_open, false);
        assert.equal((await vote(ctx.mod_a.token, 0, closedFirst)).status, 400, 'closed polls take no votes');

        // Ending the session closes its open poll
        await api(`/api/sessions/${ctx.sessionId}/end`, { method: 'PATCH', token: users.inst.token });
        assert.equal((await polls())[0].is_open, false);

        assert.equal((await api(`/api/polls/${second.poll_id}`, { method: 'DELETE', token: ctx.mod_a.token })).status, 404);
        assert.equal((await api(`/api/polls/${second.poll_id}`, { method: 'DELETE', token: users.inst.token })).status, 200);
        assert.equal((await polls()).length, 1);
    });
});

describe('password reset', () => {
    it('emails a working link that logs out old sessions', async (t) => {
        const oldToken = (await api('/api/login', { method: 'POST', body: { email: email('stu2'), password: PASSWORD } })).data.token;

        const before = serverOutput.length;
        const req = await api('/api/reset-password', { method: 'POST', body: { email: email('stu2') } });
        assert.equal(req.status, 200);
        const unknown = await api('/api/reset-password', { method: 'POST', body: { email: email('nobody') } });
        assert.deepEqual(unknown.data, req.data, 'same response for unknown emails');

        // With SMTP disabled the server prints the email; pull the link from its output
        let token;
        await waitFor(() => {
            token = serverOutput.slice(before).match(/\/reset\?token=([a-f0-9]{64})/)?.[1];
            return Boolean(token);
        }, 5000, 'the reset email to be printed');

        assert.equal((await api('/api/update-password', { method: 'POST', body: { token: 'f'.repeat(64), newPassword: 'newpass123' } })).status, 400);

        const reset = await api('/api/update-password', { method: 'POST', body: { token, newPassword: 'newpass123' } });
        assert.equal(reset.status, 200, JSON.stringify(reset.data));
        assert.equal((await api('/api/update-password', { method: 'POST', body: { token, newPassword: 'again123' } })).status, 400, 'token is single-use');

        assert.equal((await api('/api/login', { method: 'POST', body: { email: email('stu2'), password: PASSWORD } })).status, 401);
        assert.equal((await api('/api/login', { method: 'POST', body: { email: email('stu2'), password: 'newpass123' } })).status, 200);

        if (!serverOutput.includes('password_changed_at is missing')) {
            assert.equal((await api('/api/my-classes', { token: oldToken })).status, 401, 'pre-reset token is revoked');
        } else {
            t.diagnostic('Users.password_changed_at is missing; skipped the old-session revocation check');
        }
    });
});
