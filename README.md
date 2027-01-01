# ClassQ&A

[![CI](https://github.com/DestinyAbuwa/Anonymous-Question-Submission/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/DestinyAbuwa/Anonymous-Question-Submission/actions/workflows/ci.yml)

An Anonymous Question Submission platform to improve classroom engagement between student and instructor

Node.js (Express 5 + Socket.io) serves both the API and the static frontend in `public/`, backed by MySQL 8.

**Want it online for free to test with a class?** Follow [DEPLOY-FREE.md](DEPLOY-FREE.md): a step-by-step guide for Render + TiDB Cloud, no credit card and no hosting experience needed.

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

In development, reset-password emails are printed to the server console (leave `SMTP_HOST` empty), and anyone can sign up as an instructor unless `INSTRUCTOR_SIGNUP_CODE` is set.

### Upgrading an existing database

Databases created with an older `schema.sql` are missing some columns. Add them, without touching any data, with:

```bash
npm run db:migrate          # safe to re-run; only adds what's missing. Restart the server afterwards.
```

Until then the server warns at startup and falls back to the old behavior: a password reset won't log out other sessions, and every meeting of a recurring schedule shares one session (all weeks' questions in one CSV).

`npm run db:setup` does whichever is needed: it creates the tables in an empty database, or migrates an existing one, and never drops anything. `npm run start:hosted` runs it before starting the server, so a hosted app with that start command sets up and upgrades its own database on every deploy.

## Running with Docker

Requires only Docker (with Compose); no Node.js or MySQL install.

```bash
docker compose up --build   # then open http://localhost:4000
docker compose logs -f app  # server output, including password-reset links
docker compose down         # stop; data is kept in a volume
docker compose down -v      # stop and DELETE all data
```

This starts the app and its own MySQL 8 database, and creates or upgrades the tables on every start. Stop `npm run dev` first, since both use port 4000. The app is reachable only from your computer, and MySQL only from the app.

It works without a `.env`. If you have one, only `JWT_SECRET`, `INSTRUCTOR_SIGNUP_CODE` and `TZ` are used from it; your `DB_*` settings are ignored.

The Compose file is for local use. For production, run the image on its own, which defaults to `NODE_ENV=production`, and pass it the [variables below](#environment-variables) for a hosted database:

```bash
docker build -t classqa .
docker run -p 4000:4000 --env-file .env.production classqa   # no quotes around values in this file
```

## Tests

```bash
npm test
```

Each file in `test/` starts its own copy of the real server against MySQL, so files run in parallel, or one at a time with e.g. `node --test test/auth.test.js`:

| File | Covers |
| --- | --- |
| `smoke.test.js` | Main flows end to end: pages, schedules, moderation, class management, polls, password reset |
| `auth.test.js` | Sign-up, instructor invite code, login and their rate limits |
| `jwt.test.js` | Missing, expired, forged and tampered tokens |
| `access.test.js` | Members of one class can't read or change another |
| `upvotes.test.js` | One upvote per student, including simultaneous clicks |
| `csv.test.js` | CSV quoting, formula protection, anonymity |
| `sockets.test.js` | Live events reach only their own session's room, and stop when a student is removed or leaves |

The suite uses `DB_NAME`, or `TEST_DB_NAME` if set (recommended: a separate database initialized with `npm run db:init`). Test accounts are named `zz_test_*`; they and everything they create are deleted afterwards, and nothing else is touched. The session scheduler is off in test servers. Shared helpers are in `test-support/`. Socket tests need Node 22+ and are skipped on older versions.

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
| `INSTRUCTOR_SIGNUP_CODE` | 12+ character code you give teaching staff (instructor sign-up is disabled without it) |
| `APP_URL` | Your public URL, e.g. `https://classqa.example.com` (used in reset emails) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | From your email provider (any SMTP service, e.g. Resend or SendGrid) |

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

Railway builds from the `Dockerfile` automatically, which creates or upgrades the tables on every deploy, so step 4 is optional. A start command set in the service's settings takes precedence.

## Deploy on Render

Beginner walkthrough: [DEPLOY-FREE.md](DEPLOY-FREE.md). Render has no managed MySQL, so use an external MySQL-compatible provider (e.g. TiDB Cloud Starter, which is free, or a Railway MySQL database over its public URL). Aiven's free MySQL plan was retired in December 2026.

1. **New → Web Service** from the GitHub repo. Build command: `npm ci`. Start command: `npm run start:hosted` (creates or migrates the tables, then starts the server). Health Check Path: `/healthz`.
2. Add the environment variables from the table above, with `DB_SSL=true`.
3. If the provider uses a private CA certificate, add it as a **Secret File** named `ca.pem` and set `DB_SSL_CA_PATH=/etc/secrets/ca.pem`. TiDB Cloud's certificate is publicly trusted, so it needs neither.

> Render's free tier sleeps after ~15 minutes without traffic. While asleep, the scheduler can't auto-start or auto-end sessions, so use a paid instance if you rely on scheduled sessions. Free web services also block outbound SMTP ports, so password-reset emails only send on a paid instance.

## After deploying

- `https://<your-domain>/healthz` returns `200` with `"database":"up"`. A `503` means the app is running but can't reach MySQL: check the `DB_*` values and `DB_SSL` in the logs.
- The startup log prints `Scheduler timezone: ...`. Confirm it matches `TZ`.
- Run **one** instance. Rate limits and live-session sockets are kept in memory, so they aren't shared across replicas.
- Question timestamps are stored in UTC. The CSV export's "Submitted At (UTC)" column is in UTC.
- Use "Forgot Password?" with your own account to confirm a reset email arrives and its link opens on `APP_URL`. The startup log warns if SMTP, `APP_URL` or `INSTRUCTOR_SIGNUP_CODE` is missing.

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
- [x] Past Sessions list (one session per class meeting, each exportable)
- [x] Live Polls (results hidden until you vote; one changeable vote per student)
- [x] Question moderation: instructors remove questions; students delete their own
- [x] Answered section, and a "You asked this" label only the author sees
- [x] Join link + QR code, new join code, student roster, leave class
- [x] Edit and delete recurring schedules
- [ ] Hidden Profanity Dashboard to monitor flagged users.
