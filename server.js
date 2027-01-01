require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const pool = require('./config/db');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
// Add this near the top of server.js with your other requires
const crypto = require('crypto');

const cron = require('node-cron');

// NEW: Import HTTP and Socket.io
const http = require('http');
const { Server } = require('socket.io');

const helmet = require('helmet');
const QRCode = require('qrcode');
const { sendPasswordResetEmail } = require('./config/mailer');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// ==========================================
// STARTUP CONFIG CHECKS
// ==========================================
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 32) {
    const msg = 'JWT_SECRET must be set to a random string of at least 32 characters.';
    if (IS_PRODUCTION) throw new Error(`FATAL: ${msg}`);
    console.warn(`⚠️  ${msg} (allowed in development only)`);
}

// Secret code staff must enter to register as an Instructor. Unset = open in development,
// refused in production (fails safe if the variable is forgotten).
const INSTRUCTOR_SIGNUP_CODE = process.env.INSTRUCTOR_SIGNUP_CODE || '';
if (IS_PRODUCTION && INSTRUCTOR_SIGNUP_CODE && INSTRUCTOR_SIGNUP_CODE.length < 12) {
    throw new Error('FATAL: INSTRUCTOR_SIGNUP_CODE must be at least 12 characters.');
}
if (!INSTRUCTOR_SIGNUP_CODE) {
    console.warn(IS_PRODUCTION
        ? '⚠️  INSTRUCTOR_SIGNUP_CODE is not set: instructor sign-up is disabled.'
        : '⚠️  INSTRUCTOR_SIGNUP_CODE is not set: anyone can register as an instructor (development only).');
}

// Public base URL used in emailed links. Never derived from the request's Host header,
// which an attacker controls (password-reset link poisoning).
const APP_URL = (process.env.APP_URL || (IS_PRODUCTION ? '' : `http://localhost:${Number(process.env.PORT) || 4000}`))
    .trim().replace(/\/+$/, '');
if (IS_PRODUCTION && !APP_URL) console.warn('⚠️  APP_URL is not set: password reset emails cannot be sent.');

// Comma-separated list of allowed cross-origin frontends, e.g. "https://classqa.example.com".
// Unset = same-origin only, which is all the bundled /public frontend needs.
const CLIENT_ORIGINS = (process.env.CLIENT_ORIGIN || '')
    .split(',')
    .map(o => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
const corsOptions = {
    origin: CLIENT_ORIGINS.length > 0 ? CLIENT_ORIGINS : false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Authorization']
};

const app = express();
// NEW: Wrap Express in an HTTP server
const server = http.createServer(app);
// NEW: Initialize Socket.io
const io = new Server(server, { cors: corsOptions });

// Behind a reverse proxy / PaaS load balancer (Render, Railway, Heroku, Nginx) set TRUST_PROXY=1
// so req.ip is the real client IP; otherwise every user shares the proxy's IP for rate limiting.
if (process.env.TRUST_PROXY) {
    const hops = Number(process.env.TRUST_PROXY);
    app.set('trust proxy', Number.isInteger(hops) ? hops : process.env.TRUST_PROXY);
}

app.set('io', io);
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            // No inline <script> blocks or onclick="" attributes anywhere: all JS lives in /public/*.js.
            // (helmet's default script-src-attr 'none' blocks inline handlers.)
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            fontSrc: ["'self'", 'https://fonts.gstatic.com'],
            imgSrc: ["'self'", 'data:', 'https://images.unsplash.com'],
            connectSrc: ["'self'"],
            // Only force https subresources in production so http://localhost testing keeps working
            upgradeInsecureRequests: IS_PRODUCTION ? [] : null
        }
    }
}));
app.use(cors(corsOptions));
app.use(express.json({ limit: '20kb' }));

// ==========================================
// PAGES (clean URLs, no .html)
// ==========================================
const PUBLIC_DIR = path.join(__dirname, 'public');
const PAGES = {
    '/login': 'auth.html',
    '/reset': 'reset.html',
    '/dashboard': 'instructor-home.html',
    '/instructor': 'instructor.html',
    '/classes': 'student-home.html',
    '/student': 'student.html'
};

// Old links (/student.html?classId=1, emailed /reset.html?token=...) move to the clean URL with
// their query string. Must stay above express.static, which would serve the .html file itself.
function redirectOldPage(oldPath, cleanPath) {
    app.get(oldPath, (req, res) => {
        const queryStart = req.originalUrl.indexOf('?');
        res.redirect(301, cleanPath + (queryStart === -1 ? '' : req.originalUrl.slice(queryStart)));
    });
}

for (const [cleanPath, file] of Object.entries(PAGES)) {
    app.get(cleanPath, (req, res) => res.sendFile(file, { root: PUBLIC_DIR }));
    redirectOldPage(`/${file}`, cleanPath);
}
redirectOldPage('/index.html', '/');

app.use(express.static(PUBLIC_DIR));

// ==========================================
// RATE LIMITERS
// ==========================================
// JSON bodies so the existing frontend's `data.error` toasts display the message
const limitMessage = (text) => ({ error: text });

// Broad per-IP cap on all auth endpoints. Kept generous because a whole classroom
// often shares one campus NAT IP; the per-account limiter below does the brute-force work.
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 200,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: limitMessage('Too many requests. Please try again in a few minutes.')
});

// Failed logins per IP + email: stops password guessing against one account
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => `${ipKeyGenerator(req.ip)}|${String(req.body?.email || '').toLowerCase()}`,
    message: limitMessage('Too many failed login attempts. Please wait 15 minutes and try again.')
});

// Reset requests / token guesses per IP
const passwordResetLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: limitMessage('Too many password reset attempts. Please try again later.')
});

// Wrong instructor invite codes per IP: stops guessing the code through the much looser authLimiter.
// Only instructor sign-ups are counted, and successful ones don't count.
const instructorCodeLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: 10,
    skipSuccessfulRequests: true,
    skip: (req) => req.body?.role !== 'Instructor',
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: limitMessage('Too many instructor sign-up attempts. Please try again later.')
});

// Per authenticated user (not IP) so students on shared Wi-Fi don't throttle each other.
// Must run after authenticateToken.
const userKey = (req) => `user:${req.user.user_id}`;
const questionLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 5,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: userKey,
    message: limitMessage('You are posting too quickly. Please wait a minute before asking again.')
});
const upvoteLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: userKey,
    message: limitMessage('Too many upvotes. Please slow down.')
});

app.use(['/api/register', '/api/login', '/api/reset-password', '/api/update-password'], authLimiter);

// ==========================================
// VALIDATION HELPERS
// ==========================================
const ALLOWED_TAGS = ['Urgent', 'Clarification', 'Exam-Related'];
const ALLOWED_DAYS = ['M', 'T', 'W', 'Th', 'F'];
const MAX_QUESTION_LENGTH = 250;
const MAX_NAME_LENGTH = 100;

// Compared against when a login email doesn't exist, so response time doesn't reveal it
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString('hex'), 10);

// Reset tokens are stored hashed so a database leak can't be used to take over accounts
const hashResetToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

// Returns a positive integer, or null if the value isn't one
function toId(value) {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : null;
}

// Returns a trimmed string within [1, max] characters, or null
function cleanText(value, max) {
    if (typeof value !== 'string') return null;
    const text = value.trim();
    return text.length > 0 && text.length <= max ? text : null;
}

// Accepts "HH:MM" or "HH:MM:SS" (24h); returns "HH:MM" or null
function cleanTime(value) {
    const match = typeof value === 'string' && value.match(/^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/);
    return match ? `${match[1]}:${match[2]}` : null;
}

// Socket.io room names are always strings so numeric and string IDs hit the same room
const room = (sessionId) => String(sessionId);
// Per-class rooms (prefixed so they never collide with numeric session rooms)
const CLASS_ROOM_PREFIX = 'class:';
const classRoom = (classId) => `${CLASS_ROOM_PREFIX}${classId}`;


// Socket.io auth: every connection must present a valid JWT in the handshake
// (client: io({ auth: { token } })). Rejected connections get a connect_error "unauthorized".
io.use((socket, next) => {
    const token = socket.handshake.auth && socket.handshake.auth.token;
    if (typeof token !== 'string' || !token) return next(new Error('unauthorized'));
    jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }, async (err, user) => {
        if (err || !user || !toId(user.user_id)) return next(new Error('unauthorized'));
        try {
            if (await isTokenRevoked(user)) return next(new Error('unauthorized'));
        } catch (error) {
            console.error('❌ Error checking socket token revocation:', error);
            return next(new Error('unavailable'));
        }
        socket.user = user;
        next();
    });
});

io.on('connection', async (socket) => {
    // Join a room for every class this user teaches or is enrolled in, so class-wide
    // events (like a scheduled session auto-starting) only reach that class's members.
    try {
        const userId = socket.user.user_id;
        const [classes] = await pool.execute(`
            SELECT class_id FROM Classes WHERE instructor_id = ?
            UNION
            SELECT class_id FROM Enrollments WHERE user_id = ?
        `, [userId, userId]);
        if (socket.connected) socket.join(classes.map(c => classRoom(c.class_id)));
    } catch (error) {
        console.error('❌ Error joining class rooms for socket:', error);
    }
});

// Session rooms with live participant counting
io.on('connection', (socket) => {
    socket.on('joinSession', async (sessionId) => {
        const id = toId(sessionId);
        if (!id) return;
        try {
            // Only the class's instructor or enrolled students may listen to a session.
            // Checked again if the user was evicted from a class meanwhile: the answer may be stale.
            let evictions;
            do {
                evictions = socket.evictions;
                if (!(await canAccessSession(id, socket.user.user_id))) return;
            } while (evictions !== socket.evictions);
        } catch (error) {
            console.error('❌ Error checking session access for socket:', error);
            return;
        }
        if (!socket.connected) return; // Disconnected while we were checking
        socket.join(room(id));
        // Count how many people are in this specific room and broadcast it
        const count = io.sockets.adapter.rooms.get(room(id))?.size || 0;
        io.to(room(id)).emit('participantCount', count);
    });

    // When a user closes the tab or logs out
    socket.on('disconnecting', () => {
        for (const roomName of socket.rooms) {
            // Only session rooms carry a participant count (skip the private room and class rooms)
            if (roomName !== socket.id && !roomName.startsWith(CLASS_ROOM_PREFIX)) {
                // Subtract 1 because they are currently disconnecting
                const count = (io.sockets.adapter.rooms.get(roomName)?.size || 1) - 1;
                io.to(roomName).emit('participantCount', count);
            }
        }
    });
});

