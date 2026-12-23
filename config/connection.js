// config/connection.js
// Shared MySQL connection settings, used by the app's pool (config/db.js)
// and the schema setup script (scripts/init-db.js) so both connect the same way.

const fs = require('fs');
require('dotenv').config({ quiet: true });

// ------------------------------------------
// TLS for hosted databases (DB_SSL=true)
// ------------------------------------------
// Certificate verification is always on when SSL is enabled. If your provider uses a
// private CA (Aiven, DigitalOcean, Azure, RDS...), supply it with either:
//   DB_SSL_CA_PATH=/path/to/ca.pem   or   DB_SSL_CA="-----BEGIN CERTIFICATE-----\n..."
// Providers with publicly trusted certificates need neither.
function buildSslOptions() {
    if (String(process.env.DB_SSL).toLowerCase() !== 'true') {
        if (process.env.NODE_ENV === 'production') {
            console.warn('⚠️  DB_SSL is not "true": database traffic is unencrypted. Only acceptable on a private network.');
        }
        return undefined;
    }

    const ssl = { rejectUnauthorized: true, minVersion: 'TLSv1.2' };
    if (process.env.DB_SSL_CA_PATH) {
        // Throws at startup if the file is missing, which is what we want
        ssl.ca = fs.readFileSync(process.env.DB_SSL_CA_PATH, 'utf8');
    } else if (process.env.DB_SSL_CA) {
        ssl.ca = process.env.DB_SSL_CA.replace(/\\n/g, '\n');
    }
    return ssl;
}

function connectionOptions() {
    return {
        host: process.env.DB_HOST,                  // e.g. 'localhost' or your provider's hostname
        port: Number(process.env.DB_PORT) || 3306,  // Hosted providers often use a non-default port
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        ssl: buildSslOptions(),

        // Store and read every DATETIME as UTC. Hosted MySQL and the app server can be in different
        // timezones; pinning both sides to UTC keeps question timestamps ("2m ago") and reset-token
        // expiry correct no matter where either one runs. Pair with: SET time_zone = '+00:00'.
        timezone: 'Z',
        connectTimeout: 10000 // Fail fast (10s) instead of hanging when the database is unreachable
    };
}

module.exports = { connectionOptions };
