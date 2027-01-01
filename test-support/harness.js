// Shared by every file in test/: starts the real server on a free port, creates test accounts,
// and removes everything afterwards. Lives outside test/ because `node --test` runs every file there.
//
//   const h = createHarness();
//   before(h.start);
//   after(h.stop);
//
// Uses the database from .env, or TEST_DB_NAME if set. Every account is named
// zz_test_<random run id>_<who>@example.test, and cleanup only follows accounts from this run.

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const mysql = require('mysql2/promise');
const { connectionOptions } = require('../config/connection');

const ROOT = path.join(__dirname, '..');
const INVITE_CODE = 'Test-Invite-Code';
const PASSWORD = 'secret123';

function freePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer();
        probe.once('error', reject);
        probe.listen(0, () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
    });
}

async function waitFor(check, timeoutMs, label, details = () => '') {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try { if (await check()) return; } catch { /* not ready yet */ }
        await new Promise(r => setTimeout(r, 50));
    }
    throw new Error(`Timed out waiting for ${label}.\n${details()}`);
}

function createHarness() {
    const run = `${Date.now().toString(36)}${crypto.randomBytes(4).toString('hex')}`;
    const emailPrefix = `zz_test_${run}_`;
    const sockets = [];
    let server;

    const h = {
        db: null,
        port: null,
        base: null,
        output: '', // Everything the server printed
        jwtSecret: crypto.randomBytes(32).toString('hex'),
        email: (who) => `${emailPrefix}${who}@example.test`,
        waitFor: (check, timeoutMs, label) => waitFor(check, timeoutMs, label, () => `Server output:\n${h.output}`)
    };

    h.start = async () => {
        const dbName = process.env.TEST_DB_NAME || process.env.DB_NAME;
        h.db = await mysql.createConnection({ ...connectionOptions(), database: dbName });
        await h.db.query("SET time_zone = '+00:00'");
        h.port = await freePort();
        h.base = `http://localhost:${h.port}`;

        server = spawn(process.execPath, ['-r', path.join(__dirname, 'no-scheduler.js'), 'server.js'], {
            cwd: ROOT,
            env: {
                ...process.env,
                PORT: String(h.port),
                NODE_ENV: 'test',
                DB_NAME: dbName,
                DB_CONNECTION_LIMIT: '5',
                JWT_SECRET: h.jwtSecret,
                INSTRUCTOR_SIGNUP_CODE: INVITE_CODE,
                SMTP_HOST: '',             // Never send real email: reset links are printed instead
                APP_URL: h.base
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        server.stdout.on('data', (chunk) => { h.output += chunk; });
        server.stderr.on('data', (chunk) => { h.output += chunk; });

        await h.waitFor(async () => {
            return (await h.api('/healthz')).status === 200;
        }, 30000, 'GET /healthz to return 200');
    };

    h.stop = async () => {
        for (const socket of sockets) socket.close();
        // Stop the server first, so no request still running can write after the cleanup
        if (server && server.exitCode === null && server.signalCode === null) {
            const exited = new Promise(resolve => server.once('exit', resolve));
            server.kill();
            await exited;
        }
        if (!h.db) return;
        try {
            await cleanUp();
        } finally {
            await h.db.end();
        }
    };

    const ids = async (sql, params) => (await h.db.query({ sql, rowsAsArray: true }, params))[0].map(row => row[0]);

    // Children before parents, by id, so only rows belonging to this run are locked or deleted
    async function cleanUp() {
        const remove = async (table, column, values) => {
            if (values.length === 0) return;
            for (let attempt = 1; ; attempt++) {
                try {
                    return await h.db.query('DELETE FROM ?? WHERE ?? IN (?)', [table, column, values]);
                } catch (error) {
                    if (error.code === 'ER_NO_SUCH_TABLE' && table.startsWith('Poll')) return; // Unmigrated database
                    if (error.code !== 'ER_LOCK_DEADLOCK' || attempt === 5) throw error;
                }
            }
        };
        const childIds = async (column, table, parent, values) =>
            values.length ? ids('SELECT ?? FROM ?? WHERE ?? IN (?)', [column, table, parent, values]) : [];

        const findUsers = () => ids('SELECT user_id FROM Users WHERE LEFT(email, ?) = ?', [emailPrefix.length, emailPrefix]);
        const users = await findUsers();
        const classes = await childIds('class_id', 'Classes', 'instructor_id', users);
        const sessions = await childIds('session_id', 'Sessions', 'class_id', classes);
        const questions = await childIds('question_id', 'Questions', 'session_id', sessions);
        const polls = await childIds('poll_id', 'Polls', 'session_id', sessions)
            .catch((error) => { if (error.code === 'ER_NO_SUCH_TABLE') return []; throw error; });

        await remove('PollVotes', 'poll_id', polls);
        await remove('PollOptions', 'poll_id', polls);
        await remove('Polls', 'poll_id', polls);
        await remove('Interactions', 'question_id', questions);
        await remove('Tags', 'question_id', questions);
        await remove('Questions', 'question_id', questions);
        await remove('Enrollments', 'class_id', classes);
        await remove('Sessions', 'session_id', sessions);
        await remove('Classes', 'class_id', classes);
        await remove('Users', 'user_id', users);

        assert.deepEqual(await findUsers(), [], 'every test account was removed');
    }

    // ---------- requests ----------
    h.api = async (pathname, { method = 'GET', token, body, headers = {}, raw = false } = {}) => {
        const response = await fetch(`${h.base}${pathname}`, {
            method,
            headers: {
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
                ...headers
            },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        if (raw) return response;
        const text = await response.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = text; }
        return { status: response.status, data, headers: response.headers };
    };

    h.register = (who, extra = {}) =>
        h.api('/api/register', { method: 'POST', body: { email: h.email(who), password: PASSWORD, ...extra } });

    // ---------- fixtures (each fails loudly if the server refuses) ----------
    const expectStatus = (res, status) => {
        assert.equal(res.status, status, JSON.stringify(res.data));
        return res.data;
    };

    h.student = async (who) => {
        const data = expectStatus(await h.register(who), 201);
        return { id: data.user_id, token: data.token };
    };

    h.instructor = async (who) => {
        const data = expectStatus(await h.register(who, { role: 'Instructor', full_name: who, instructor_code: INVITE_CODE }), 201);
        return { id: data.user_id, token: data.token };
    };

    // A class with a live session and the given students enrolled
    h.liveClass = async (instructor, students = [], { className = 'Test class', sessionName = 'Test session' } = {}) => {
        const { join_code: joinCode } = expectStatus(await h.api('/api/create-class', {
            method: 'POST', token: instructor.token, body: { class_name: className }
        }), 201);
        const [classId] = await ids('SELECT class_id FROM Classes WHERE join_code = ?', [joinCode]);
        for (const student of students) {
            expectStatus(await h.api('/api/join-class', { method: 'POST', token: student.token, body: { join_code: joinCode } }), 200);
        }
        const { session_id: sessionId } = expectStatus(await h.api('/api/sessions/start', {
            method: 'POST', token: instructor.token, body: { class_id: classId, session_name: sessionName }
        }), 201);
        return { classId, joinCode, sessionId };
    };

    // Writes a question straight to the database (no rate limit or validation); returns its id
    h.insertQuestion = async (author, sessionId, content) => {
        const [result] = await h.db.query('INSERT INTO Questions (user_id, session_id, content) VALUES (?, ?, ?)', [author.id, sessionId, content]);
        return result.insertId;
    };

    // ---------- Socket.IO ----------
    // Minimal client over the raw WebSocket protocol (no extra dependency; needs Node 22+).
    // Resolves once the server accepts or refuses the connection.
    h.socket = async (token) => {
        const ws = new WebSocket(`ws://localhost:${h.port}/socket.io/?EIO=4&transport=websocket`);
        const client = { connected: false, refused: null, events: [] };
        ws.onmessage = ({ data }) => {
            const msg = String(data);
            if (msg.startsWith('0{')) ws.send(token ? `40${JSON.stringify({ token })}` : '40');
            else if (msg === '2') ws.send('3'); // Heartbeat
            else if (msg.startsWith('40')) client.connected = true;
            else if (msg.startsWith('44')) client.refused = JSON.parse(msg.slice(2)).message;
            else if (msg.startsWith('42')) {
                const [name, payload] = JSON.parse(msg.slice(2));
                client.events.push({ name, payload });
            }
        };
        client.close = () => ws.close();
        client.join = (sessionId) => ws.send(`42${JSON.stringify(['joinSession', sessionId])}`);
        client.named = (name) => client.events.filter(e => e.name === name).map(e => e.payload);
        client.waitForEvent = (name, matches = () => true) => h.waitFor(
            () => client.named(name).some(matches), 5000, `socket event "${name}" (received: ${JSON.stringify(client.events)})`);
        sockets.push(client);
        await h.waitFor(() => client.connected || client.refused, 5000, 'the socket handshake');
        return client;
    };

    return h;
}

module.exports = { createHarness, ROOT, INVITE_CODE, PASSWORD };