// Takes a user who was removed from (or left) a class out of its live rooms in every open tab,
// so question previews and other events stop right away. Call after the enrollment is deleted.
async function evictFromClass(classId, userId) {
    try {
        // Still allowed in, e.g. an instructor who had also joined their own class as a student
        if (await canAccessClass(classId, userId)) return;
        const [sessions] = await pool.execute('SELECT session_id FROM Sessions WHERE class_id = ?', [classId]);

        // No awaits from here on, so a joinSession in progress sees either all of this or none of it
        const sockets = [...io.sockets.sockets.values()].filter(s => s.user.user_id === userId);
        for (const socket of sockets) {
            socket.evictions = (socket.evictions || 0) + 1;
            socket.leave(classRoom(classId));
        }
        for (const { session_id } of sessions) {
            const roomName = room(session_id);
            const present = sockets.filter(s => s.rooms.has(roomName));
            if (present.length === 0) continue;
            for (const socket of present) socket.leave(roomName);
            io.to(roomName).emit('participantCount', io.sockets.adapter.rooms.get(roomName)?.size || 0);
        }
    } catch (error) {
        // The enrollment is already gone, so the request itself still succeeded
        console.error('❌ Error removing sockets from class rooms:', error);
    }
}

// ==========================================
// MIDDLEWARE: Advanced Profanity Filter
// ==========================================
const Filter = require('bad-words');

// Initialize the filter (it comes pre-loaded with thousands of words and leetspeak catchers)
const textFilter = new Filter();

// You can still add your own custom words to its massive dictionary!
textFilter.addWords('heck', 'darn', 'shoot');

// Validates and normalizes a question submission before the profanity check runs
const validateQuestion = (req, res, next) => {
    const sessionId = toId(req.body.session_id);
    if (!sessionId) return res.status(400).json({ error: 'No live session selected.' });

    const content = cleanText(req.body.content, MAX_QUESTION_LENGTH);
    if (!content) {
        return res.status(400).json({ error: `Questions must be between 1 and ${MAX_QUESTION_LENGTH} characters.` });
    }

    const rawTags = req.body.tags === undefined ? [] : req.body.tags;
    if (!Array.isArray(rawTags) || rawTags.some(t => !ALLOWED_TAGS.includes(t))) {
        return res.status(400).json({ error: 'Invalid tag selection.' });
    }

    req.body.session_id = sessionId;
    req.body.content = content;
    req.body.tags = [...new Set(rawTags)];
    next();
};

const profanityFilter = (req, res, next) => {
    const { content } = req.body;

    // The .isProfane() method automatically checks for bad words, misspellings, and special characters
    if (textFilter.isProfane(content)) {
        return res.status(400).json({ error: 'Please keep questions professional and appropriate.' });
    }

    next();
};

// ==========================================
// MIDDLEWARE: JWT Security Guard
// ==========================================
// ------------------------------------------
// Optional schema features (detected read-only at startup)
// ------------------------------------------
// Users.password_changed_at lets a password reset log out every existing session.
// Older databases may not have it yet; the app keeps working without it and logs how to add it.
// Sessions.schedule_id / started_at / ends_at let each meeting of a recurring schedule get its own
// session; without them every meeting reuses the schedule's row (all weeks' questions in one session).
// `npm run db:migrate` adds any missing columns.
// Polls / PollOptions / PollVotes back live polls; without them the poll routes answer 503.
const schemaFeatures = { passwordChangedAt: false, sessionRuns: false, polls: false };
pool.ready.then(async (connected) => {
    if (!connected) return;
    try {
        const [rows] = await pool.query(
            `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE()
               AND ((TABLE_NAME = 'Users' AND COLUMN_NAME = 'password_changed_at')
                 OR (TABLE_NAME = 'Sessions' AND COLUMN_NAME IN ('schedule_id', 'started_at', 'ends_at'))
                 OR (TABLE_NAME IN ('Polls', 'PollOptions', 'PollVotes') AND COLUMN_NAME = 'poll_id'))`
        );
        // Case-insensitive: MySQL on Windows/macOS (lower_case_table_names) reports "users", not "Users"
        const has = (table, column) => rows.some(r =>
            String(r.TABLE_NAME).toLowerCase() === table.toLowerCase() &&
            String(r.COLUMN_NAME).toLowerCase() === column.toLowerCase());
        schemaFeatures.passwordChangedAt = has('Users', 'password_changed_at');
        schemaFeatures.sessionRuns = ['schedule_id', 'started_at', 'ends_at'].every(c => has('Sessions', c));
        schemaFeatures.polls = ['Polls', 'PollOptions', 'PollVotes'].every(t => has(t, 'poll_id'));
        if (!schemaFeatures.polls) {
            console.warn('⚠️  The Polls tables are missing, so live polls are unavailable. Run: npm run db:migrate');
        }
        if (!schemaFeatures.passwordChangedAt) {
            console.warn('⚠️  Users.password_changed_at is missing, so password resets will not log out old sessions. Run: npm run db:migrate');
        }
        if (!schemaFeatures.sessionRuns) {
            console.warn('⚠️  Sessions.schedule_id/started_at/ends_at are missing, so every meeting of a recurring schedule ' +
                'shares one session. Run: npm run db:migrate');
        }
    } catch (error) {
        console.error('❌ Could not inspect the database schema:', error.message);
    }
});

// True if the token was issued before the user's last password reset (or the user no longer exists)
async function isTokenRevoked(user) {
    if (!schemaFeatures.passwordChangedAt) return false;
    const [rows] = await pool.execute('SELECT password_changed_at FROM Users WHERE user_id = ?', [user.user_id]);
    if (rows.length === 0) return true;
    const changedAt = rows[0].password_changed_at;
    // Both iat and DATETIME have 1-second resolution, so tokens from the same second as the
    // reset are treated as old too (<=). Users log in again after the reset page redirects.
    return Boolean(changedAt) && typeof user.iat === 'number' && user.iat * 1000 <= new Date(changedAt).getTime();
}

const authenticateToken = (req, res, next) => {
    // 1. Look for the badge in the headers
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1]; // Format is "Bearer <token>"

    if (!token) return res.status(401).json({ error: 'Access denied. Please log in.' });

    // 401 = "log in again" (the frontend redirects on it); 403 is reserved for "logged in but not allowed"
    const expired = () => res.status(401).json({ error: 'Your session has expired. Please log in again.' });

    // 2. Verify the badge is real, hasn't expired, and wasn't revoked by a password reset
    jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] }, async (err, user) => {
        if (err || !user || !toId(user.user_id)) return expired();
        try {
            if (await isTokenRevoked(user)) return expired();
        } catch (error) {
            console.error('❌ Error checking token revocation:', error);
            return res.status(503).json({ error: 'Service temporarily unavailable. Please try again.' });
        }

        // 3. Attach the user's data (like their user_id) to the request!
        req.user = user;
        next(); // Let them pass
    });
};

// Returns the question's session_id if the instructor owns the class it belongs to, otherwise null
async function getOwnedQuestionSession(questionId, instructorId) {
    const [rows] = await pool.execute(`
        SELECT q.session_id
        FROM Questions q
        JOIN Sessions s ON q.session_id = s.session_id
        JOIN Classes c ON s.class_id = c.class_id
        WHERE q.question_id = ? AND c.instructor_id = ?
    `, [questionId, instructorId]);
    return rows.length > 0 ? rows[0].session_id : null;
}

// True if the user is the class's instructor or an enrolled student
async function canAccessClass(classId, userId) {
    const [rows] = await pool.execute(`
        SELECT 1
        FROM Classes c
        LEFT JOIN Enrollments e ON e.class_id = c.class_id AND e.user_id = ?
        WHERE c.class_id = ? AND (c.instructor_id = ? OR e.user_id IS NOT NULL)
    `, [userId, classId, userId]);
    return rows.length > 0;
}

// True if the user is the instructor of, or enrolled in, the class this session belongs to
async function canAccessSession(sessionId, userId) {
    const [rows] = await pool.execute(`
        SELECT 1
        FROM Sessions s
        JOIN Classes c ON s.class_id = c.class_id
        LEFT JOIN Enrollments e ON e.class_id = c.class_id AND e.user_id = ?
        WHERE s.session_id = ? AND (c.instructor_id = ? OR e.user_id IS NOT NULL)
    `, [userId, sessionId, userId]);
    return rows.length > 0;
}

// Returns true if the instructor owns the class
async function ownsClass(classId, instructorId) {
    const [rows] = await pool.execute(
        'SELECT 1 FROM Classes WHERE class_id = ? AND instructor_id = ?',
        [classId, instructorId]
    );
    return rows.length > 0;
}

// ==========================================
// API ROUTE: Submit a New Question
// ==========================================
app.post('/api/questions', authenticateToken, questionLimiter, validateQuestion, profanityFilter, async (req, res) => {
    const user_id = req.user.user_id;
    const { session_id, content, tags } = req.body;

    try {
        if (!(await canAccessSession(session_id, user_id))) {
            return res.status(403).json({ error: 'You are not enrolled in this class.' });
        }

        const [sessionCheck] = await pool.execute('SELECT is_active FROM Sessions WHERE session_id = ?', [session_id]);
        if (sessionCheck.length === 0 || !sessionCheck[0].is_active) {
            return res.status(403).json({ error: 'This Q&A session is closed.' });
        }

        const [questionResult] = await pool.execute(
            `INSERT INTO Questions (user_id, session_id, content) VALUES (?, ?, ?)`,
            [user_id, session_id, content]
        );

        for (const tag of tags) {
            await pool.execute(`INSERT INTO Tags (question_id, tag_name) VALUES (?, ?)`, [questionResult.insertId, tag]);
        }

        // Tell everyone in this session's room to refresh their feed
        io.to(room(session_id)).emit('updateFeed');

        // Notify the room of the new question with a short text preview (used for instructor desktop alerts)
        const text = content.replace(/\s+/g, ' ');
        const snippet = text.length > 120 ? text.slice(0, 117) + '...' : text;
        io.to(room(session_id)).emit('newQuestion', {
            question_id: questionResult.insertId,
            session_id,
            snippet
        });

        res.status(201).json({ message: 'Question successfully submitted!' });
    } catch (error) {
        console.error('❌ Error saving question:', error);
        res.status(500).json({ error: 'Failed to save question.' });
    }
});

