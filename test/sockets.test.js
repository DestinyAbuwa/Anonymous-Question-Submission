// Live events must reach the right session's room and nobody else.
//
// "Nothing arrived" is checked without sleeping: after acting in room A the test acts in room B
// and waits for that event. The server emits in order, so anything wrongly sent from A would
// already have arrived.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { createHarness } = require('../test-support/harness');

const h = createHarness();
const { api } = h;

describe('Socket.IO', { skip: typeof WebSocket === 'undefined' && 'needs Node 22+ (global WebSocket)' }, () => {
    const a = {};
    const b = {};

    before(async () => {
        await h.start();
        for (const [room, name] of [[a, 'a'], [b, 'b']]) {
            room.instructor = await h.instructor(`inst_${name}`);
            room.student = await h.student(`stu_${name}`);
            Object.assign(room, await h.liveClass(room.instructor, [room.student]));
            room.socket = await h.socket(room.student.token);
            room.socket.join(room.sessionId);
            await room.socket.waitForEvent('participantCount');
        }
    });
    after(h.stop);

    const ask = async (room, content) => {
        const res = await api('/api/questions', { method: 'POST', token: room.student.token, body: { session_id: room.sessionId, content } });
        assert.equal(res.status, 201, JSON.stringify(res.data));
    };
    const launchPoll = async (room) => {
        const res = await api(`/api/sessions/${room.sessionId}/polls`, { method: 'POST', token: room.instructor.token, body: { question: 'Ready?', options: ['Yes', 'No'] } });
        assert.equal(res.status, 201, JSON.stringify(res.data));
    };
    const fromSession = (room) => (payload) => payload.session_id === room.sessionId;

    it('refuses connections without a valid token', async () => {
        const claims = { user_id: a.student.id, role: 'Student' };
        const tokens = {
            missing: undefined,
            garbage: 'not.a.token',
            expired: jwt.sign(claims, h.jwtSecret, { expiresIn: '-1h' }),
            forged: jwt.sign(claims, 'x'.repeat(64), { expiresIn: '1h' })
        };
        for (const [label, token] of Object.entries(tokens)) {
            const socket = await h.socket(token);
            assert.equal(socket.connected, false, label);
            assert.equal(socket.refused, 'unauthorized', label);
        }
    });

    it('sends a new question only to its own session, without naming the author', async () => {
        await ask(a, 'Only for room A');
        await a.socket.waitForEvent('newQuestion', fromSession(a));
        await ask(b, 'Only for room B');
        await b.socket.waitForEvent('newQuestion', fromSession(b));

        const [received] = a.socket.named('newQuestion');
        assert.deepEqual(Object.keys(received).sort(), ['question_id', 'session_id', 'snippet']);
        assert.equal(received.snippet, 'Only for room A');
        assert.deepEqual(b.socket.named('newQuestion').map(q => q.snippet), ['Only for room B']);
        assert.equal(a.socket.named('updateFeed').length, 1);
        assert.equal(b.socket.named('updateFeed').length, 1, "room A's feed update stayed in room A");
    });

    it('sends poll updates only to their own session', async () => {
        await launchPoll(a);
        await a.socket.waitForEvent('pollsUpdated', fromSession(a));
        await launchPoll(b);
        await b.socket.waitForEvent('pollsUpdated', fromSession(b));
        assert.ok(b.socket.named('pollsUpdated').every(fromSession(b)));
    });

    it("ignores a request to join another class's session", async () => {
        const intruder = await h.socket(b.student.token);
        intruder.join(a.sessionId);
        intruder.join(b.sessionId);
        await intruder.waitForEvent('participantCount');

        await ask(a, 'Still only for room A');
        await a.socket.waitForEvent('newQuestion', q => q.snippet === 'Still only for room A');
        await ask(b, 'Fence');
        await intruder.waitForEvent('newQuestion', q => q.snippet === 'Fence');

        assert.deepEqual(intruder.named('newQuestion').map(q => q.snippet), ['Fence']);
        assert.deepEqual(a.socket.named('participantCount'), [1], 'never counted in room A');
        intruder.close();
        await b.socket.waitForEvent('participantCount', n => n === 1);
    });

    it('counts participants as they come and go', async () => {
        const teacher = await h.socket(a.instructor.token);
        teacher.join(a.sessionId);
        await a.socket.waitForEvent('participantCount', n => n === 2);
        teacher.close();
        await h.waitFor(() => a.socket.named('participantCount').at(-1) === 1, 5000, 'the count to drop back to 1');
        assert.deepEqual(a.socket.named('participantCount'), [1, 2, 1]);
    });

    describe('after a student is removed or leaves', () => {
        // Same class for everyone; each student is also in a second class, whose events must keep coming
        const room = {};
        const other = {};
        const removed = {};
        const departed = {};
        const counts = () => room.socket.named('participantCount');
        const joinSession = async (socket, sessionId) => {
            const seen = socket.named('participantCount').length;
            socket.join(sessionId);
            await h.waitFor(() => socket.named('participantCount').length > seen, 5000, 'the session to be joined');
        };

        before(async () => {
            for (const [student, who] of [[room, 'stays'], [removed, 'removed'], [departed, 'departed']]) {
                student.student = await h.student(who);
            }
            const everyone = [room.student, removed.student, departed.student];
            for (const target of [room, other]) {
                target.instructor = a.instructor;
                target.student = room.student;
                Object.assign(target, await h.liveClass(a.instructor, everyone));
            }
            room.socket = await h.socket(room.student.token);
            await joinSession(room.socket, room.sessionId);
            for (const student of [removed, departed]) {
                student.tabs = [await h.socket(student.student.token), await h.socket(student.student.token)];
                for (const tab of student.tabs) {
                    await joinSession(tab, room.sessionId);
                    await joinSession(tab, other.sessionId);
                }
            }
            await h.waitFor(() => counts().at(-1) === 5, 5000, 'all five sockets to be counted');
        });

        const routes = {
            removed: () => [`/api/classes/${room.classId}/students/${removed.student.id}`, a.instructor],
            departed: () => [`/api/classes/${room.classId}/enrollment`, departed.student]
        };
        for (const [who, student, countAfter] of [['removed', removed, 3], ['departed', departed, 1]]) {
            it(`stops all live events to a ${who} student's open tabs at once`, async () => {
                const [url, caller] = routes[who]();
                assert.equal((await api(url, { method: 'DELETE', token: caller.token })).status, 200);
                await h.waitFor(() => counts().at(-1) === countAfter, 5000, 'the participant count to drop');
                const before = student.tabs.map(tab => tab.events.length);

                for (const tab of student.tabs) tab.join(room.sessionId); // Trying to get back in changes nothing
                await ask(room, `Secret from the ${who} student`);
                await launchPoll(room);
                await room.socket.waitForEvent('pollsUpdated', fromSession(room));
                await ask(other, `Fence for the ${who} student`);

                for (const [i, tab] of student.tabs.entries()) {
                    await tab.waitForEvent('newQuestion', q => q.snippet === `Fence for the ${who} student`);
                    assert.deepEqual(tab.events.slice(before[i]).map(e => e.name), ['updateFeed', 'newQuestion'],
                        'only the other class still reaches this tab');
                }
                assert.equal(counts().at(-1), countAfter);
            });
        }

        it('keeps the instructor connected when they leave their own class as a student', async () => {
            const { token } = a.instructor;
            const teacher = await h.socket(token);
            await joinSession(teacher, room.sessionId);
            assert.equal((await api('/api/join-class', { method: 'POST', token, body: { join_code: room.joinCode } })).status, 200);
            assert.equal((await api(`/api/classes/${room.classId}/enrollment`, { method: 'DELETE', token })).status, 200);
            await ask(room, 'Teacher still hears this');
            await teacher.waitForEvent('newQuestion', q => q.snippet === 'Teacher still hears this');
            teacher.close();
        });
    });

    it('announces the end of a session only to that session', async () => {
        const end = async (room) => assert.equal(
            (await api(`/api/sessions/${room.sessionId}/end`, { method: 'PATCH', token: room.instructor.token })).status, 200);
        await end(a);
        await a.socket.waitForEvent('sessionEnded');
        await ask(b, 'Room B is still open');
        await b.socket.waitForEvent('newQuestion', q => q.snippet === 'Room B is still open');
        assert.equal(b.socket.named('sessionEnded').length, 0);
        await end(b);
        await b.socket.waitForEvent('sessionEnded');
    });
});
