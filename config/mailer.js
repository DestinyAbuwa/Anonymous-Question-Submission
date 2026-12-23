// config/mailer.js
// Sends transactional email (password reset links) over SMTP via Nodemailer.
// Works with any SMTP provider: Resend, SendGrid, Mailgun, Postmark, Gmail app passwords, etc.
//
// Without SMTP settings:
//   - development: the email is printed to the console instead (so you can click the link)
//   - production:  nothing is sent and a warning is logged (reset tokens never go to logs)

const nodemailer = require('nodemailer');
require('dotenv').config({ quiet: true });

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const { SMTP_HOST, SMTP_USER, SMTP_PASS } = process.env;
const SMTP_PORT = Number(process.env.SMTP_PORT) || 587;
const MAIL_FROM = process.env.MAIL_FROM || 'ClassQ&A <no-reply@localhost>';

const transporter = SMTP_HOST
    ? nodemailer.createTransport({
        host: SMTP_HOST,
        port: SMTP_PORT,
        secure: SMTP_PORT === 465, // 465 = TLS from the start; 587/25 upgrade with STARTTLS
        requireTLS: SMTP_PORT !== 465 && IS_PRODUCTION, // Never send credentials in plain text in production
        auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined
    })
    : null;

if (!transporter) {
    console.warn(IS_PRODUCTION
        ? '⚠️  SMTP_HOST is not set: password reset emails will NOT be sent.'
        : 'ℹ️  SMTP_HOST is not set: password reset emails will be printed to the console.');
}

async function sendPasswordResetEmail(to, link) {
    const subject = 'Reset your ClassQ&A password';
    const text = [
        'Someone (hopefully you) asked to reset the password for your ClassQ&A account.',
        '',
        `Reset it here (the link expires in 1 hour): ${link}`,
        '',
        "If you didn't ask for this, you can ignore this email; your password won't change."
    ].join('\n');

    if (!transporter) {
        if (IS_PRODUCTION) {
            console.warn('⚠️  Password reset requested but SMTP is not configured; no email sent.');
        } else {
            console.log(`\n===== PASSWORD RESET EMAIL (dev, not sent) =====\nTo: ${to}\nLink: ${link}\n================================================\n`);
        }
        return;
    }

    await transporter.sendMail({ from: MAIL_FROM, to, subject, text });
}

module.exports = { sendPasswordResetEmail };
