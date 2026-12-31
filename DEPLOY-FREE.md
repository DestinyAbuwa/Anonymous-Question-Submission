# Put ClassQ&A online for free (for testing)

This guide gets ClassQ&A running at a public link like `https://classqa.onrender.com` that anyone can open, including on a phone. It costs nothing and neither service asks for a credit card. Plan on about 30 minutes.

You'll use two services:

| Service | What it does for you | Free plan |
| --- | --- | --- |
| **[Render](https://render.com)** | Runs the app (`server.js`). It copies your code from GitHub and updates the site whenever you push to `main`. | 1 small web service |
| **[TiDB Cloud](https://tidbcloud.com)** | Hosts the database. TiDB is MySQL-compatible: the app talks to it exactly like the MySQL on your laptop. | "Starter": about 5 GB, far more than a class needs |

> Free tiers change. These were checked in December 2026. If a page looks different from what's described here, look for the closest matching button.

---

## Before you start

1. **Merge your pull request into `main`** on GitHub. Render deploys the `main` branch, so your latest work has to be there.
2. Have a GitHub account. You'll use it to sign in to Render.

---

## Step 1: Create the database (TiDB Cloud)

1. Go to **https://tidbcloud.com** and sign up. "Continue with GitHub" or Google is quickest.
2. Create a cluster/instance and pick the **Starter** (free) plan.
   - **Region:** pick one in the same part of the world as your Render app. For the US, choose **AWS · N. Virginia (us-east-1)** or **Oregon (us-west-2)**.
   - Give it any name, e.g. `classqa`.
3. When it's ready, click **Connect**.
   - Choose **Public** endpoint.
   - Click **Generate Password**, then **copy the password now**. It's shown only once.
4. Write down these values from the Connect screen:

   | Connect screen shows | You'll use it as |
   | --- | --- |
   | HOST, e.g. `gateway01.us-east-1.prod.aws.tidbcloud.com` | `DB_HOST` |
   | PORT, usually `4000` | `DB_PORT` |
   | USERNAME, e.g. `3xYzAbc.root` (the part before the dot matters) | `DB_USER` |
   | PASSWORD | `DB_PASSWORD` |
   | DATABASE: `test` | `DB_NAME` |

   You don't need to create any tables. The app creates them itself the first time it starts.

---

## Step 2: Create two secrets on your computer

In the VS Code terminal, inside the project folder, run this **twice** and save both outputs:

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

- The first output is your **`JWT_SECRET`**. It signs everyone's login. Never share it.
- The second output is your **`INSTRUCTOR_SIGNUP_CODE`**. Give it only to people who should be able to sign up as instructors, like your professor. You can make this one easier to type instead, e.g. `cs101-spring-instructors`, as long as it's at least 12 characters.

---

## Step 3: Put the app on Render

1. Go to **https://render.com** and **sign up with GitHub**.
2. Click **New → Web Service**. Connect your GitHub account if asked, then pick the **Anonymous-Question-Submission** repository.
3. Fill in the form:

   | Field | Value |
   | --- | --- |
   | Name | `classqa` (this becomes `classqa.onrender.com`; pick another if taken) |
   | Branch | `main` |
   | Region | the one closest to the TiDB region you picked |
   | Runtime / Language | Node |
   | Build Command | `npm ci` |
   | Start Command | `npm run start:hosted` |
   | Instance Type | **Free** |

4. Under **Environment Variables**, look for **Add from .env**. Paste this block into it, replacing every `<...>` with your values. If there's no such option, add the variables one per row instead.

   ```
   NODE_ENV=production
   TRUST_PROXY=1
   TZ=America/Chicago
   JWT_SECRET=<first secret from Step 2>
   INSTRUCTOR_SIGNUP_CODE=<second secret from Step 2>
   DB_HOST=<HOST from TiDB>
   DB_PORT=4000
   DB_USER=<USERNAME from TiDB>
   DB_PASSWORD=<PASSWORD from TiDB>
   DB_NAME=test
   DB_SSL=true
   ```

   - **`TZ`** is the timezone your class schedules are in. Use `America/New_York`, `America/Denver` or `America/Los_Angeles` if that fits better.
   - **Don't** add `PORT`. Render sets it for you.
   - **Don't** add the `SMTP_*` email settings. See "Free-tier limits" below.

5. Open **Advanced** and set **Health Check Path** to `/healthz`.
6. Click **Create Web Service**. Render builds the app, which takes a few minutes, and shows the log as it goes. You're looking for these lines:

   ```
   ✅ Created the app's tables in "test".
   ✅ MySQL Database Successfully Connected!
   ```

7. When it says **Live**, copy your URL from the top of the page, e.g. `https://classqa.onrender.com`. Then:
   - Go to **Environment** and add `APP_URL=https://classqa.onrender.com`, using your exact URL and no trailing slash.
   - Click **Save, rebuild, and deploy**. The QR codes and join links will now point to the right address.

---

## Step 4: Check that it works

1. Open `https://<your-app>.onrender.com/healthz`. You should see `"database":"up"`.
2. Open your app's URL, go to **Sign Up → Instructor**, and enter your `INSTRUCTOR_SIGNUP_CODE`.
3. Create a class. Then open **Share / QR** and scan the code with your phone. You should land on the sign-up page and join the class automatically after signing up as a student.
4. Start a live session, ask a question from your phone, and watch it appear on the instructor screen.

Then send your professor the link, plus the instructor code if they should sign up as an instructor.

From now on, **every push to `main` redeploys the site automatically**. The database keeps its data, and any new tables or columns are added on startup.

---

## Free-tier limits to know

- **The app falls asleep.** After about 15 minutes with no visitors, Render pauses it. The next visit takes 30–60 seconds while it wakes up, then it's fast again.
  - **Tip:** open the link yourself a minute or two before class starts.
- **Scheduled sessions can't start on their own while the app is asleep.** Press **Start Live** on the class page instead. Ending a session by hand always works.
- **Password-reset emails won't send.** Render's free plan blocks the ports email uses. "Forgot Password?" will say a link was sent, but none arrives. For testing, just remember your passwords. This works again on a paid Render plan.
- **TiDB pauses when idle too.** The first request after a long quiet period can take a few extra seconds.

---

## If something goes wrong

Look at the **Logs** tab on Render first. The app prints a clear ❌ line when something's wrong.

| What you see | What it means / fix |
| --- | --- |
| `❌ Database setup failed` in the log, and the deploy fails | A `DB_*` value is wrong. Re-copy HOST, USERNAME and PASSWORD from TiDB's **Connect** screen (you can generate a new password there). Make sure `DB_SSL=true` and `DB_PORT=4000`. |
| `/healthz` shows `503` or `"database":"down"` | Same as above: the app runs but can't reach the database. |
| `JWT_SECRET` error, app won't start | `JWT_SECRET` is missing or too short. Paste the long secret from Step 2. |
| Instructor sign-up says the code is wrong | It must match `INSTRUCTOR_SIGNUP_CODE` exactly, including capitals. |
| Times look a few hours off | Set `TZ` to your timezone (Step 3.4) and redeploy. |
| Join links or QR codes point to the wrong address | Set `APP_URL` to your Render URL (Step 3.7). |
| The page takes ~1 minute to load | The free app was asleep. That's normal (see above). |

---

## Later: going past testing

When the class depends on it every day, upgrade so scheduled sessions run on time and reset emails work:

- **Render:** a paid instance (about $7/month) never sleeps and can send email. Then add the `SMTP_*` variables from `.env.example`.
- **Database:** TiDB's free plan is usually enough for a class. Alternatively, move to Railway (app + MySQL together, about $5/month); see the README.
