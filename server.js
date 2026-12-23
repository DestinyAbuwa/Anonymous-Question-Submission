require('dotenv').config();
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

const JWT_SECRET = process.env.JWT_SECRET;

const app = express();
// NEW: Wrap Express in an HTTP server
const server = http.createServer(app);
// NEW: Initialize Socket.io
const io = new Server(server, {
    cors: { origin: "*" } // Allows frontend to connect
});


app.set('io', io);
app.use(cors());
app.use(express.json({ limit: '20kb' }));
app.use(express.static('public'));

// ==========================================
// VALIDATION HELPERS
// ==========================================
const ALLOWED_TAGS = ['Urgent', 'Clarification', 'Exam-Related'];
const ALLOWED_DAYS = ['M', 'T', 'W', 'Th', 'F'];
const MAX_QUESTION_LENGTH = 250;
const MAX_NAME_LENGTH = 100;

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


// NEW: Socket.io Connection Logic with Live Participant Counting
io.on('connection', (socket) => {
    socket.on('joinSession', (sessionId) => {
        const id = toId(sessionId);
        if (!id) return;
        socket.join(room(id));
        // Count how many people are in this specific room and broadcast it
        const count = io.sockets.adapter.rooms.get(room(id))?.size || 0;
        io.to(room(id)).emit('participantCount', count);
    });

    // When a user closes the tab or logs out
    socket.on('disconnecting', () => {
        for (const roomName of socket.rooms) {
            if (roomName !== socket.id) {
                // Subtract 1 because they are currently disconnecting
                const count = (io.sockets.adapter.rooms.get(roomName)?.size || 1) - 1;
                io.to(roomName).emit('participantCount', count);
            }
        }
    });
});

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
const authenticateToken = (req, res, next) => {
    // 1. Look for the badge in the headers
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1]; // Format is "Bearer <token>"

    if (!token) return res.status(401).json({ error: 'Access denied. Please log in.' });

    // 2. Verify the badge is real and hasn't expired
    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) return res.status(403).json({ error: 'Invalid or expired token.' });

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
app.post('/api/questions', authenticateToken, validateQuestion, profanityFilter, async (req, res) => {
    const user_id = req.user.user_id;
    const { session_id, content, tags } = req.body;

    try {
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
app.get('/api/questions/:sessionId', async (req, res) => {
    const sessionId = toId(req.params.sessionId);
    if (!sessionId) return res.status(400).json({ error: 'Invalid session.' });
    const sortMode = req.query.sort === 'recent' ? 'recent' : 'upvotes';

    // Pinned questions ALWAYS float to the absolute top, followed by the selected sort
    let orderClause = 'ORDER BY q.is_pinned DESC, upvotes DESC, q.timestamp DESC';
    if (sortMode === 'recent') {
        orderClause = 'ORDER BY q.is_pinned DESC, q.timestamp DESC';
    }

    try {
        const [questions] = await pool.execute(`
            SELECT 
                q.question_id, q.content, q.timestamp, q.status, q.is_pinned,
                GROUP_CONCAT(t.tag_name) AS tags,
                (SELECT COUNT(*) FROM Interactions i WHERE i.question_id = q.question_id AND i.interaction_type = 'Upvote') AS upvotes
            FROM Questions q
            LEFT JOIN Tags t ON q.question_id = t.question_id
            WHERE q.session_id = ? AND (q.status = 'Pending' OR q.status = 'Displayed')
            GROUP BY q.question_id
            ${orderClause}
        `, [sessionId]);

        res.status(200).json(questions);
    } catch (error) {
        console.error('❌ Error fetching questions:', error);
        res.status(500).json({ error: 'Failed to retrieve questions.' });
    }
});

// ==========================================
// API ROUTE: Schedule a Recurring Session
// ==========================================
app.post('/api/sessions/schedule', authenticateToken, async (req, res) => {
    const classId = toId(req.body.class_id);
    const sessionName = cleanText(req.body.session_name, MAX_NAME_LENGTH);
    const startTime = cleanTime(req.body.start_time);
    const endTime = cleanTime(req.body.end_time);
    const days = typeof req.body.recurring_days === 'string'
        ? req.body.recurring_days.split(',').map(d => d.trim()).filter(Boolean)
        : [];

    if (!classId) return res.status(400).json({ error: 'Invalid class.' });
    if (!sessionName) return res.status(400).json({ error: `Session topic must be 1-${MAX_NAME_LENGTH} characters.` });
    if (!startTime || !endTime) return res.status(400).json({ error: 'Please choose a valid start and end time.' });
    if (endTime <= startTime) return res.status(400).json({ error: 'End time must be after start time.' });
    if (days.length === 0 || days.some(d => !ALLOWED_DAYS.includes(d))) {
        return res.status(400).json({ error: 'Please select at least one valid day.' });
    }

    try {
        if (!(await ownsClass(classId, req.user.user_id))) return res.status(403).json({ error: 'Unauthorized.' });

        // Keep days in weekday order so they display consistently
        const orderedDays = ALLOWED_DAYS.filter(d => days.includes(d)).join(',');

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


// ==========================================
// API ROUTE: Toggle Upvote (Add or Remove)
// ==========================================
app.post('/api/questions/:questionId/upvote', authenticateToken, async (req, res) => {
    const questionId = toId(req.params.questionId);
    const user_id = req.user.user_id;
    if (!questionId) return res.status(400).json({ error: 'Invalid question.' });

    try {
        // Fetch the session_id so we know which room to broadcast to
        const [qData] = await pool.execute('SELECT session_id FROM Questions WHERE question_id = ?', [questionId]);
        if (qData.length === 0) return res.status(404).json({ error: 'Question not found.' });
        const sessionId = qData[0].session_id;

        const [existingUpvote] = await pool.execute(
            `SELECT 1 FROM Interactions WHERE question_id = ? AND user_id = ? AND interaction_type = 'Upvote'`,
            [questionId, user_id]
        );

        if (existingUpvote.length > 0) {
            await pool.execute(`DELETE FROM Interactions WHERE question_id = ? AND user_id = ? AND interaction_type = 'Upvote'`, [questionId, user_id]);
            io.to(room(sessionId)).emit('updateFeed');
            return res.status(200).json({ message: 'Upvote removed' });
        } else {
            await pool.execute(`INSERT INTO Interactions (question_id, user_id, interaction_type) VALUES (?, ?, 'Upvote')`, [questionId, user_id]);
            io.to(room(sessionId)).emit('updateFeed');
            return res.status(200).json({ message: 'Upvote added' });
        }
    } catch (error) {
        console.error('❌ Error processing upvote:', error);
        res.status(500).json({ error: 'Failed to process upvote.' });
    }
});



// ==========================================
// API ROUTE: User Registration (WITH AUTO-LOGIN)
// ==========================================
app.post('/api/register', async (req, res) => {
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
app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;
    if (typeof email !== 'string' || typeof password !== 'string' || !email || !password) {
        return res.status(400).json({ error: 'Please enter your email and password.' });
    }

    try {
        // 1. Get the user
        const [rows] = await pool.execute('SELECT * FROM Users WHERE email = ?', [email]);

        if (rows.length === 0) {
            return res.status(401).json({ error: 'User not found.' });
        }

        const user = rows[0];

        // 2. Debug: Check if role actually exists in the DB response
        //console.log("Database user object:", user);

        // 3. Verify Password
        const match = await bcrypt.compare(password, user.password_hash);
        if (!match) {
            return res.status(401).json({ error: 'Invalid password.' });
        }

        // 4. Generate Token (Ensure JWT_SECRET is loaded from .env)
        const token = jwt.sign(
            {
                user_id: user.user_id,
                role: user.role,
                email: user.email,
                name: user.full_name // NEW: Pack the name into the badge!
            },
            process.env.JWT_SECRET, // Make sure this isn't undefined!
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

// 1. Instructor creates a class (SECURE)
app.post('/api/create-class', authenticateToken, async (req, res) => {
    const class_name = cleanText(req.body.class_name, MAX_NAME_LENGTH);
    if (!class_name) return res.status(400).json({ error: `Class name must be 1-${MAX_NAME_LENGTH} characters.` });

    const instructor_id = req.user.user_id; // Take it from the secure token
    const join_code = Math.random().toString(36).substring(2, 8).toUpperCase();

    try {
        await pool.execute(
            'INSERT INTO Classes (class_name, instructor_id, join_code) VALUES (?, ?, ?)',
            [class_name, instructor_id, join_code]
        );
        res.status(201).json({ message: 'Class created!', join_code });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Database error creating class.' });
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
            'INSERT INTO Sessions (class_id, session_name, is_active) VALUES (?, ?, TRUE)',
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
app.post('/api/reset-password', async (req, res) => {
    const { email } = req.body;

    try {
        // 1. Generate a secure, random 64-character token
        const resetToken = crypto.randomBytes(32).toString('hex');

        // 2. Set expiration for 1 hour from now
        const expireDate = new Date(Date.now() + 3600000);

        // 3. Save it to the database
        const [result] = await pool.execute(
            'UPDATE Users SET reset_token = ?, reset_expires = ? WHERE email = ?',
            [resetToken, expireDate, email]
        );

        if (result.affectedRows > 0) {
            // SIMULATED EMAIL - In production, use NodeMailer/Resend here
            console.log('\n=============================================');
            console.log('🚨 SIMULATED PASSWORD RESET EMAIL 🚨');
            console.log(`To: ${email}`);
            console.log(`Link: http://localhost:${PORT}/reset.html?token=${resetToken}`);
            console.log('=============================================\n');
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
app.post('/api/update-password', async (req, res) => {
    const { token, newPassword } = req.body;

    try {
        // 1. Find the user with this token, ensuring it hasn't expired
        const [users] = await pool.execute(
            'SELECT user_id FROM Users WHERE reset_token = ? AND reset_expires > NOW()',
            [token]
        );

        if (users.length === 0) {
            return res.status(400).json({ error: 'Invalid or expired reset token.' });
        }

        // 2. Hash the new password
        const hashedPassword = await bcrypt.hash(newPassword, 10);

        // 3. Update the password and instantly wipe the token so it can't be used again
        await pool.execute(
            'UPDATE Users SET password_hash = ?, reset_token = NULL, reset_expires = NULL WHERE user_id = ?',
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
cron.schedule('* * * * *', async () => {
    console.log(`⏰ Scheduler tick: Checking database at ${new Date().toLocaleTimeString()}`);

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

            // X-RAY LOG: See exactly what the server is comparing
            console.log(`🔍 Inspecting "${session.session_name}": Today=${currentDay} (Needs ${session.recurring_days}), Now=${currentTime} (Needs ${dbTime})`);

            if (isToday && dbTime === currentTime) {
                console.log(`🚀 AUTO-STARTING: ${session.session_name}`);

                await pool.execute('UPDATE Sessions SET is_active = TRUE WHERE session_id = ?', [session.session_id]);

                // THE FIX: Use the global 'io' object directly, and broadcast an auto-start event
                io.emit('sessionAutoStarted', session.class_id);
            }
        }

        // AUTO-END: close active scheduled sessions once today's end_time has passed.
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
        const [schedules] = await pool.execute(`
            SELECT s.session_id, s.session_name, s.class_id, s.is_active,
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


// Start the server and listen on the port defined in our .env file (4000)
const PORT = process.env.PORT; //|| 4000;

server.listen(PORT, () => {
    console.log(`🚀 Server is officially listening on http://localhost:${PORT}`);
});