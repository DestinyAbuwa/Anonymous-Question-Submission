// End-to-end smoke tests: boots the real server against MySQL and exercises the main flows.
// Run with:  npm test
//
// Uses the database from .env, or TEST_DB_NAME if set (recommended: a separate database
// created with `npm run db:init`). Every user it creates has a zz_test_<random>@example.test
// email, and everything it creates is deleted again in after(), even when tests fail.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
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
            token = serverOutput.slice(before).match(/reset\.html\?token=([a-f0-9]{64})/)?.[1];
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