// ==========================================
// API ROUTE: Fetch All Questions (UPDATED WITH PIN SORTING)
// ==========================================
app.get('/api/questions/:sessionId', authenticateToken, async (req, res) => {
    const sessionId = toId(req.params.sessionId);
    if (!sessionId) return res.status(400).json({ error: 'Invalid session.' });
    const sortMode = req.query.sort === 'recent' ? 'recent' : 'upvotes';

    // Pinned questions ALWAYS float to the absolute top, followed by the selected sort
    let orderClause = 'ORDER BY q.is_pinned DESC, upvotes DESC, q.timestamp DESC';
    if (sortMode === 'recent') {
        orderClause = 'ORDER BY q.is_pinned DESC, q.timestamp DESC';
    }

    try {
        if (!(await canAccessSession(sessionId, req.user.user_id))) {
            return res.status(403).json({ error: 'You do not have access to this session.' });
        }

        // Open AND answered questions (clients show answered ones in their own section); removed
        // ('Rejected') ones never leave the server. is_mine / my_upvote are about the requester only:
        // the author's user_id is never sent, so questions stay anonymous to everyone else.
        const viewerId = req.user.user_id;
        const [questions] = await pool.execute(`
            SELECT
                q.question_id, q.content, q.timestamp, q.status, q.is_pinned,
                (q.user_id = ?) AS is_mine,
                GROUP_CONCAT(t.tag_name) AS tags,
                (SELECT COUNT(*) FROM Interactions i WHERE i.question_id = q.question_id AND i.interaction_type = 'Upvote') AS upvotes,
                EXISTS (SELECT 1 FROM Interactions i WHERE i.question_id = q.question_id
                        AND i.user_id = ? AND i.interaction_type = 'Upvote') AS my_upvote
            FROM Questions q
            LEFT JOIN Tags t ON q.question_id = t.question_id
            WHERE q.session_id = ? AND q.status IN ('Pending', 'Displayed', 'Answered')
            GROUP BY q.question_id
            ${orderClause}
        `, [viewerId, viewerId, sessionId]);

        res.status(200).json(questions.map(q => ({ ...q, is_mine: Boolean(q.is_mine), my_upvote: Boolean(q.my_upvote) })));
    } catch (error) {
        console.error('❌ Error fetching questions:', error);
        res.status(500).json({ error: 'Failed to retrieve questions.' });
    }
});

// ==========================================
// API ROUTE: Export a Session's Questions as CSV (instructor only)
// ==========================================
// RFC 4180 field: always quoted, inner quotes doubled. Cells starting with = + - @ (or tab/CR)
// get a leading apostrophe so spreadsheet apps don't run student text as a formula.
function csvField(value) {
    let text = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
}

app.get('/api/sessions/:sessionId/export', authenticateToken, async (req, res) => {
    const sessionId = toId(req.params.sessionId);
    if (!sessionId) return res.status(400).json({ error: 'Invalid session.' });

    try {
        // Ownership check: the session must belong to a class this instructor owns
        const [sessions] = await pool.execute(`
            SELECT s.session_name, c.class_name
            FROM Sessions s
            JOIN Classes c ON s.class_id = c.class_id
            WHERE s.session_id = ? AND c.instructor_id = ?
        `, [sessionId, req.user.user_id]);
        if (sessions.length === 0) return res.status(404).json({ error: 'Session not found.' });

        // Every question in the session (all statuses), oldest first. No user_id: questions are anonymous.
        // Timestamps are stored in UTC (see config/db.js) and formatted in SQL, so the CSV shows UTC.
        const [questions] = await pool.execute(`
            SELECT
                q.question_id,
                DATE_FORMAT(q.timestamp, '%Y-%m-%d %H:%i:%s') AS submitted_at,
                q.content,
                q.status,
                q.is_pinned,
                (SELECT GROUP_CONCAT(DISTINCT t.tag_name ORDER BY t.tag_name SEPARATOR '; ')
                   FROM Tags t WHERE t.question_id = q.question_id) AS tags,
                (SELECT COUNT(*) FROM Interactions i
                   WHERE i.question_id = q.question_id AND i.interaction_type = 'Upvote') AS upvotes
            FROM Questions q
            WHERE q.session_id = ?
            ORDER BY q.timestamp ASC, q.question_id ASC
        `, [sessionId]);

        // Nothing to export: 204 lets the client show a friendly toast instead of downloading an empty file
        if (questions.length === 0) return res.status(204).end();

        const header = ['Question ID', 'Submitted At (UTC)', 'Question', 'Tags', 'Upvotes', 'Status', 'Answered', 'Pinned'];
        const rows = questions.map(q => [
            q.question_id,
            q.submitted_at,
            q.content,
            q.tags || '',
            Number(q.upvotes) || 0,
            q.status === 'Rejected' ? 'Removed' : q.status, // Removed by the instructor
            q.status === 'Answered' ? 'Yes' : 'No',
            q.is_pinned ? 'Yes' : 'No'
        ]);
        // RFC 4180 uses CRLF line breaks; the UTF-8 BOM makes Excel detect the encoding correctly
        const csv = '\uFEFF' + [header, ...rows].map(r => r.map(csvField).join(',')).join('\r\n') + '\r\n';

        // ASCII fallback filename plus RFC 5987 filename* for non-ASCII session names
        const { session_name, class_name } = sessions[0];
        const baseName = `${class_name} - ${session_name} - questions`;
        const asciiName = baseName.replace(/[^A-Za-z0-9 ._-]/g, '').replace(/\s+/g, '_').slice(0, 120) || `session-${sessionId}`;
        const utf8Name = encodeURIComponent(baseName.replace(/[\\/:*?"<>|\r\n]/g, '').slice(0, 120) + '.csv');

        res.set({
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${asciiName}.csv"; filename*=UTF-8''${utf8Name}`,
            'Cache-Control': 'no-store'
        });
        res.status(200).send(csv);
    } catch (error) {
        console.error('❌ Error exporting session CSV:', error);
        res.status(500).json({ error: 'Failed to export questions.' });
    }
});

// ==========================================
// API ROUTE: Session History for a Class (instructor only)
// ==========================================
// Every session ever run for the class, newest first, with question counts and the time of the
// first/last question (Sessions has no created_at, so question timestamps date the session).
// Lets instructors find and export a session after it has ended.
app.get('/api/classes/:classId/sessions', authenticateToken, async (req, res) => {
    const classId = toId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });

    try {
        // 404 (not 403) so class IDs can't be probed, same as GET /api/classes/:classId
        if (!(await ownsClass(classId, req.user.user_id))) return res.status(404).json({ error: 'Class not found.' });

        // Times are UTC (see config/db.js); the ISO 'Z' suffix lets the browser show local time.
        // started_at is NULL for sessions from before it existed (and on unmigrated databases).
        const startedAt = schemaFeatures.sessionRuns
            ? `DATE_FORMAT(s.started_at, '%Y-%m-%dT%H:%i:%sZ')`
            : 'NULL';
        const [sessions] = await pool.execute(`
            SELECT
                s.session_id, s.session_name, s.is_active, s.start_time, s.end_time, s.recurring_days,
                ${startedAt} AS started_at,
                COUNT(q.question_id) AS question_count,
                COALESCE(SUM(q.status = 'Answered'), 0) AS answered_count,
                DATE_FORMAT(MIN(q.timestamp), '%Y-%m-%dT%H:%i:%sZ') AS first_question_at,
                DATE_FORMAT(MAX(q.timestamp), '%Y-%m-%dT%H:%i:%sZ') AS last_question_at
            FROM Sessions s
            LEFT JOIN Questions q ON q.session_id = s.session_id
            WHERE s.class_id = ?
            GROUP BY s.session_id
            -- An idle schedule row with no questions is a template (listed under Upcoming Schedules),
            -- not a meeting that happened
            HAVING NOT (s.start_time IS NOT NULL AND s.recurring_days IS NOT NULL AND s.recurring_days <> ''
                        AND s.is_active = FALSE AND COUNT(q.question_id) = 0)
            ORDER BY s.session_id DESC
        `, [classId]);

        res.status(200).json(sessions.map(s => ({
            ...s,
            is_active: Boolean(s.is_active),
            question_count: Number(s.question_count) || 0,
            answered_count: Number(s.answered_count) || 0
        })));
    } catch (error) {
        console.error('❌ Error fetching session history:', error);
        res.status(500).json({ error: 'Failed to load past sessions.' });
    }
});

// ==========================================
// API ROUTE: Schedule a Recurring Session
// ==========================================
// Validates a schedule's topic, times and days (shared by create and edit).
// Returns { error } or { sessionName, startTime, endTime, orderedDays }.
function parseSchedule(body) {
    const sessionName = cleanText(body.session_name, MAX_NAME_LENGTH);
    const startTime = cleanTime(body.start_time);
    const endTime = cleanTime(body.end_time);
    const days = typeof body.recurring_days === 'string'
        ? body.recurring_days.split(',').map(d => d.trim()).filter(Boolean)
        : [];

    if (!sessionName) return { error: `Session topic must be 1-${MAX_NAME_LENGTH} characters.` };
    if (!startTime || !endTime) return { error: 'Please choose a valid start and end time.' };
    if (endTime <= startTime) return { error: 'End time must be after start time.' };
    if (days.length === 0 || days.some(d => !ALLOWED_DAYS.includes(d))) {
        return { error: 'Please select at least one valid day.' };
    }
    // Keep days in weekday order so they display consistently
    const orderedDays = ALLOWED_DAYS.filter(d => days.includes(d)).join(',');
    return { sessionName, startTime, endTime, orderedDays };
}

app.post('/api/sessions/schedule', authenticateToken, async (req, res) => {
    const classId = toId(req.body.class_id);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });
    const schedule = parseSchedule(req.body);
    if (schedule.error) return res.status(400).json({ error: schedule.error });
    const { sessionName, startTime, endTime, orderedDays } = schedule;

    try {
        if (!(await ownsClass(classId, req.user.user_id))) return res.status(403).json({ error: 'Unauthorized.' });

        await pool.execute(
            'INSERT INTO Sessions (class_id, session_name, is_active, start_time, end_time, recurring_days) VALUES (?, ?, FALSE, ?, ?, ?)',
            [classId, sessionName, startTime, endTime, orderedDays]
        );

        res.status(201).json({ message: 'Session scheduled successfully!' });
    } catch (error) {
        console.error('❌ Error scheduling session:', error);
        res.status(500).json({ error: 'Failed to schedule session.' });
    }
});


