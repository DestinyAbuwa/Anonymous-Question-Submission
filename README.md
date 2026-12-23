# ClassQ&A
An Anonymous Question Submission platform to improve classroom engagement between student and instructor

Node.js (Express 5 + Socket.io) serves both the API and the static frontend in `public/`, backed by MySQL 8.

## Local setup

Requires Node.js 20+ and MySQL 8.

```bash
npm install
cp .env.example .env        # then fill in JWT_SECRET and your DB_* values
npm run db:init             # creates the tables in DB_NAME (the database must already exist)
npm run dev                 # or: npm start
```

Open http://localhost:4000. Check http://localhost:4000/healthz: it should return `{"status":"ok","database":"up"}`.

`npm run db:init` refuses to touch a database that already has the app's tables. `npm run db:init -- --force` drops and recreates them, **deleting all data**.

## Environment variables

Every variable is documented in [`.env.example`](.env.example). For production you must set:

| Variable | Production value |
| --- | --- |
| `NODE_ENV` | `production` |
| `JWT_SECRET` | 32+ random characters (the server won't start without it) |
| `TRUST_PROXY` | `1` (Railway and Render run behind a proxy) |
| `TZ` | Timezone instructors schedule in, e.g. `America/Chicago` (hosts default to UTC) |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | From your MySQL provider |
| `DB_SSL` | `true` for any database reached over the public internet |

Leave `PORT` unset (the platform provides it) and leave `CLIENT_ORIGIN` empty unless the frontend is hosted on a different domain.

## Deploy on Railway

1. **New Project → Deploy from GitHub repo**, then add **Database → MySQL** to the same project.
2. In the app service's **Variables**, reference the database's values:
   ```
   DB_HOST=${{MySQL.MYSQLHOST}}
   DB_PORT=${{MySQL.MYSQLPORT}}
   DB_USER=${{MySQL.MYSQLUSER}}
   DB_PASSWORD=${{MySQL.MYSQLPASSWORD}}
   DB_NAME=${{MySQL.MYSQLDATABASE}}
   DB_SSL=false
   ```
   plus `NODE_ENV`, `JWT_SECRET`, `TRUST_PROXY=1` and `TZ`. `DB_SSL=false` is fine here because `MYSQLHOST` is Railway's private network, which never leaves Railway.
3. **Settings → Deploy → Healthcheck Path:** `/healthz`. **Settings → Networking → Generate Domain.**
4. Create the tables once from your machine: put the MySQL service's **public** connection values (MySQL service → Connect → Public Network) in your local `.env` and run `npm run db:init`. Then switch your `.env` back.

Railway runs `npm start` automatically.

## Deploy on Render

Render has no managed MySQL, so use an external provider (e.g. Aiven, or a Railway MySQL database over its public URL).

1. **New → Web Service** from the GitHub repo. Build command: `npm ci`. Start command: `npm start`. Health Check Path: `/healthz`.
2. Add the environment variables from the table above, with `DB_SSL=true`.
3. If the provider gives you a CA certificate (Aiven does), add it as a **Secret File** named `ca.pem` and set `DB_SSL_CA_PATH=/etc/secrets/ca.pem`.
4. Run `npm run db:init` once from your machine with the same `DB_*` values in your local `.env`.

> Render's free tier sleeps after ~15 minutes without traffic. While asleep, the scheduler can't auto-start or auto-end sessions, so use a paid instance if you rely on scheduled sessions.

## After deploying

- `https://<your-domain>/healthz` returns `200` with `"database":"up"`. A `503` means the app is running but can't reach MySQL: check the `DB_*` values and `DB_SSL` in the logs.
- The startup log prints `Scheduler timezone: ...`. Confirm it matches `TZ`.
- Run **one** instance. Rate limits and live-session sockets are kept in memory, so they aren't shared across replicas.
- Question timestamps are stored in UTC. The CSV export's "Submitted At (UTC)" column is in UTC.

## 🚀 Project Roadmap & Features

**Phase 1-3: Core Infrastructure (Completed)**
- [x] Relational Database Schema (Users, Classes, Questions, Upvotes)
- [x] Backend Express Server & REST API
- [x] Custom Profanity & Moderation Filter
- [x] Unified User Authentication (Bcrypt Password Hashing & JWT Sessions)
- [x] Global CSS Variable Architecture (Light/Dark Mode)
- [x] Multi-Page Navigation & Role-Based Dashboards

**Phase 4: The Classroom Engine (Up Next)**
- [x] **Class Creation:** Instructors generate a 6-character `join_code`.
- [x] **Student Enrollment:** Students join classes securely via code.
- [x] **Session Management:** Instructors open/close active Q&A feeds to restrict questions to specific timeframes.

**Phase 5: UI & UX Polish**
- [x] Animated Network Loading Bar
- [x] Skeleton Loaders for empty feed states
- [x] Toast Notifications (Success/Error popups)
- [x] Modern Empty State Illustrations
- [x] CSS Page Transitions

**Phase 6: Advanced Q&A Features**
- [x] Feed Sorting Toggle (Most Upvoted vs. Most Recent)
- [x] Click-to-Filter Tags
- [x] "Answering Live" Glowing Badge for active questions
- [x] Pinned Questions (Instructor feature)
- [x] Real-Time WebSockets (Socket.io)
- [x] Password Reset Flow

**Phase 7: Instructor Power Tools**
- [x] CSV Data Export (Download session analytics)
- [ ] Hidden Profanity Dashboard to monitor flagged users.
