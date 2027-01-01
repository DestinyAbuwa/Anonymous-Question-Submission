// Tokens the server must refuse: missing, expired, forged, tampered with, or for a deleted account.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createHarness } = require('../test-support/harness');

const h = createHarness();
const { api } = h;
let student;
let instructor;
before(async () => {
    await h.start();
    student = await h.student('stu');
    instructor = await h.instructor('inst');
});
after(h.stop);

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const claims = () => ({ user_id: student.id, role: 'Student' });
const sign = (payload, options) => jwt.sign(payload, h.jwtSecret, options);
const statusFor = async (token) => (await api('/api/enrolled-classes', { token })).status;

describe('token checks', () => {
    it('accepts a valid token (so the refusals below mean something)', async () => {
        assert.equal(await statusFor(student.token), 200);
        assert.equal(await statusFor(sign(claims(), { expiresIn: '1h' })), 200);
    });

    const badTokens = {
        'is not a token': () => 'not.a.token',
        'expired an hour ago': () => sign(claims(), { expiresIn: '-1h' }),
        'expired one second ago': () => sign(claims(), { expiresIn: -1 }),
        'is not valid yet': () => sign(claims(), { notBefore: '1h' }),
        'is signed with another secret': () => jwt.sign(claims(), 'x'.repeat(64), { expiresIn: '1h' }),
        'is unsigned (alg: none)': () => `${encode({ alg: 'none', typ: 'JWT' })}.${encode(claims())}.`,
        'uses an algorithm the server does not allow': () => sign(claims(), { algorithm: 'HS512', expiresIn: '1h' }),
        'has its user swapped but keeps the old signature': () => {
            const [header, payload, signature] = student.token.split('.');
            const original = JSON.parse(Buffer.from(payload, 'base64url'));
            return [header, encode({ ...original, user_id: instructor.id, role: 'Instructor' }), signature].join('.');
        },
        'has its signature removed': () => `${student.token.split('.').slice(0, 2).join('.')}.`,
        'has no user id': () => sign({ role: 'Student' }, { expiresIn: '1h' }),
        'has an invalid user id': () => sign({ user_id: '1 OR 1=1', role: 'Student' }, { expiresIn: '1h' })
    };
    for (const [label, makeToken] of Object.entries(badTokens)) {
        it(`returns 401 when the token ${label}`, async () => {
            assert.equal(await statusFor(makeToken()), 401);
        });
    }

    it('returns 401 for a malformed Authorization header', async () => {
        for (const Authorization of ['Bearer', 'Bearer ', student.token]) {
            assert.equal((await api('/api/enrolled-classes', { headers: { Authorization } })).status, 401, Authorization.slice(0, 8));
        }
    });

    it('returns 401 once the account is deleted', async (t) => {
        if (h.output.includes('password_changed_at is missing')) return t.skip('database not migrated (npm run db:migrate)');
        const gone = await h.student('gone');
        assert.equal(await statusFor(gone.token), 200);
        await h.db.query('DELETE FROM Users WHERE user_id = ?', [gone.id]);
        assert.equal(await statusFor(gone.token), 401);
    });
});

describe('every protected route', () => {
    const routes = [
        'POST /api/questions', 'GET /api/questions/1', 'DELETE /api/questions/1', 'POST /api/questions/1/upvote',
        'PATCH /api/questions/1/answer', 'PATCH /api/questions/1/live', 'PATCH /api/questions/1/pin', 'PATCH /api/questions/1/remove',
        'GET /api/sessions/1/export', 'POST /api/sessions/schedule', 'POST /api/sessions/start', 'PATCH /api/sessions/1/end',
        'GET /api/sessions/1/polls', 'POST /api/sessions/1/polls', 'POST /api/polls/1/vote', 'PATCH /api/polls/1/close', 'DELETE /api/polls/1',
        'POST /api/create-class', 'POST /api/join-class', 'GET /api/my-classes', 'GET /api/enrolled-classes',
        'GET /api/classes/1', 'DELETE /api/classes/1', 'GET /api/classes/1/sessions', 'GET /api/classes/1/active-session',
        'GET /api/classes/1/students', 'DELETE /api/classes/1/students/1', 'DELETE /api/classes/1/enrollment',
        'POST /api/classes/1/join-code', 'GET /api/classes/1/join-link',
        'GET /api/instructor/schedules', 'GET /api/instructor/active-sessions', 'PATCH /api/schedules/1', 'DELETE /api/schedules/1'
    ];

    it('returns 401 with no token and with an expired one', async () => {
        const expired = sign(claims(), { expiresIn: '-1h' });
        for (const route of routes) {
            const [method, url] = route.split(' ');
            const body = method === 'GET' ? undefined : {};
            assert.equal((await api(url, { method, body })).status, 401, `${route} without a token`);
            assert.equal((await api(url, { method, body, token: expired })).status, 401, `${route} with an expired token`);
        }
    });
});