// ==========================================
// INSTRUCTOR QUESTION ACTIONS (Answer, Live, Pin)
// Each route verifies the caller owns the class the question belongs to.
// ==========================================
function instructorQuestionAction(buildUpdate, successMessage) {
    return async (req, res) => {
        const questionId = toId(req.params.questionId);
        if (!questionId) return res.status(400).json({ error: 'Invalid question.' });

        const update = buildUpdate(req);
        if (update.error) return res.status(400).json({ error: update.error });

        try {
            const sessionId = await getOwnedQuestionSession(questionId, req.user.user_id);
            if (!sessionId) return res.status(403).json({ error: 'Unauthorized or question not found.' });

            await pool.execute(update.sql, [...update.params, questionId]);
            io.to(room(sessionId)).emit('updateFeed');
            res.status(200).json({ message: successMessage });
        } catch (error) {
            console.error('❌ Error updating question:', error);
            res.status(500).json({ error: 'Failed to update question.' });
        }
    };
}

// Mark Question as Answered
app.patch('/api/questions/:questionId/answer', authenticateToken, instructorQuestionAction(
    () => ({ sql: `UPDATE Questions SET status = 'Answered' WHERE question_id = ?`, params: [] }),
    'Question answered!'
));

// Toggle "Answering Live"
app.patch('/api/questions/:questionId/live', authenticateToken, instructorQuestionAction(
    (req) => ['Pending', 'Displayed'].includes(req.body.status)
        ? { sql: `UPDATE Questions SET status = ? WHERE question_id = ?`, params: [req.body.status] }
        : { error: 'Status must be Pending or Displayed.' },
    'Live status updated!'
));

// Toggle "Pin"
app.patch('/api/questions/:questionId/pin', authenticateToken, instructorQuestionAction(
    () => ({ sql: `UPDATE Questions SET is_pinned = NOT is_pinned WHERE question_id = ?`, params: [] }),
    'Pin toggled!'
));

// Remove an inappropriate question: hidden from every feed, kept (status "Rejected") in the CSV
app.patch('/api/questions/:questionId/remove', authenticateToken, instructorQuestionAction(
    () => ({ sql: `UPDATE Questions SET status = 'Rejected', is_pinned = FALSE WHERE question_id = ?`, params: [] }),
    'Question removed.'
));

// ==========================================
// API ROUTE: Delete Your Own Question (the student who asked it)
// ==========================================
// A hard delete (with its tags and upvotes): the author changed their mind, so it doesn't
// appear in the CSV either. Only the author can do this; instructors use /remove instead.
app.delete('/api/questions/:questionId', authenticateToken, async (req, res) => {
    const questionId = toId(req.params.questionId);
    if (!questionId) return res.status(400).json({ error: 'Invalid question.' });

    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();
        const [rows] = await connection.execute(
            'SELECT session_id FROM Questions WHERE question_id = ? AND user_id = ? FOR UPDATE',
            [questionId, req.user.user_id]
        );
        // Same 404 for "doesn't exist" and "not yours", so question ownership can't be probed
        if (rows.length === 0) {
            await connection.rollback();
            return res.status(404).json({ error: 'Question not found.' });
        }
        await connection.execute('DELETE FROM Interactions WHERE question_id = ?', [questionId]);
        await connection.execute('DELETE FROM Tags WHERE question_id = ?', [questionId]);
        await connection.execute('DELETE FROM Questions WHERE question_id = ?', [questionId]);
        await connection.commit();

        io.to(room(rows[0].session_id)).emit('updateFeed');
        res.status(200).json({ message: 'Question deleted.' });
    } catch (error) {
        if (connection) await connection.rollback().catch(() => { });
        console.error('❌ Error deleting question:', error);
        res.status(500).json({ error: 'Failed to delete question.' });
    } finally {
        if (connection) connection.release();
    }
});


// ==========================================
// API ROUTE: Toggle Upvote (Add or Remove)
// ==========================================
app.post('/api/questions/:questionId/upvote', authenticateToken, upvoteLimiter, async (req, res) => {
    const questionId = toId(req.params.questionId);
    const user_id = req.user.user_id;
    if (!questionId) return res.status(400).json({ error: 'Invalid question.' });

    let connection;
    try {
        // Fetch the session_id so we know which room to broadcast to
        const [qData] = await pool.execute("SELECT session_id FROM Questions WHERE question_id = ? AND status <> 'Rejected'", [questionId]);
        if (qData.length === 0) return res.status(404).json({ error: 'Question not found.' });
        const sessionId = qData[0].session_id;

        if (!(await canAccessSession(sessionId, user_id))) {
            return res.status(403).json({ error: 'You are not enrolled in this class.' });
        }

        // Lock the question so its votes are handled one at a time: two clicks at the same moment
        // could otherwise both try to add a vote (duplicate key) or deadlock, and fail with a 500
        connection = await pool.getConnection();
        await connection.beginTransaction();
        await connection.execute('SELECT 1 FROM Questions WHERE question_id = ? FOR UPDATE', [questionId]);

        const [existingUpvote] = await connection.execute(
            `SELECT 1 FROM Interactions WHERE question_id = ? AND user_id = ? AND interaction_type = 'Upvote'`,
            [questionId, user_id]
        );
        const hadUpvote = existingUpvote.length > 0;
        await connection.execute(
            hadUpvote
                ? `DELETE FROM Interactions WHERE question_id = ? AND user_id = ? AND interaction_type = 'Upvote'`
                : `INSERT INTO Interactions (question_id, user_id, interaction_type) VALUES (?, ?, 'Upvote')`,
            [questionId, user_id]
        );
        await connection.commit();

        io.to(room(sessionId)).emit('updateFeed');
        res.status(200).json({ message: hadUpvote ? 'Upvote removed' : 'Upvote added' });
    } catch (error) {
        if (connection) await connection.rollback().catch(() => { });
        console.error('❌ Error processing upvote:', error);
        res.status(500).json({ error: 'Failed to process upvote.' });
    } finally {
        if (connection) connection.release();
    }
});



// ==========================================
// API ROUTE: User Registration (WITH AUTO-LOGIN)
// ==========================================
// Constant-time check of the instructor invite code. Hashing both sides first gives
// equal-length buffers, so neither the content nor the length of the code leaks through timing.
function isValidInstructorCode(code) {
    if (typeof code !== 'string' || !INSTRUCTOR_SIGNUP_CODE) return false;
    const digest = (value) => crypto.createHash('sha256').update(value).digest();
    return crypto.timingSafeEqual(digest(code), digest(INSTRUCTOR_SIGNUP_CODE));
}

app.post('/api/register', instructorCodeLimiter, async (req, res) => {
    const { email, password, role } = req.body;
    const finalRole = role === undefined ? 'Student' : role;
    const full_name = typeof req.body.full_name === 'string' && req.body.full_name.trim()
        ? req.body.full_name.trim().slice(0, MAX_NAME_LENGTH)
        : null;

    if (typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email) || email.length > 255) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
    }
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
        return res.status(400).json({ error: 'Password must be 6-128 characters.' });
    }
    if (!['Student', 'Instructor'].includes(finalRole)) {
        return res.status(400).json({ error: 'Invalid role.' });
    }
    if (finalRole === 'Instructor') {
        if (!INSTRUCTOR_SIGNUP_CODE && IS_PRODUCTION) {
            return res.status(403).json({ error: 'Instructor sign-up is currently disabled. Please contact your administrator.' });
        }
        // In development with no code configured, instructor sign-up stays open
        if (INSTRUCTOR_SIGNUP_CODE && !isValidInstructorCode(req.body.instructor_code)) {
            return res.status(403).json({ error: 'Invalid instructor invite code.' });
        }
    }

    try {
        const hashedPassword = await bcrypt.hash(password, 10);

        const [result] = await pool.execute(
            `INSERT INTO Users (email, password_hash, role, full_name) VALUES (?, ?, ?, ?)`,
            [email, hashedPassword, finalRole, full_name || null] // Insert name or NULL
        );

        const token = jwt.sign(
            { user_id: result.insertId, role: finalRole, email: email, name: full_name },
            JWT_SECRET,
            { expiresIn: '24h' }
        );

        res.status(201).json({
            message: 'Account created securely!',
            token: token,
            role: finalRole,
            user_id: result.insertId, // auth.js stores this, same as after login
            name: full_name // Send it back to the client
        });

    } catch (error) {
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ error: 'Email already exists. Please log in.' });
        }
        console.error('❌ Error registering user:', error);
        res.status(500).json({ error: 'Failed to register user.' });
    }
});


// ==========================================
// API ROUTE: User Login
// ==========================================
app.post('/api/login', loginLimiter, async (req, res) => {
    const { email, password } = req.body;
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password
        || email.length > 255 || password.length > 128) {
        return res.status(400).json({ error: 'Please enter your email and password.' });
    }

    try {
        // 1. Get the user
        const [rows] = await pool.execute('SELECT * FROM Users WHERE email = ?', [email]);
        const user = rows[0];

        // 2. Verify Password. Same message and similar timing whether or not the
        //    email exists, so attackers can't use login to discover registered emails.
        const match = await bcrypt.compare(password, user ? user.password_hash : DUMMY_PASSWORD_HASH);
        if (!user || !match) {
            return res.status(401).json({ error: 'Invalid email or password.' });
        }

        // 4. Generate Token (Ensure JWT_SECRET is loaded from .env)
        const token = jwt.sign(
            {
                user_id: user.user_id,
                role: user.role,
                email: user.email,
                name: user.full_name // NEW: Pack the name into the badge!
            },
            JWT_SECRET,
            { expiresIn: '24h' }
        );

        // 5. Send Response
        res.status(200).json({
            message: 'Login successful!',
            token: token,
            role: user.role,
            user_id: user.user_id, // Add this!
            name: user.full_name // NEW: Send the name back to the client!
        });

    } catch (error) {
        console.error('❌ Login Error:', error); // THIS WILL SHOW THE REAL ERROR IN THE TERMINAL
        res.status(500).json({ error: 'Internal Server Error' });
    }
});

// ==========================================
// JOIN CODES
// ==========================================
// 6 characters from an alphabet without look-alikes (no 0/O, 1/I/L), so a code read off a
// projector is easy to type. crypto.randomInt is unbiased and unpredictable.
const JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function newJoinCode() {
    let code = '';
    for (let i = 0; i < 6; i++) code += JOIN_CODE_ALPHABET[crypto.randomInt(JOIN_CODE_ALPHABET.length)];
    return code;
}

