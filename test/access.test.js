// Two unrelated classes: nobody in one can read or change anything in the other.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('../test-support/harness');

const h = createHarness();
const { api } = h;
const mine = {};   // The class the callers belong to
const theirs = {}; // The class they try to reach

async function buildClass(target, name) {
    target.instructor = await h.instructor(`inst_${name}`);
    target.student = await h.student(`stu_${name}`);
    Object.assign(target, await h.liveClass(target.instructor, [target.student], { className: `Class ${name}` }));
    target.questionId = await h.insertQuestion(target.student, target.sessionId, `Private question ${name}`);
    const token = target.instructor.token;
    const poll = await api(`/api/sessions/${target.sessionId}/polls`, { method: 'POST', token, body: { question: 'Ready?', options: ['Yes', 'No'] } });
    assert.equal(poll.status, 201, JSON.stringify(poll.data));
    target.pollId = poll.data.poll_id;
    const [[option]] = await h.db.query('SELECT option_id FROM PollOptions WHERE poll_id = ? LIMIT 1', [target.pollId]);
    target.optionId = option.option_id;
    const schedule = { class_id: target.classId, session_name: 'Weekly', start_time: '03:00', end_time: '04:00', recurring_days: 'M' };
    assert.equal((await api('/api/sessions/schedule', { method: 'POST', token, body: schedule })).status, 201);
    const [[row]] = await h.db.query('SELECT session_id FROM Sessions WHERE class_id = ? AND start_time IS NOT NULL', [target.classId]);
    target.scheduleId = row.session_id;
}

before(async () => {
    await h.start();
    await buildClass(mine, 'mine');
    await buildClass(theirs, 'theirs');
});
after(h.stop);

// Everything stored about a class, to prove refused requests changed nothing
async function snapshot({ classId }) {
    const inClass = '(SELECT session_id FROM Sessions WHERE class_id = ?)';
    const queries = [
        'SELECT * FROM Classes WHERE class_id = ?',
        'SELECT * FROM Enrollments WHERE class_id = ? ORDER BY 1',
        'SELECT * FROM Sessions WHERE class_id = ? ORDER BY session_id',
        `SELECT * FROM Questions WHERE session_id IN ${inClass} ORDER BY question_id`,
        `SELECT * FROM Interactions WHERE question_id IN (SELECT question_id FROM Questions WHERE session_id IN ${inClass})`,
        `SELECT * FROM Polls WHERE session_id IN ${inClass} ORDER BY poll_id`,
        `SELECT * FROM PollVotes WHERE poll_id IN (SELECT poll_id FROM Polls WHERE session_id IN ${inClass})`
    ];
    const tables = [];
    for (const sql of queries) tables.push((await h.db.query(sql, [classId]))[0]);
    return tables;
}

describe('class isolation', () => {
    // [request, expected status, body]. 404 where the API hides whether the id exists.
    const requests = () => [
        [`GET /api/classes/${theirs.classId}`, 404],
        [`GET /api/classes/${theirs.classId}/active-session`, 403],
        [`GET /api/classes/${theirs.classId}/sessions`, 404],
        [`GET /api/classes/${theirs.classId}/students`, 404],
        [`GET /api/classes/${theirs.classId}/join-link`, 404],
        [`GET /api/questions/${theirs.sessionId}`, 403],
        [`GET /api/sessions/${theirs.sessionId}/export`, 404],
        [`GET /api/sessions/${theirs.sessionId}/polls`, 403],
        ['POST /api/questions', 403, { session_id: theirs.sessionId, content: 'Let me in' }],
        [`POST /api/questions/${theirs.questionId}/upvote`, 403],
        [`DELETE /api/questions/${theirs.questionId}`, 404],
        [`PATCH /api/questions/${theirs.questionId}/answer`, 403],
        [`PATCH /api/questions/${theirs.questionId}/live`, 403, { status: 'Displayed' }],
        [`PATCH /api/questions/${theirs.questionId}/pin`, 403],
        [`PATCH /api/questions/${theirs.questionId}/remove`, 403],
        ['POST /api/sessions/start', 403, { class_id: theirs.classId, session_name: 'Takeover' }],
        ['POST /api/sessions/schedule', 403, { class_id: theirs.classId, session_name: 'Takeover', start_time: '03:00', end_time: '04:00', recurring_days: 'M' }],
        [`PATCH /api/sessions/${theirs.sessionId}/end`, 403],
        [`PATCH /api/schedules/${theirs.scheduleId}`, 404, { session_name: 'Takeover', start_time: '05:00', end_time: '06:00', recurring_days: 'F' }],
        [`DELETE /api/schedules/${theirs.scheduleId}`, 404],
        [`POST /api/sessions/${theirs.sessionId}/polls`, 404, { question: 'Takeover?', options: ['Yes', 'No'] }],
        [`POST /api/polls/${theirs.pollId}/vote`, 404, { option_id: theirs.optionId }],
        [`PATCH /api/polls/${theirs.pollId}/close`, 404],
        [`DELETE /api/polls/${theirs.pollId}`, 404],
        [`POST /api/classes/${theirs.classId}/join-code`, 404],
        [`DELETE /api/classes/${theirs.classId}/students/${theirs.student.id}`, 404],
        [`DELETE /api/classes/${theirs.classId}/enrollment`, 404],
        [`DELETE /api/classes/${theirs.classId}`, 403]
    ];

    for (const role of ['instructor', 'student']) {
        it(`refuses every request from another class's ${role}, and changes nothing`, async () => {
            const original = await snapshot(theirs);
            for (const [request, status, body] of requests()) {
                const [method, url] = request.split(' ');
                const res = await api(url, { method, body, token: mine[role].token });
                assert.equal(res.status, status, `${request}: ${JSON.stringify(res.data)}`);
                assert.ok(!JSON.stringify(res.data).includes('Private question'), `${request} leaks nothing`);
            }
            assert.deepEqual(await snapshot(theirs), original);
        });
    }

    it("refuses instructor-only actions from the class's own student", async () => {
        const token = mine.student.token;
        const original = await snapshot(mine);
        const statuses = {
            [`GET /api/classes/${mine.classId}/students`]: 404,
            [`GET /api/sessions/${mine.sessionId}/export`]: 404,
            [`PATCH /api/questions/${mine.questionId}/pin`]: 403,
            [`PATCH /api/sessions/${mine.sessionId}/end`]: 403,
            [`DELETE /api/classes/${mine.classId}`]: 403
        };
        for (const [request, status] of Object.entries(statuses)) {
            const [method, url] = request.split(' ');
            assert.equal((await api(url, { method, token })).status, status, request);
        }
        assert.deepEqual(await snapshot(mine), original);
    });

    it('lists only your own classes, sessions and schedules', async () => {
        const classIds = async (url, who) => (await api(url, { token: who.token })).data.map(row => row.class_id);
        for (const own of [mine, theirs]) {
            assert.deepEqual(await classIds('/api/my-classes', own.instructor), [own.classId]);
            assert.deepEqual(await classIds('/api/enrolled-classes', own.student), [own.classId]);
            assert.deepEqual(await classIds('/api/instructor/active-sessions', own.instructor), [own.classId]);
            assert.deepEqual(await classIds('/api/instructor/schedules', own.instructor), [own.classId]);
        }
    });
});
