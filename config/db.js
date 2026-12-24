// config/db.js

// ==========================================
// 1. IMPORTING REQUIRED TOOLS
// ==========================================

// 'mysql2/promise' allows us to use modern async/await syntax instead of older, messy callbacks.
// This will make writing our actual SQL queries much cleaner later on.
const mysql = require('mysql2/promise');

// 'dotenv' finds our hidden .env file, reads the secret passwords inside, 
// and temporarily loads them into the server's memory (process.env) so they are kept safe.
require('dotenv').config();


// ==========================================
// 2. CREATING THE CONNECTION POOL
// ==========================================

// A "pool" creates a set of reusable connections rather than opening and closing a new one every time.
// This prevents the server from crashing if multiple students submit questions at the exact same second.
// Host, port, credentials, SSL and timezone settings live in config/connection.js.
const { connectionOptions } = require('./connection');

const pool = mysql.createPool({
    ...connectionOptions(),

    // Pool Management Rules:
    waitForConnections: true, // If all connections are busy, make new requests wait in line instead of failing
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT) || 10, // Max open connections (many hosted plans cap this)
    queueLimit: 0,            // How many requests can wait in line? (0 means unlimited)
    enableKeepAlive: true     // Stops cloud load balancers from silently dropping idle connections
});

// Make MySQL's own clock (NOW(), CURRENT_TIMESTAMP defaults) UTC for every pooled connection
pool.pool.on('connection', (connection) => {
    connection.query("SET time_zone = '+00:00'");
});


// ==========================================
// 3. TESTING THE CONNECTION ON STARTUP
// ==========================================

// Try a few times with increasing delays: on Railway/Render the database may still be waking up
// when the app boots. The server keeps running either way; requests return a clean 500/503
// until the database is reachable, and the pool reconnects automatically.
async function checkConnection(attempt = 1, maxAttempts = 5) {
    try {
        const connection = await pool.getConnection();
        connection.release();
        console.log('✅ MySQL Database Successfully Connected!');
        return true;
    } catch (err) {
        console.error(`❌ Database connection failed (attempt ${attempt}/${maxAttempts}): ${err.code || ''} ${err.message}`);
        if (attempt >= maxAttempts) {
            console.error('❌ Giving up on the startup check. Verify DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME and DB_SSL. ' +
                'The server stays up and /healthz reports 503 until the database is reachable.');
            return false;
        }
        const delayMs = Math.min(2000 * 2 ** (attempt - 1), 15000);
        await new Promise(resolve => setTimeout(resolve, delayMs));
        return checkConnection(attempt + 1, maxAttempts);
    }
}
pool.ready = checkConnection();


// ==========================================
// 4. EXPORT THE ENGINE
// ==========================================

// This packages up our entire setup so we can easily import it into our main server file.
module.exports = pool;
