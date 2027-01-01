// One upvote per student per question, however often or fast they click.

const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('../test-support/harness');

const h = createHarness();
const { api } = h;
let author, voter, sessionId, questionId;
before(async () => {
    await h.start();
    const instructor = await h.instructor('inst');
    author = await h.student('author');
    voter = await h.student('voter');
    ({ sessionId } = await h.liveClass(instructor, [author, voter]));
});
beforeEach(async () => { questionId = await h.insertQuestion(author, sessionId, 'Upvote me'); });
after(h.stop);

const click = (who) => api(`/api/questions/${questionId}/upvote`, { method: 'POST', token: who.token });
const seenBy = async (who) => (await api(`/api/questions/${sessionId}`, { token: who.token })).data.find(q => q.question_id === questionId);
const storedVotes = async (who) => (await h.db.query(
    "SELECT COUNT(*) AS n FROM Interactions WHERE question_id = ? AND user_id = ? AND interaction_type = 'Upvote'",
    [questionId, who.id]))[0][0].n;

describe('upvotes', () => {
    it('toggles: a second click removes the vote instead of adding another', async () => {
        for (const expected of [1, 0, 1]) {
            assert.equal((await click(voter)).status, 200);
            const question = await seenBy(voter);
            assert.equal(question.upvotes, expected);
            assert.equal(question.my_upvote, expected === 1);
            assert.equal(await storedVotes(voter), expected);
        }
    });

    it('counts different students separately', async () => {
        await click(voter);
        await click(author);
        assert.equal((await seenBy(voter)).upvotes, 2);
        await click(author);
        assert.equal((await seenBy(voter)).upvotes, 1);
        assert.equal((await seenBy(voter)).my_upvote, true, "another student's click leaves your vote alone");
        assert.equal((await seenBy(author)).my_upvote, false);
    });

    it('never stores two votes or fails when clicks arrive at the same moment', async () => {
        for (let round = 0; round < 5; round++) {
            const results = await Promise.all([click(voter), click(voter), click(voter), click(voter)]);
            assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200]);
            assert.ok(await storedVotes(voter) <= 1);
        }
    });

    it('is also enforced by the database itself', async () => {
        const insert = () => h.db.query("INSERT INTO Interactions (question_id, user_id, interaction_type) VALUES (?, ?, 'Upvote')", [questionId, voter.id]);
        await insert();
        await assert.rejects(insert(), { code: 'ER_DUP_ENTRY' });
    });
});