// Runs write(code) with fresh codes until one isn't already taken (join_code is UNIQUE)
async function withUniqueJoinCode(write) {
    for (let attempt = 0; attempt < 5; attempt++) {
        const code = newJoinCode();
        try {
            await write(code);
            return code;
        } catch (error) {
            if (error.code !== 'ER_DUP_ENTRY') throw error;
        }
    }
    throw new Error('Could not generate a unique join code.');
}

// 1. Instructor creates a class (SECURE)
app.post('/api/create-class', authenticateToken, async (req, res) => {
    // Only instructors may own classes (the UI hides the button, but the API must refuse too)
    if (req.user.role !== 'Instructor') return res.status(403).json({ error: 'Only instructors can create classes.' });

    const class_name = cleanText(req.body.class_name, MAX_NAME_LENGTH);
    if (!class_name) return res.status(400).json({ error: `Class name must be 1-${MAX_NAME_LENGTH} characters.` });

    const instructor_id = req.user.user_id; // Take it from the secure token

    try {
        const join_code = await withUniqueJoinCode((code) => pool.execute(
            'INSERT INTO Classes (class_name, instructor_id, join_code) VALUES (?, ?, ?)',
            [class_name, instructor_id, code]
        ));
        res.status(201).json({ message: 'Class created!', join_code });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error creating class.' });
    }
});

// ==========================================
// CLASS MANAGEMENT: new join code, roster, removing / leaving
// ==========================================
// Replaces the join code (e.g. it was posted publicly). Enrolled students stay enrolled.
app.post('/api/classes/:classId/join-code', authenticateToken, async (req, res) => {
    const classId = toId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });
    try {
        if (!(await ownsClass(classId, req.user.user_id))) return res.status(404).json({ error: 'Class not found.' });
        const join_code = await withUniqueJoinCode((code) =>
            pool.execute('UPDATE Classes SET join_code = ? WHERE class_id = ?', [code, classId]));
        res.status(200).json({ message: 'New join code created.', join_code });
    } catch (error) {
        console.error('❌ Error regenerating join code:', error);
        res.status(500).json({ error: 'Failed to create a new join code.' });
    }
});

// Enrolled students. Shows who is in the class, never who asked what: questions stay anonymous.
app.get('/api/classes/:classId/students', authenticateToken, async (req, res) => {
    const classId = toId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });
    try {
        if (!(await ownsClass(classId, req.user.user_id))) return res.status(404).json({ error: 'Class not found.' });
        const [students] = await pool.execute(`
            SELECT u.user_id, u.email, u.full_name
            FROM Enrollments e JOIN Users u ON u.user_id = e.user_id
            WHERE e.class_id = ?
            ORDER BY u.email ASC
        `, [classId]);
        res.status(200).json(students);
    } catch (error) {
        console.error('❌ Error fetching roster:', error);
        res.status(500).json({ error: 'Failed to load students.' });
    }
});

// Instructor removes a student. Their past questions stay (anonymous); they can rejoin only with the
// join code, so regenerate it too if they shouldn't come back.
app.delete('/api/classes/:classId/students/:userId', authenticateToken, async (req, res) => {
    const classId = toId(req.params.classId);
    const userId = toId(req.params.userId);
    if (!classId || !userId) return res.status(400).json({ error: 'Invalid request.' });
    try {
        if (!(await ownsClass(classId, req.user.user_id))) return res.status(404).json({ error: 'Class not found.' });
        const [result] = await pool.execute('DELETE FROM Enrollments WHERE class_id = ? AND user_id = ?', [classId, userId]);
        if (result.affectedRows === 0) return res.status(404).json({ error: 'That student is not in this class.' });
        await evictFromClass(classId, userId);
        res.status(200).json({ message: 'Student removed.' });
    } catch (error) {
        console.error('❌ Error removing student:', error);
        res.status(500).json({ error: 'Failed to remove student.' });
    }
});

// Student leaves a class they joined
app.delete('/api/classes/:classId/enrollment', authenticateToken, async (req, res) => {
    const classId = toId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });
    try {
        const [result] = await pool.execute('DELETE FROM Enrollments WHERE class_id = ? AND user_id = ?', [classId, req.user.user_id]);
        if (result.affectedRows === 0) return res.status(404).json({ error: 'You are not in this class.' });
        await evictFromClass(classId, req.user.user_id);
        res.status(200).json({ message: 'You left the class.' });
    } catch (error) {
        console.error('❌ Error leaving class:', error);
        res.status(500).json({ error: 'Failed to leave the class.' });
    }
});

// ==========================================
// JOIN LINK + QR CODE
// ==========================================
// Short link for projecting: /join/ABC123 -> student dashboard, which joins (after login if needed)
app.get('/join/:code', (req, res) => {
    const code = String(req.params.code || '').toUpperCase();
    if (!/^[A-Z0-9]{4,10}$/.test(code)) return res.redirect(302, '/classes');
    res.redirect(302, `/classes?join=${code}`);
});

// The class's join link and a QR code of it (SVG data URL, allowed by the CSP's img-src data:)
app.get('/api/classes/:classId/join-link', authenticateToken, async (req, res) => {
    const classId = toId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });
    try {
        const [rows] = await pool.execute(
            'SELECT join_code FROM Classes WHERE class_id = ? AND instructor_id = ?',
            [classId, req.user.user_id]
        );
        if (rows.length === 0) return res.status(404).json({ error: 'Class not found.' });

        // APP_URL when set; otherwise the address this instructor is using (fine here: the link is
        // only shown back to the same instructor, unlike emailed links)
        const base = APP_URL || `${req.protocol}://${req.get('host')}`;
        const url = `${base}/join/${rows[0].join_code}`;
        const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
        res.status(200).json({
            url,
            join_code: rows[0].join_code,
            qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
        });
    } catch (error) {
        console.error('❌ Error building join link:', error);
        res.status(500).json({ error: 'Failed to create the join link.' });
    }
});


// ==========================================
// API ROUTE: Delete a Class (and everything that depends on it)
// ==========================================
app.delete('/api/classes/:classId', authenticateToken, async (req, res) => {
    const classId = toId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });

    let connection;
    try {
        connection = await pool.getConnection();

        // 1. Verify ownership
        const [authCheck] = await connection.execute(
            'SELECT 1 FROM Classes WHERE class_id = ? AND instructor_id = ?',
            [classId, req.user.user_id]
        );
        if (authCheck.length === 0) return res.status(403).json({ error: 'Unauthorized.' });

        // 2. Delete children before parents so foreign keys never block the delete
        await connection.beginTransaction();
        if (schemaFeatures.polls) {
            const classPolls = 'SELECT p.poll_id FROM Polls p JOIN Sessions s ON p.session_id = s.session_id WHERE s.class_id = ?';
            await connection.execute(`DELETE FROM PollVotes WHERE poll_id IN (${classPolls})`, [classId]);
            await connection.execute(`DELETE FROM PollOptions WHERE poll_id IN (${classPolls})`, [classId]);
            await connection.execute('DELETE FROM Polls WHERE session_id IN (SELECT session_id FROM Sessions WHERE class_id = ?)', [classId]);
        }
        const sessionQuestions = 'SELECT q.question_id FROM Questions q JOIN Sessions s ON q.session_id = s.session_id WHERE s.class_id = ?';
        await connection.execute(`DELETE FROM Interactions WHERE question_id IN (${sessionQuestions})`, [classId]);
        await connection.execute(`DELETE FROM Tags WHERE question_id IN (${sessionQuestions})`, [classId]);
        await connection.execute('DELETE FROM Questions WHERE session_id IN (SELECT session_id FROM Sessions WHERE class_id = ?)', [classId]);
        await connection.execute('DELETE FROM Enrollments WHERE class_id = ?', [classId]);
        await connection.execute('DELETE FROM Sessions WHERE class_id = ?', [classId]);
        await connection.execute('DELETE FROM Classes WHERE class_id = ?', [classId]);
        await connection.commit();

        res.status(200).json({ message: 'Class deleted successfully.' });
    } catch (error) {
        if (connection) await connection.rollback().catch(() => { });
        console.error('❌ Database error during delete:', error);
        res.status(500).json({ error: 'Database failed to delete the class.' });
    } finally {
        // Always release the connection back to the pool (exactly once)
        if (connection) connection.release();
    }
});

// 2. Student joins a class (SECURE + ENROLLMENT LOGIC)
app.post('/api/join-class', authenticateToken, async (req, res) => {
    const join_code = typeof req.body.join_code === 'string' ? req.body.join_code.trim().toUpperCase() : '';
    if (!/^[A-Z0-9]{4,10}$/.test(join_code)) return res.status(400).json({ error: 'Please enter a valid join code.' });

    const user_id = req.user.user_id; // Take it from the secure token

    try {
        // Find the class first
        const [classes] = await pool.execute('SELECT class_id FROM Classes WHERE join_code = ?', [join_code]);
        if (classes.length === 0) return res.status(404).json({ error: 'Invalid code.' });

        const class_id = classes[0].class_id;

        // Insert into Enrollments (ignored if already enrolled)
        await pool.execute('INSERT IGNORE INTO Enrollments (user_id, class_id) VALUES (?, ?)', [user_id, class_id]);

        res.status(200).json({ message: 'Joined class!', class_id });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error joining class.' });
    }
});

// ==========================================
// API ROUTE: Fetch classes for the Instructor
// ==========================================
app.get('/api/my-classes', authenticateToken, async (req, res) => {
    try {
        const [classes] = await pool.execute(
            'SELECT * FROM Classes WHERE instructor_id = ? ORDER BY class_id DESC',
            [req.user.user_id]
        );
        res.status(200).json(classes);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to load classes' });
    }
});

// ==========================================
// API ROUTE: Fetch classes for the Student
// ==========================================
app.get('/api/enrolled-classes', authenticateToken, async (req, res) => {
    try {
        const [classes] = await pool.execute(`
            SELECT c.*, u.full_name AS instructor_name 
            FROM Classes c 
            JOIN Enrollments e ON c.class_id = e.class_id 
            JOIN Users u ON c.instructor_id = u.user_id
            WHERE e.user_id = ? ORDER BY c.class_id DESC
        `, [req.user.user_id]);

        res.status(200).json(classes);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to load enrolled classes' });
    }
});

