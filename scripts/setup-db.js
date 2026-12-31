// scripts/setup-db.js
// One command that gets any database ready, safe to run on every deploy:
//   - empty database      -> creates every table from schema.sql
//   - existing database   -> adds whatever is missing (same as npm run db:migrate)
// It never drops or deletes anything. Run with:  npm run db:setup
// Hosts run it automatically through `npm run start:hosted`.

const mysql = require('mysql2/promise');
const { connectionOptions } = require('../config/connection');
const { APP_TABLES, schemaSql } = require('./init-db');
const { migrate } = require('./migrate-db');

async function setup() {
    const options = connectionOptions();
    if (!options.host || !options.user || !options.database) {
        throw new Error('DB_HOST, DB_USER and DB_NAME must be set (in .env or the environment).');
    }

    const connection = await mysql.createConnection({ ...options, multipleStatements: true });
    try {
        await connection.query("SET time_zone = '+00:00'");

        // Compared case-insensitively: Windows/macOS MySQL report table names in lowercase
        const [rows] = await connection.query(
            'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
            [options.database]
        );
        const present = new Set(rows.map(r => String(r.TABLE_NAME).toLowerCase()));
        const found = APP_TABLES.filter(t => present.has(t.toLowerCase()));

        if (found.length === 0) {
            await connection.query(schemaSql({ dropTables: false }));
            console.log(`✅ Created the app's tables in "${options.database}".`);
            return;
        }

        // Users and Sessions are the base tables migrations build on
        if (!present.has('users') || !present.has('sessions')) {
            throw new Error(
                `"${options.database}" has only some of the app's tables (${found.join(', ')}). ` +
                'Nothing was changed. Point DB_NAME at an empty database, or fix this one by hand.'
            );
        }

        const changed = await migrate(connection, options.database);
        console.log(changed === 0
            ? `✅ "${options.database}" is already up to date.`
            : `✅ Updated "${options.database}" (${changed} change${changed === 1 ? '' : 's'}).`);
    } finally {
        await connection.end();
    }
}

module.exports = { setup };

if (require.main === module) {
    setup().catch((err) => {
        console.error(`❌ Database setup failed: ${err.code || ''} ${err.message}`);
        console.error('   Check DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME and DB_SSL / DB_SSL_CA_PATH.');
        process.exitCode = 1;
    });
}
