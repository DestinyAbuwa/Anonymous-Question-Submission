// scripts/init-db.js
// Creates the app's tables in the database named by DB_NAME, using the same connection
// settings as the app (host, port, SSL). Run with:  npm run db:init
//
// schema.sql starts with CREATE DATABASE / USE and DROPs every table. Hosted providers
// usually pick the database name for you and may not allow CREATE DATABASE, so those
// two statements are skipped here. The DROPs would wipe data, so the script refuses to
// run against a database that already has the app's tables unless you pass --force.

const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { connectionOptions } = require('../config/connection');

const APP_TABLES = ['Users', 'Classes', 'Enrollments', 'Sessions', 'Questions', 'Tags', 'Interactions', 'Polls', 'PollOptions', 'PollVotes'];

// schema.sql without CREATE DATABASE / USE. With dropTables:false the DROP statements are
// removed too, so the SQL can only create tables (scripts/setup-db.js uses that).
function schemaSql({ dropTables = true } = {}) {
    let sql = fs.readFileSync(path.join(__dirname, '..', 'schema.sql'), 'utf8')
        .replace(/^\s*CREATE DATABASE[^;]*;/gim, '')
        .replace(/^\s*USE\s+[^;]*;/gim, '');
    if (!dropTables) sql = sql.replace(/^\s*DROP TABLE[^;]*;/gim, '');
    return sql;
}

async function main() {
    const force = process.argv.includes('--force');
    const options = connectionOptions();
    if (!options.host || !options.user || !options.database) {
        throw new Error('DB_HOST, DB_USER and DB_NAME must be set (in .env or the environment).');
    }

    const sql = schemaSql();

    const connection = await mysql.createConnection({ ...options, multipleStatements: true });
    try {
        await connection.query("SET time_zone = '+00:00'");

        const [existing] = await connection.query(
            'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME IN (?)',
            [options.database, APP_TABLES]
        );
        if (existing.length > 0 && !force) {
            console.error(`❌ "${options.database}" already has app tables (${existing.map(r => r.TABLE_NAME).join(', ')}).`);
            console.error('   Nothing was changed. Re-run with --force to DROP them and recreate the schema (ALL DATA IS LOST).');
            process.exitCode = 1;
            return;
        }

        await connection.query(sql);
        console.log(`✅ Schema created in "${options.database}" on ${options.host}:${options.port}.`);
    } finally {
        await connection.end();
    }
}

module.exports = { APP_TABLES, schemaSql };

if (require.main === module) {
    main().catch((err) => {
        console.error(`❌ Database setup failed: ${err.code || ''} ${err.message}`);
        process.exitCode = 1;
    });
}