// ==========================================
// API ROUTE: Start a Live Q&A Session
// ==========================================
app.post('/api/sessions/start', authenticateToken, async (req, res) => {
    const classId = toId(req.body.class_id);
    const sessionName = cleanText(req.body.session_name, MAX_NAME_LENGTH);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });
    if (!sessionName) return res.status(400).json({ error: `Session topic must be 1-${MAX_NAME_LENGTH} characters.` });

    try {
        // 1. Verify the user is an instructor for this class (Security Check)
        if (!(await ownsClass(classId, req.user.user_id))) {
            return res.status(403).json({ error: 'Unauthorized to start a session for this class.' });
        }

        // 2. Create the new active session
        const [result] = await pool.execute(
            schemaFeatures.sessionRuns
                ? 'INSERT INTO Sessions (class_id, session_name, is_active, started_at) VALUES (?, ?, TRUE, NOW())'
                : 'INSERT INTO Sessions (class_id, session_name, is_active) VALUES (?, ?, TRUE)',
            [classId, sessionName]
        );

        res.status(201).json({
            message: 'Session started!',
            session_id: result.insertId
        });

    } catch (error) {
        console.error('❌ Error starting session:', error);
        res.status(500).json({ error: 'Failed to start session.' });
    }
});

// ==========================================
// API ROUTE: End a Live Q&A Session
// ==========================================
app.patch('/api/sessions/:id/end', authenticateToken, async (req, res) => {
    const sessionId = toId(req.params.id);
    if (!sessionId) return res.status(400).json({ error: 'Invalid session.' });

    try {
        const [result] = await pool.execute(
            'UPDATE Sessions SET is_active = FALSE WHERE session_id = ? AND class_id IN (SELECT class_id FROM Classes WHERE instructor_id = ?)',
            [sessionId, req.user.user_id]
        );

        if (result.affectedRows > 0) {
            io.to(room(sessionId)).emit('sessionEnded');
            await closeSessionPolls(sessionId);
            res.status(200).json({ message: 'Session ended successfully' });
        } else {
            res.status(403).json({ error: 'Unauthorized or session not found' });
        }
    } catch (error) {
        console.error("Database error in endSession:", error);
        res.status(500).json({ error: 'Failed to end session' });
    }
});

// ==========================================
// API ROUTE: Get details for a specific class
// ==========================================
app.get('/api/classes/:classId', authenticateToken, async (req, res) => {
    const classId = toId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });

    try {
        // 404 for both "missing" and "not a member" so class IDs (and join codes) can't be probed
        if (!(await canAccessClass(classId, req.user.user_id))) return res.status(404).json({ error: 'Class not found.' });
        const [rows] = await pool.execute('SELECT * FROM Classes WHERE class_id = ?', [classId]);
        if (rows.length === 0) return res.status(404).json({ error: 'Class not found.' });
        res.status(200).json(rows[0]);
    } catch (error) {
        console.error('❌ Error fetching class:', error);
        res.status(500).json({ error: 'Failed to retrieve class details.' });
    }
});

// ==========================================
// API ROUTE: Get Active Session for a Class
// ==========================================
app.get('/api/classes/:classId/active-session', authenticateToken, async (req, res) => {
    const classId = toId(req.params.classId);
    if (!classId) return res.status(400).json({ error: 'Invalid class.' });

    try {
        if (!(await canAccessClass(classId, req.user.user_id))) {
            return res.status(403).json({ error: 'You do not have access to this class.' });
        }

        // Newest active session wins (one-off live sessions have no start_time)
        const [rows] = await pool.execute(
            'SELECT session_id, session_name FROM Sessions WHERE class_id = ? AND is_active = TRUE ORDER BY session_id DESC LIMIT 1',
            [classId]
        );
        if (rows.length === 0) return res.status(200).json({ active: false });
        res.status(200).json({ active: true, session: rows[0] });
    } catch (error) {
        console.error('❌ Error fetching active session:', error);
        res.status(500).json({ error: 'Failed to retrieve active session.' });
    }
});

// ==========================================
// API ROUTE: Get Active Sessions for Instructor
// ==========================================
app.get('/api/instructor/active-sessions', authenticateToken, async (req, res) => {
    try {
        const [activeSessions] = await pool.execute(`
            SELECT s.session_id, s.session_name, s.class_id, c.class_name, c.join_code 
            FROM Sessions s
            JOIN Classes c ON s.class_id = c.class_id
            WHERE c.instructor_id = ? AND s.is_active = TRUE
            ORDER BY s.session_id DESC
        `, [req.user.user_id]);

        res.status(200).json(activeSessions);
    } catch (error) {
        console.error('❌ Error fetching active sessions:', error);
        res.status(500).json({ error: 'Failed to retrieve active sessions.' });
    }
});




// ==========================================
// API ROUTE: Request Password Reset
// ==========================================
app.post('/api/reset-password', passwordResetLimiter, async (req, res) => {
    const { email } = req.body;
    if (typeof email !== 'string' || !/^\S+@\S+\.\S+$/.test(email) || email.length > 255) {
        return res.status(400).json({ error: 'Please enter a valid email address.' });
    }

    try {
        // 1. Generate a secure, random 64-character token
        const resetToken = crypto.randomBytes(32).toString('hex');

        // 2. Save it with a 1-hour expiry computed on the database clock, the same clock
        //    /api/update-password compares against with NOW()
        const [result] = await pool.execute(
            'UPDATE Users SET reset_token = ?, reset_expires = DATE_ADD(NOW(), INTERVAL 1 HOUR) WHERE email = ?',
            [hashResetToken(resetToken), email]
        );

        // 3. Email the link. Not awaited: responding at the same speed whether or not the email
        //    exists keeps response timing from revealing which emails are registered.
        if (result.affectedRows > 0) {
            if (!APP_URL) {
                console.warn('⚠️  Password reset requested but APP_URL is not set; no email sent.');
            } else {
                const link = `${APP_URL}/reset?token=${resetToken}`;
                sendPasswordResetEmail(email, link).catch((err) => {
                    console.error('❌ Failed to send password reset email:', err.message);
                });
            }
        }

        // Security best practice: Always return success even if the email doesn't exist 
        // to prevent hackers from "guessing" which emails are registered.
        res.status(200).json({ message: 'If the email exists, a reset link has been sent.' });

    } catch (error) {
        console.error('❌ Error requesting password reset:', error);
        res.status(500).json({ error: 'Failed to process request.' });
    }
});

// ==========================================
// API ROUTE: Execute Password Reset
// ==========================================
app.post('/api/update-password', passwordResetLimiter, async (req, res) => {
    const { token, newPassword } = req.body;
    if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
        return res.status(400).json({ error: 'Invalid or expired reset token.' });
    }
    if (typeof newPassword !== 'string' || newPassword.length < 6 || newPassword.length > 128) {
        return res.status(400).json({ error: 'Password must be 6-128 characters.' });
    }

    try {
        // 1. Find the user with this token, ensuring it hasn't expired
        const [users] = await pool.execute(
            'SELECT user_id FROM Users WHERE reset_token = ? AND reset_expires > NOW()',
            [hashResetToken(token)]
        );

        if (users.length === 0) {
            return res.status(400).json({ error: 'Invalid or expired reset token.' });
        }

        // 2. Hash the new password
        const hashedPassword = await bcrypt.hash(newPassword, 10);

        // 3. Update the password and instantly wipe the token so it can't be used again.
        //    password_changed_at also logs out every session that existed before the reset.
        await pool.execute(
            schemaFeatures.passwordChangedAt
                ? 'UPDATE Users SET password_hash = ?, reset_token = NULL, reset_expires = NULL, password_changed_at = NOW() WHERE user_id = ?'
                : 'UPDATE Users SET password_hash = ?, reset_token = NULL, reset_expires = NULL WHERE user_id = ?',
            [hashedPassword, users[0].user_id]
        );

        res.status(200).json({ message: 'Password successfully updated! You can now log in.' });

    } catch (error) {
        console.error('❌ Error updating password:', error);
        res.status(500).json({ error: 'Failed to update password.' });
    }
});


// ==========================================
// BACKGROUND WORKER: Robust Auto-Scheduler
// ==========================================
// Schedule start/end times are compared against this server's local clock. Cloud hosts default
// to UTC, so set TZ (e.g. TZ=America/Chicago) to the timezone instructors schedule in.
console.log(`⏰ Scheduler timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}${process.env.TZ ? '' : ' (set TZ to change)'}`);

