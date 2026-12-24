// scripts/migrate-db.js
// Brings an existing database up to date with schema.sql without touching any data:
// adds only the tables, columns and indexes that are missing. Safe to run any number of times.
// Run with:  npm run db:migrate
// (New databases don't need this: `npm run db:init` already creates the current schema.)

const mysql = require('mysql2/promise');
const { connectionOptions } = require('../config/connection');

// Each step runs only if its column/index is missing
const COLUMNS = [
    ['Users', 'password_changed_at', 'ALTER TABLE Users ADD COLUMN password_changed_at DATETIME NULL'],
    ['Sessions', 'schedule_id', 'ALTER TABLE Sessions ADD COLUMN schedule_id INT NULL'],
    ['Sessions', 'started_at', 'ALTER TABLE Sessions ADD COLUMN started_at DATETIME NULL'],
    ['Sessions', 'ends_at', 'ALTER TABLE Sessions ADD COLUMN ends_at DATETIME NULL']
];
// Created only if missing; same definitions as schema.sql (order matters for the foreign keys)
const TABLES = [
    ['Polls', `CREATE TABLE Polls (
        poll_id INT AUTO_INCREMENT PRIMARY KEY,
        session_id INT NOT NULL,
        question VARCHAR(250) NOT NULL,
        is_open BOOLEAN NOT NULL DEFAULT TRUE,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (session_id) REFERENCES Sessions(session_id)
    )`],
    ['PollOptions', `CREATE TABLE PollOptions (
        option_id INT AUTO_INCREMENT PRIMARY KEY,
        poll_id INT NOT NULL,
        label VARCHAR(100) NOT NULL,
        position INT NOT NULL,
        FOREIGN KEY (poll_id) REFERENCES Polls(poll_id)
    )`],
    ['PollVotes', `CREATE TABLE PollVotes (
        vote_id INT AUTO_INCREMENT PRIMARY KEY,
        poll_id INT NOT NULL,
        option_id INT NOT NULL,
        user_id INT NOT NULL,
        FOREIGN KEY (poll_id) REFERENCES Polls(poll_id),
        FOREIGN KEY (option_id) REFERENCES PollOptions(option_id),
        FOREIGN KEY (user_id) REFERENCES Users(user_id),
        UNIQUE(poll_id, user_id)
    )`]
];
const INDEXES = [
    ['Sessions', 'idx_sessions_schedule', 'CREATE INDEX idx_sessions_schedule ON Sessions (schedule_id)'],
    ['Sessions', 'idx_sessions_active_ends', 'CREATE INDEX idx_sessions_active_ends ON Sessions (is_active, ends_at)']
];

// Adds whatever is missing to an existing database. Returns how many changes were made.
async function migrate(connection, database) {
    const [tables] = await connection.query(
        "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN ('Users', 'Sessions')",
        [database]
    );
    if (tables.length < 2) {
        throw new Error(`"${database}" has no app tables yet. Run npm run db:init instead.`);
    }

    let changed = 0;
    for (const [table, column, sql] of COLUMNS) {
        const [rows] = await connection.query(
            'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?',
            [database, table, column]
        );
        if (rows.length === 0) {
            await connection.query(sql);
            console.log(`➕ Added ${table}.${column}`);
            changed++;
        }
    }
    for (const [table, sql] of TABLES) {
        const [rows] = await connection.query(
            'SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?',
            [database, table]
        );
        if (rows.length === 0) {
            await connection.query(sql);
            console.log(`➕ Added table ${table}`);
            changed++;
        }
    }
    for (const [table, index, sql] of INDEXES) {
        const [rows] = await connection.query(
            'SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ?',
            [database, table, index]
        );
        if (rows.length === 0) {
            await connection.query(sql);
            console.log(`➕ Added index ${index}`);
            changed++;
        }
    }

    return changed;
}

async function main() {
    const options = connectionOptions();
    if (!options.host || !options.user || !options.database) {
        throw new Error('DB_HOST, DB_USER and DB_NAME must be set (in .env or the environment).');
    }

    const connection = await mysql.createConnection(options);
    try {
        const changed = await migrate(connection, options.database);
        console.log(changed === 0
            ? `✅ "${options.database}" is already up to date.`
            : `✅ Migrated "${options.database}". Restart the server so it picks up the new columns.`);
    } finally {
        await connection.end();
    }
}

module.exports = { migrate };

if (require.main === module) {
    main().catch((err) => {
        console.error(`❌ Migration failed: ${err.code || ''} ${err.message}`);
        process.exitCode = 1;
    });
}
