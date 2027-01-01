// Sign-up, the instructor invite code, login, and the rate limits that protect them.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, INVITE_CODE, PASSWORD } = require('../test-support/harness');

const h = createHarness();
const { api, register, email } = h;
before(h.start);
after(h.stop);

const findUser = async (who) => (await h.db.query('SELECT * FROM Users WHERE email = ?', [email(who)]))[0][0];

describe('instructor invite code', () => {
    it('creates an instructor when the code is right', async () => {
        const res = await register('inst', { role: 'Instructor', instructor_code: INVITE_CODE });
        assert.equal(res.status, 201);
        assert.equal(res.data.role, 'Instructor');
        assert.equal((await findUser('inst')).role, 'Instructor');
    });

    // Order matters from here: wrong codes are counted per IP, so the limit is tested last
    const wrongCodes = {
        missing: undefined,
        'in the wrong case': INVITE_CODE.toLowerCase(),
        'with a trailing space': `${INVITE_CODE} `,
        'cut short': INVITE_CODE.slice(0, -1),
        'an array holding the right code': [INVITE_CODE],
        'an object': { code: INVITE_CODE }
    };
    for (const [label, instructor_code] of Object.entries(wrongCodes)) {
        it(`refuses a code that is ${label}, and creates no account`, async () => {
            assert.equal((await register('refused', { role: 'Instructor', instructor_code })).status, 403);
            assert.equal(await findUser('refused'), undefined);
        });
    }

    it('blocks further guesses after 10 wrong codes, without blocking students', async () => {
        for (let used = Object.keys(wrongCodes).length; used < 10; used++) {
            assert.equal((await register('refused', { role: 'Instructor', instructor_code: `guess-${used}` })).status, 403);
        }
        assert.equal((await register('refused', { role: 'Instructor', instructor_code: INVITE_CODE })).status, 429, 'even the right code must wait');
        assert.equal(await findUser('refused'), undefined);
        assert.equal((await register('stu_after_limit')).status, 201);
    });
});

describe('sign-up', () => {
    it('makes a student by default and never stores the plain password', async () => {
        const res = await register('stu');
        assert.equal(res.status, 201);
        assert.equal(res.data.role, 'Student');
        assert.match((await findUser('stu')).password_hash, /^\$2[aby]\$10\$/);
    });

    it('ignores an invite code sent without the instructor role', async () => {
        const res = await register('stu_code', { instructor_code: INVITE_CODE });
        assert.equal(res.status, 201);
        assert.equal(res.data.role, 'Student');
    });

    it('rejects a duplicate email, unknown role, bad email and bad password length', async () => {
        assert.equal((await register('stu')).status, 400);
        assert.equal((await register('bad', { role: 'Admin' })).status, 400);
        assert.equal((await register('bad', { email: 'not-an-email' })).status, 400);
        assert.equal((await register('bad', { password: '12345' })).status, 400);
        assert.equal((await register('bad', { password: 'x'.repeat(129) })).status, 400);
        assert.equal(await findUser('bad'), undefined);
    });
});

describe('login', () => {
    const login = (who, password) => api('/api/login', { method: 'POST', body: { email: email(who), password } });

    it('returns a working token for the right password', async () => {
        const res = await login('stu', PASSWORD);
        assert.equal(res.status, 200);
        assert.equal(res.data.user_id, (await findUser('stu')).user_id);
        assert.equal((await api('/api/enrolled-classes', { token: res.data.token })).status, 200);
    });

    it('rejects non-text credentials', async () => {
        assert.equal((await login('stu', { $ne: '' })).status, 400);
        assert.equal((await login('stu', '')).status, 400);
    });

    it('locks one account after 10 failures, without locking others', async () => {
        for (let i = 0; i < 10; i++) assert.equal((await login('stu_code', 'wrong-password')).status, 401);
        assert.equal((await login('stu_code', PASSWORD)).status, 429, 'even the right password must wait');
        assert.equal((await login('stu', PASSWORD)).status, 200);
    });
});