cron.schedule('* * * * *', async () => {
    try {
        const now = new Date();
        const daysMap = ['Su', 'M', 'T', 'W', 'Th', 'F', 'Sa'];
        const currentDay = daysMap[now.getDay()];
        const currentTime = now.getHours().toString().padStart(2, '0') + ":" +
            now.getMinutes().toString().padStart(2, '0');

        // Fetch ONLY inactive, scheduled sessions
        const [sessions] = await pool.execute(
            'SELECT * FROM Sessions WHERE is_active = FALSE AND start_time IS NOT NULL'
        );

        for (let session of sessions) {
            // THE FIX: Chop off the ":00" seconds if MySQL added them!
            // This safely forces "14:30:00" to become "14:30"
            let dbTime = session.start_time ? String(session.start_time).substring(0, 5) : null;

            // Split into exact day codes so "Th" never matches Tuesday's "T"
            const isToday = String(session.recurring_days || '').split(',').map(d => d.trim()).includes(currentDay);

            if (isToday && dbTime === currentTime) {
                if (schemaFeatures.sessionRuns) {
                    // Each meeting gets its own session; the schedule row stays an inactive template.
                    // Skip if this meeting already started (a restart can re-run the same minute).
                    const [already] = await pool.execute(
                        `SELECT 1 FROM Sessions
                         WHERE schedule_id = ? AND (is_active = TRUE OR started_at >= NOW() - INTERVAL 2 MINUTE)
                         LIMIT 1`,
                        [session.session_id]
                    );
                    if (already.length > 0) continue;

                    // ends_at = today at the schedule's end time on this server's clock (TZ), stored as UTC
                    const endMatch = String(session.end_time || '').match(/^(\d{2}):(\d{2})/);
                    let endsAt = null;
                    if (endMatch) {
                        endsAt = new Date(now);
                        endsAt.setHours(Number(endMatch[1]), Number(endMatch[2]), 0, 0);
                    }

                    console.log(`🚀 AUTO-STARTING: ${session.session_name}`);
                    await pool.execute(
                        `INSERT INTO Sessions (class_id, session_name, is_active, schedule_id, started_at, ends_at)
                         VALUES (?, ?, TRUE, ?, NOW(), ?)`,
                        [session.class_id, session.session_name, session.session_id, endsAt]
                    );
                } else {
                    console.log(`🚀 AUTO-STARTING: ${session.session_name}`);
                    await pool.execute('UPDATE Sessions SET is_active = TRUE WHERE session_id = ?', [session.session_id]);
                }

                // Only this class's instructor and enrolled students are told (see classRoom)
                io.to(classRoom(session.class_id)).emit('sessionAutoStarted', session.class_id);
            }
        }

        // AUTO-END (per-meeting sessions): close each once its ends_at has passed. ">=" semantics
        // via "<= NOW()" so a missed tick or a restart (even days later) still closes it.
        if (schemaFeatures.sessionRuns) {
            const [dueRuns] = await pool.execute(
                'SELECT session_id, session_name FROM Sessions WHERE is_active = TRUE AND ends_at IS NOT NULL AND ends_at <= NOW()'
            );
            for (const run of dueRuns) {
                const [result] = await pool.execute(
                    'UPDATE Sessions SET is_active = FALSE WHERE session_id = ? AND is_active = TRUE',
                    [run.session_id]
                );
                if (result.affectedRows > 0) {
                    console.log(`🛑 AUTO-ENDING: ${run.session_name}`);
                    io.to(room(run.session_id)).emit('sessionEnded', { reason: 'scheduled' });
                    await closeSessionPolls(run.session_id);
                }
            }
        }

        // AUTO-END (schedule rows that were started the old way, before per-meeting sessions):
        // close active scheduled sessions once today's end_time has passed.
        // end_time is a nullable TIME column; one-off "Start Live" sessions have NULL times
        // and must only be ended manually, so they're excluded here.
        const [activeScheduled] = await pool.execute(
            'SELECT session_id, session_name, end_time, recurring_days FROM Sessions WHERE is_active = TRUE AND end_time IS NOT NULL'
        );

        for (const session of activeScheduled) {
            // mysql2 returns TIME as "HH:MM:SS"; trim to "HH:MM" so it compares with currentTime
            const endTime = String(session.end_time).substring(0, 5);
            if (!/^\d{2}:\d{2}$/.test(endTime)) continue;

            const isToday = String(session.recurring_days || '').split(',').map(d => d.trim()).includes(currentDay);

            // ">=" (not "===") so a missed tick or a server restart still closes the session
            if (isToday && currentTime >= endTime) {
                // "AND is_active = TRUE" makes this idempotent if an instructor ended it at the same moment
                const [result] = await pool.execute(
                    'UPDATE Sessions SET is_active = FALSE WHERE session_id = ? AND is_active = TRUE',
                    [session.session_id]
                );

                if (result.affectedRows > 0) {
                    console.log(`🛑 AUTO-ENDING: ${session.session_name}`);
                    io.to(room(session.session_id)).emit('sessionEnded', { reason: 'scheduled' });
                    await closeSessionPolls(session.session_id);
                }
            }
        }
    } catch (error) {
        console.error('❌ Scheduler Critical Error:', error);
    }
});


// ==========================================
// API ROUTE: Get Scheduled Sessions
// ==========================================
app.get('/api/instructor/schedules', authenticateToken, async (req, res) => {
    try {
        // Only real recurring schedules: one-off "Start Live" sessions have no days/time and are excluded
        // "Live now" = the schedule row itself (old databases) or one of its meetings is active
        const isLive = schemaFeatures.sessionRuns
            ? `(s.is_active OR EXISTS (SELECT 1 FROM Sessions r WHERE r.schedule_id = s.session_id AND r.is_active = TRUE))`
            : 's.is_active';
        const [schedules] = await pool.execute(`
            SELECT s.session_id, s.session_name, s.class_id, ${isLive} AS is_active,
                   s.start_time, s.end_time, s.recurring_days, c.class_name
            FROM Sessions s
            JOIN Classes c ON s.class_id = c.class_id
            WHERE c.instructor_id = ?
              AND s.start_time IS NOT NULL
              AND s.recurring_days IS NOT NULL AND s.recurring_days <> ''
            ORDER BY s.start_time ASC, c.class_name ASC
        `, [req.user.user_id]);

        res.status(200).json(schedules);
    } catch (error) {
        console.error('❌ Error fetching schedules:', error);
        res.status(500).json({ error: 'Failed to fetch schedules.' });
    }
});


// ==========================================
// LIVE POLLS
// ==========================================
// The instructor launches a multiple-choice poll in a live session; enrolled students vote once
// (changeable while open). Students see results after voting or once the poll closes, so early
// counts don't sway their answer. One poll is open per session at a time.
const MAX_POLL_QUESTION_LENGTH = 250;
const MAX_POLL_OPTION_LENGTH = 100;
const MAX_POLL_OPTIONS = 6;

const requirePolls = (req, res, next) => schemaFeatures.polls
    ? next()
    : res.status(503).json({ error: 'Polls are not set up on this server yet. Ask your administrator to run npm run db:migrate.' });

// Tells a session's room that its polls changed. Votes are coalesced to one event per second
// per session, so a class voting at once doesn't make every client refetch on every vote.
const pollEmitTimers = new Map();
function emitPollsUpdated(sessionId, { immediate = false } = {}) {
    const key = room(sessionId);
    const send = () => { pollEmitTimers.delete(key); io.to(key).emit('pollsUpdated', { session_id: Number(sessionId) }); };
    if (immediate) {
        clearTimeout(pollEmitTimers.get(key));
        return send();
    }
    if (!pollEmitTimers.has(key)) pollEmitTimers.set(key, setTimeout(send, 1000));
}

// Closes a session's open polls when the session ends (best effort: never blocks ending it)
async function closeSessionPolls(sessionId) {
    if (!schemaFeatures.polls) return;
    try {
        const [result] = await pool.execute('UPDATE Polls SET is_open = FALSE WHERE session_id = ? AND is_open = TRUE', [sessionId]);
        if (result.affectedRows > 0) emitPollsUpdated(sessionId, { immediate: true });
    } catch (error) {
        console.error('❌ Error closing polls:', error);
    }
}

// The session's class owner, or null if the session doesn't exist
async function sessionOwner(sessionId) {
    const [rows] = await pool.execute(
        'SELECT c.instructor_id, s.is_active FROM Sessions s JOIN Classes c ON s.class_id = c.class_id WHERE s.session_id = ?',
        [sessionId]
    );
    return rows[0] || null;
}

// A poll with its session's owner, or null
async function pollWithOwner(pollId) {
    const [rows] = await pool.execute(`
        SELECT p.poll_id, p.session_id, p.is_open, s.is_active AS session_active, c.instructor_id
        FROM Polls p JOIN Sessions s ON p.session_id = s.session_id JOIN Classes c ON s.class_id = c.class_id
        WHERE p.poll_id = ?
    `, [pollId]);
    return rows[0] || null;
}

app.get('/api/sessions/:sessionId/polls', authenticateToken, requirePolls, async (req, res) => {
    const sessionId = toId(req.params.sessionId);
    if (!sessionId) return res.status(400).json({ error: 'Invalid session.' });
    const viewerId = req.user.user_id;

    try {
        if (!(await canAccessSession(sessionId, viewerId))) return res.status(403).json({ error: 'You do not have access to this session.' });
        const owner = await sessionOwner(sessionId);
        const isInstructor = owner && owner.instructor_id === viewerId;

        const [polls] = await pool.execute(
            `SELECT poll_id, question, is_open, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_at
             FROM Polls WHERE session_id = ? ORDER BY poll_id DESC`,
            [sessionId]
        );
        if (polls.length === 0) return res.status(200).json([]);

        const ids = polls.map(p => p.poll_id);
        // query (not execute) so the id list expands into IN (...)
        const [options] = await pool.query(`
            SELECT o.option_id, o.poll_id, o.label, COUNT(v.vote_id) AS votes
            FROM PollOptions o LEFT JOIN PollVotes v ON v.option_id = o.option_id
            WHERE o.poll_id IN (?)
            GROUP BY o.option_id
            ORDER BY o.poll_id, o.position
        `, [ids]);
        const [myVotes] = await pool.query('SELECT poll_id, option_id FROM PollVotes WHERE user_id = ? AND poll_id IN (?)', [viewerId, ids]);
        const myVote = new Map(myVotes.map(v => [v.poll_id, v.option_id]));

        res.status(200).json(polls.map(p => {
            const pollOptions = options.filter(o => o.poll_id === p.poll_id);
            const myOptionId = myVote.get(p.poll_id) || null;
            const resultsVisible = Boolean(isInstructor || !p.is_open || myOptionId);
            const total = pollOptions.reduce((sum, o) => sum + Number(o.votes), 0);
            return {
                poll_id: p.poll_id,
                question: p.question,
                is_open: Boolean(p.is_open),
                created_at: p.created_at,
                my_option_id: myOptionId,
                results_visible: resultsVisible,
                total_votes: resultsVisible ? total : null,
                options: pollOptions.map(o => ({
                    option_id: o.option_id,
                    label: o.label,
                    votes: resultsVisible ? Number(o.votes) : null
                }))
            };
        }));
    } catch (error) {
        console.error('❌ Error fetching polls:', error);
        res.status(500).json({ error: 'Failed to load polls.' });
    }
});

app.post('/api/sessions/:sessionId/polls', authenticateToken, requirePolls, async (req, res) => {
    const sessionId = toId(req.params.sessionId);
    if (!sessionId) return res.status(400).json({ error: 'Invalid session.' });

    const question = cleanText(req.body.question, MAX_POLL_QUESTION_LENGTH);
    if (!question) return res.status(400).json({ error: `The poll question must be 1-${MAX_POLL_QUESTION_LENGTH} characters.` });
    const rawOptions = Array.isArray(req.body.options) ? req.body.options : [];
    const labels = rawOptions.map(o => cleanText(o, MAX_POLL_OPTION_LENGTH));
    if (labels.some(l => !l)) return res.status(400).json({ error: `Each choice must be 1-${MAX_POLL_OPTION_LENGTH} characters.` });
    if (labels.length < 2 || labels.length > MAX_POLL_OPTIONS) {
        return res.status(400).json({ error: `A poll needs 2-${MAX_POLL_OPTIONS} choices.` });
    }
    if (new Set(labels.map(l => l.toLowerCase())).size !== labels.length) {
        return res.status(400).json({ error: 'Each choice must be different.' });
    }

    let connection;
    try {
        const owner = await sessionOwner(sessionId);
        if (!owner || owner.instructor_id !== req.user.user_id) return res.status(404).json({ error: 'Session not found.' });
        if (!owner.is_active) return res.status(400).json({ error: 'Start the session before launching a poll.' });

        connection = await pool.getConnection();
        await connection.beginTransaction();
        // One open poll at a time: launching a new one closes the previous
        await connection.execute('UPDATE Polls SET is_open = FALSE WHERE session_id = ? AND is_open = TRUE', [sessionId]);
        const [poll] = await connection.execute('INSERT INTO Polls (session_id, question) VALUES (?, ?)', [sessionId, question]);
        for (const [position, label] of labels.entries()) {
            await connection.execute('INSERT INTO PollOptions (poll_id, label, position) VALUES (?, ?, ?)', [poll.insertId, label, position]);
        }
        await connection.commit();

        emitPollsUpdated(sessionId, { immediate: true });
        res.status(201).json({ message: 'Poll launched!', poll_id: poll.insertId });
    } catch (error) {
        if (connection) await connection.rollback().catch(() => { });
        console.error('❌ Error creating poll:', error);
        res.status(500).json({ error: 'Failed to launch the poll.' });
    } finally {
        if (connection) connection.release();
    }
});

