// The CSV export must survive any question text, never run as a formula, and stay anonymous.

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('../test-support/harness');

const h = createHarness();
const SESSION_NAME = 'Week "1"/2: Ünïcode; =1+1';

// question text -> text expected in the cell
const CASES = [
    // Quoting
    ['Plain question', 'Plain question'],
    ['Commas, "quotes" and ""doubled""', 'Commas, "quotes" and ""doubled""'],
    ['Line one\nline two\r\nline three', 'Line one\nline two\r\nline three'],
    ['"', '"'],
    ['fake","row"\r\n"1","2', 'fake","row"\r\n"1","2'],
    ['Ünïcode 数学 🎓', 'Ünïcode 数学 🎓'],
    // Formulas get a leading apostrophe
    ['=HYPERLINK("http://example.test","x")', `'=HYPERLINK("http://example.test","x")`],
    ['+1+1', "'+1+1"],
    ['-2+3', "'-2+3"],
    ['@SUM(A1:A9)', "'@SUM(A1:A9)"],
    ['\t=1+1', "'\t=1+1"],
    ['\r=1+1', "'\r=1+1"],
    // Only the first character makes a formula, so ordinary maths stays as typed
    ['Why is 1+1=2?', 'Why is 1+1=2?'],
    ["'=already quoted", "'=already quoted"]
];

// Strict RFC 4180 reader: every field quoted, CRLF between rows
function parseCsv(text) {
    const rows = [[]];
    const field = /"((?:[^"]|"")*)"(,|\r\n)/y;
    while (field.lastIndex < text.length) {
        const at = field.lastIndex;
        const match = field.exec(text);
        assert.ok(match, `malformed CSV at ${at}: ${JSON.stringify(text.slice(at, at + 40))}`);
        rows.at(-1).push(match[1].replace(/""/g, '"'));
        if (match[2] === '\r\n') rows.push([]);
    }
    assert.deepEqual(rows.pop(), [], 'ends with a line break');
    return rows;
}

let student, response, bytes, rows;
const questionIds = [];
before(async () => {
    await h.start();
    const instructor = await h.instructor('inst');
    student = await h.student('stu');
    const { sessionId } = await h.liveClass(instructor, [student], { className: '=Class', sessionName: SESSION_NAME });
    for (const [content] of CASES) questionIds.push(await h.insertQuestion(student, sessionId, content));
    response = await h.api(`/api/sessions/${sessionId}/export`, { token: instructor.token, raw: true });
    assert.equal(response.status, 200);
    bytes = Buffer.from(await response.arrayBuffer());
    rows = parseCsv(bytes.subarray(3).toString('utf8'));
});
after(h.stop);

describe('CSV export', () => {
    it('starts with a UTF-8 byte order mark so Excel reads accents correctly', () => {
        assert.deepEqual([...bytes.subarray(0, 3)], [0xEF, 0xBB, 0xBF]);
    });

    it('keeps one row per question and eight columns, whatever the text contains', () => {
        assert.deepEqual(rows[0], ['Question ID', 'Submitted At (UTC)', 'Question', 'Tags', 'Upvotes', 'Status', 'Answered', 'Pinned']);
        assert.equal(rows.length, CASES.length + 1);
        for (const row of rows) assert.equal(row.length, 8);
    });

    for (const [index, [content, expected]] of CASES.entries()) {
        it(`exports ${JSON.stringify(content)} ${content === expected ? 'unchanged' : 'as plain text'}`, () => {
            const row = rows.find(r => r[0] === String(questionIds[index]));
            assert.equal(row[2], expected);
        });
    }

    it('has no cell a spreadsheet would run as a formula', () => {
        for (const cell of rows.flat()) assert.doesNotMatch(cell, /^[=+\-@\t\r]/);
    });

    it('never names the student who asked', () => {
        assert.ok(!bytes.toString('utf8').includes('zz_test_'));
        assert.ok(!rows[0].some(name => /user|email|student|author/i.test(name)));
    });

    it('builds a safe file name from the class and session names', () => {
        const header = response.headers.get('content-disposition');
        const [, ascii, utf8] = header.match(/^attachment; filename="([^"]+)"; filename\*=UTF-8''(\S+)$/);
        assert.match(ascii, /^[A-Za-z0-9 ._-]+\.csv$/);
        assert.equal(decodeURIComponent(utf8), '=Class - Week 12 Ünïcode; =1+1 - questions.csv');
    });
});