app.post('/api/polls/:pollId/vote', authenticateToken, requirePolls, upvoteLimiter, async (req, res) => {
    const pollId = toId(req.params.pollId);
    const optionId = toId(req.body.option_id);
    if (!pollId || !optionId) return res.status(400).json({ error: 'Invalid vote.' });

    try {
        const poll = await pollWithOwner(pollId);
        if (!poll || !(await canAccessSession(poll.session_id, req.user.user_id))) {
            return res.status(404).json({ error: 'Poll not found.' });
        }
        if (poll.instructor_id === req.user.user_id) return res.status(403).json({ error: "Instructors can't vote in their own polls." });
        if (!poll.is_open || !poll.session_active) return res.status(400).json({ error: 'This poll is closed.' });

        const [option] = await pool.execute('SELECT 1 FROM PollOptions WHERE option_id = ? AND poll_id = ?', [optionId, pollId]);
        if (option.length === 0) return res.status(400).json({ error: 'Invalid choice.' });

        // One vote per student per poll; voting again changes it
        await pool.execute(
            `INSERT INTO PollVotes (poll_id, option_id, user_id) VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE option_id = VALUES(option_id)`,
            [pollId, optionId, req.user.user_id]
        );
        emitPollsUpdated(poll.session_id);
        res.status(200).json({ message: 'Vote recorded.' });
    } catch (error) {
        console.error('❌ Error voting:', error);
        res.status(500).json({ error: 'Failed to record your vote.' });
    }
});

app.patch('/api/polls/:pollId/close', authenticateToken, requirePolls, async (req, res) => {
    const pollId = toId(req.params.pollId);
    if (!pollId) return res.status(400).json({ error: 'Invalid poll.' });
    try {
        const poll = await pollWithOwner(pollId);
        if (!poll || poll.instructor_id !== req.user.user_id) return res.status(404).json({ error: 'Poll not found.' });
        await pool.execute('UPDATE Polls SET is_open = FALSE WHERE poll_id = ?', [pollId]);
        emitPollsUpdated(poll.session_id, { immediate: true });
        res.status(200).json({ message: 'Poll closed.' });
    } catch (error) {
        console.error('❌ Error closing poll:', error);
        res.status(500).json({ error: 'Failed to close the poll.' });
    }
});

app.delete('/api/polls/:pollId', authenticateToken, requirePolls, async (req, res) => {
    const pollId = toId(req.params.pollId);
    if (!pollId) return res.status(400).json({ error: 'Invalid poll.' });

    let connection;
    try {
        const poll = await pollWithOwner(pollId);
        if (!poll || poll.instructor_id !== req.user.user_id) return res.status(404).json({ error: 'Poll not found.' });
        connection = await pool.getConnection();
        await connection.beginTransaction();
        await connection.execute('DELETE FROM PollVotes WHERE poll_id = ?', [pollId]);
        await connection.execute('DELETE FROM PollOptions WHERE poll_id = ?', [pollId]);
        await connection.execute('DELETE FROM Polls WHERE poll_id = ?', [pollId]);
        await connection.commit();
        emitPollsUpdated(poll.session_id, { immediate: true });
        res.status(200).json({ message: 'Poll deleted.' });
    } catch (error) {
        if (connection) await connection.rollback().catch(() => { });
        console.error('❌ Error deleting poll:', error);
        res.status(500).json({ error: 'Failed to delete the poll.' });
    } finally {
        if (connection) connection.release();
    }
});

// ==========================================
// API ROUTE: Edit a Recurring Schedule
// ==========================================
// Changes apply from the next meeting on; a meeting that is live now keeps its original end time.
app.patch('/api/schedules/:id', authenticateToken, async (req, res) => {
    const scheduleId = toId(req.params.id);
    if (!scheduleId) return res.status(400).json({ error: 'Invalid schedule.' });
    const schedule = parseSchedule(req.body);
    if (schedule.error) return res.status(400).json({ error: schedule.error });

    try {
        const [result] = await pool.execute(`
            UPDATE Sessions s JOIN Classes c ON s.class_id = c.class_id
            SET s.session_name = ?, s.start_time = ?, s.end_time = ?, s.recurring_days = ?
            WHERE s.session_id = ? AND c.instructor_id = ?
              AND s.start_time IS NOT NULL AND s.recurring_days IS NOT NULL AND s.recurring_days <> ''
        `, [schedule.sessionName, schedule.startTime, schedule.endTime, schedule.orderedDays, scheduleId, req.user.user_id]);
        if (result.affectedRows === 0) return res.status(404).json({ error: 'Schedule not found.' });
        res.status(200).json({ message: 'Schedule updated.' });
    } catch (error) {
        console.error('❌ Error editing schedule:', error);
        res.status(500).json({ error: 'Failed to update schedule.' });
    }
});

// ==========================================
// API ROUTE: Delete a Recurring Schedule
// ==========================================
// Stops the schedule from starting again. Past meetings and their questions are always kept:
// they stay in the class's Past Sessions. A schedule row that holds questions itself (meetings
// from before per-meeting sessions existed) is turned into a plain past session instead of deleted.
// A meeting that is live right now keeps running until its end time or until it is ended.
app.delete('/api/schedules/:id', authenticateToken, async (req, res) => {
    const scheduleId = toId(req.params.id);
    if (!scheduleId) return res.status(400).json({ error: 'Invalid schedule.' });

    let connection;
    try {
        connection = await pool.getConnection();
        await connection.beginTransaction();

        // FOR UPDATE: two deletes of the same schedule can't interleave. (If the scheduler starts this
        // schedule in the same instant, that one meeting still runs and auto-ends at its ends_at.)
        const [rows] = await connection.execute(`
            SELECT s.session_id, s.is_active,
                   (SELECT COUNT(*) FROM Questions q WHERE q.session_id = s.session_id) AS question_count
            FROM Sessions s
            JOIN Classes c ON s.class_id = c.class_id
            WHERE s.session_id = ? AND c.instructor_id = ?
              AND s.start_time IS NOT NULL AND s.recurring_days IS NOT NULL AND s.recurring_days <> ''
            FOR UPDATE
        `, [scheduleId, req.user.user_id]);
        if (rows.length === 0) {
            await connection.rollback();
            return res.status(404).json({ error: 'Schedule not found.' });
        }
        const schedule = rows[0];
        const keptAsPastSession = Number(schedule.question_count) > 0;

        if (schemaFeatures.sessionRuns) {
            // Detach past meetings so they read as ordinary past sessions
            await connection.execute('UPDATE Sessions SET schedule_id = NULL WHERE schedule_id = ?', [scheduleId]);
        }
        if (keptAsPastSession) {
            await connection.execute(
                'UPDATE Sessions SET start_time = NULL, end_time = NULL, recurring_days = NULL, is_active = FALSE WHERE session_id = ?',
                [scheduleId]
            );
        } else {
            await connection.execute('DELETE FROM Sessions WHERE session_id = ?', [scheduleId]);
        }
        await connection.commit();

        // Old-style schedule rows are themselves the live session: it can no longer auto-end, so close it
        if (schedule.is_active) {
            io.to(room(scheduleId)).emit('sessionEnded', { reason: 'schedule-deleted' });
            await closeSessionPolls(scheduleId);
        }

        res.status(200).json({ message: 'Schedule deleted.', kept_as_past_session: keptAsPastSession });
    } catch (error) {
        if (connection) await connection.rollback().catch(() => { });
        console.error('❌ Error deleting schedule:', error);
        res.status(500).json({ error: 'Failed to delete schedule.' });
    } finally {
        if (connection) connection.release();
    }
});

// ==========================================
// HEALTH CHECK (set as the health check path on Render/Railway)
// ==========================================
// 200 when the app and database are both reachable, 503 otherwise, so the platform
// can hold traffic during a bad deploy and you can tell "app down" from "DB down".
app.get('/healthz', async (req, res) => {
    try {
        await pool.query('SELECT 1');
        res.status(200).json({ status: 'ok', database: 'up' });
    } catch {
        res.status(503).json({ status: 'degraded', database: 'down' });
    }
});

// ==========================================
// FALLBACK HANDLERS (must be registered after all routes)
// ==========================================
// Unknown API routes get JSON instead of an HTML page
app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found.' });
});

// Catch-all error handler: log details server-side, never send stack traces or internals to the client.
// Covers malformed JSON bodies, oversized payloads, and anything a route throws without catching.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status >= 500) console.error('❌ Unhandled error:', err);

    let message = 'Something went wrong. Please try again.';
    if (err.type === 'entity.parse.failed') message = 'Invalid JSON in request body.';
    else if (err.type === 'entity.too.large') message = 'Request is too large.';
    else if (status < 500) message = 'Bad request.';

    if (res.headersSent) return next(err);
    res.status(status).json({ error: message });
});

// ==========================================
// START + GRACEFUL SHUTDOWN
// ==========================================
// Railway/Render inject PORT; 4000 is the local default
const PORT = Number(process.env.PORT) || 4000;

server.listen(PORT, () => {
    console.log(`🚀 Server listening on port ${PORT}${IS_PRODUCTION ? '' : ` (http://localhost:${PORT})`}`);
});

// Platforms send SIGTERM on every redeploy/restart: stop accepting work, then close cleanly
let shuttingDown = false;
function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`🛑 ${signal} received, shutting down...`);

    // Don't hang forever on stuck connections
    setTimeout(() => process.exit(1), 10000).unref();

    io.close();                       // Disconnects sockets and closes the HTTP server
    server.close(async () => {
        try { await pool.end(); } catch { /* already closed */ }
        process.exit(0);
    });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Log instead of crashing on a stray rejected promise (e.g. a DB call outside a try/catch)
process.on('unhandledRejection', (reason) => {
    console.error('❌ Unhandled promise rejection:', reason);
});