const nodemailer = require('nodemailer');

const WORKSHOP_NAME = 'AI POWER UP 2027';
const DEFAULT_ADMIN_EMAIL = 'velvorasolutions25@gmail.com';

const escapeHtml = (val) =>
  String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const formatIstDateTime = (isoStr) => {
  const dt = isoStr ? new Date(isoStr) : new Date();
  if (Number.isNaN(dt.getTime())) return String(isoStr || '');
  return (
    dt.toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }) + ' IST'
  );
};

const isSmtpConfigured = () => Boolean(process.env.SMTP_USER && process.env.SMTP_PASS);
const isEmailConfigured = () => Boolean(process.env.RESEND_API_KEY || isSmtpConfigured());

const createSmtpTransporter = () => {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const secure = process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!user || !pass) throw new Error('EMAIL_NOT_CONFIGURED');

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    ...(process.env.SMTP_ALLOW_SELF_SIGNED === 'true' ? { tls: { rejectUnauthorized: false } } : {}),
  });
};

const sendEmail = async ({ to, subject, text, html, requireSmtp = false }) => {
  if (isSmtpConfigured()) {
    const transporter = createSmtpTransporter();
    const fromAddr = process.env.EMAIL_FROM || `Velvora Solutions <${process.env.SMTP_USER}>`;
    await transporter.sendMail({ from: fromAddr, to, subject, text, html });
    return { provider: 'smtp' };
  }

  if (!requireSmtp && process.env.RESEND_API_KEY) {
    const from = process.env.EMAIL_FROM || 'Velvora Solutions <onboarding@resend.dev>';
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw new Error(`Resend API error ${r.status}: ${detail}`);
    }
    return { provider: 'resend' };
  }

  throw new Error('EMAIL_NOT_CONFIGURED');
};

const sendOtpEmail = async ({ to, otp }) => {
  const subject = 'Your AI POWER UP 2027 Verification Code';
  const text = `Your verification OTP is ${otp}. It is valid for 5 minutes. Do not share this code with anyone.`;
  const html = `
    <div style="font-family:Manrope,Arial,sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px">
      <h2 style="margin:0 0 12px;color:#111827">AI POWER UP 2027 – Verification Code</h2>
      <p style="margin:0 0 16px;color:#4b5563">Use the one-time password below to check your registration and payment status:</p>
      <div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:14px 20px;background:#eef4fd;color:#1668cc;border-radius:8px;text-align:center;margin-bottom:16px">${escapeHtml(otp)}</div>
      <p style="margin:0;color:#6b7280;font-size:13px">This code expires in 5 minutes. If you did not request this, you can safely ignore this email.</p>
    </div>
  `;
  return sendEmail({ to, subject, text, html });
};

const sendAdminRegistrationEmail = async ({
  registrationId,
  username,
  email,
  contact,
  workshopName = WORKSHOP_NAME,
  registeredAt,
  status = 'Pending Payment',
}) => {
  const adminTo = process.env.ADMIN_NOTIFICATION_EMAIL || DEFAULT_ADMIN_EMAIL;
  const formattedTime = formatIstDateTime(registeredAt);
  const subject = 'New Workshop Registration – AI POWER UP 2027';

  const text = [
    'New Workshop Registration Received',
    '',
    `Registration ID: ${registrationId}`,
    `Full Name: ${username}`,
    `Email Address: ${email}`,
    `Phone Number: ${contact}`,
    `Workshop Name: ${workshopName}`,
    `Registration Date and Time: ${formattedTime}`,
    `Registration Status: ${status}`,
  ].join('\n');

  const html = `
    <div style="font-family:Manrope,Arial,sans-serif;max-width:560px;margin:auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff">
      <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:#eff6ff;color:#1d4ed8;font-size:12px;font-weight:700;margin-bottom:10px">NEW WORKSHOP REGISTRATION</div>
      <h2 style="margin:0 0 14px;color:#0f172a;font-size:20px">${escapeHtml(workshopName)}</h2>
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        <tr><td style="padding:8px 0;color:#64748b;width:180px">Registration ID</td><td style="padding:8px 0;font-weight:700;color:#0f172a">${escapeHtml(registrationId)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Full Name</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(username)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Email Address</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(email)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Phone Number</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(contact)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Workshop Name</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(workshopName)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Registration Date &amp; Time</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(formattedTime)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Registration Status</td><td style="padding:8px 0;font-weight:700;color:#b45309;border-top:1px solid #f1f5f9">${escapeHtml(status)}</td></tr>
      </table>
    </div>
  `;

  return sendEmail({ to: adminTo, subject, text, html, requireSmtp: true });
};

const sendStudentRegistrationEmail = async ({
  registrationId,
  username,
  email,
  contact,
  workshopName = WORKSHOP_NAME,
  registeredAt,
  status = 'Pending Payment',
}) => {
  const formattedTime = formatIstDateTime(registeredAt);
  const subject = `Registration Confirmed – ${workshopName} | Velvora Solutions`;

  const text = [
    `Hi ${username},`,
    '',
    `Your registration for ${workshopName} has been recorded successfully.`,
    '',
    `Registration ID: ${registrationId}`,
    `Student Name: ${username}`,
    `Registered Email: ${email}`,
    `Phone Number: ${contact}`,
    `Workshop Name: ${workshopName}`,
    `Registration Date and Time: ${formattedTime}`,
    `Registration Status: ${status}`,
    '',
    'Thank you,',
    'Velvora Solutions',
  ].join('\n');

  const html = `
    <div style="font-family:Manrope,Arial,sans-serif;max-width:560px;margin:auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;background:#ffffff">
      <div style="display:inline-block;padding:4px 10px;border-radius:999px;background:#ecfdf5;color:#15803d;font-size:12px;font-weight:700;margin-bottom:10px">REGISTRATION CONFIRMATION</div>
      <h2 style="margin:0 0 8px;color:#0f172a;font-size:20px">Thank you for registering, ${escapeHtml(username)}!</h2>
      <p style="margin:0 0 16px;color:#475569;font-size:14px">Your registration details for <strong>${escapeHtml(workshopName)}</strong> by Velvora Solutions have been saved. Please keep your Registration ID for reference.</p>
      <table style="width:100%;border-collapse:collapse;font-size:14px">
        <tr><td style="padding:8px 0;color:#64748b;width:180px">Registration ID</td><td style="padding:8px 0;font-weight:700;color:#0f172a">${escapeHtml(registrationId)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Student Name</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(username)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Registered Email</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(email)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Phone Number</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(contact)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Workshop Name</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(workshopName)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Registration Date &amp; Time</td><td style="padding:8px 0;font-weight:600;color:#0f172a;border-top:1px solid #f1f5f9">${escapeHtml(formattedTime)}</td></tr>
        <tr><td style="padding:8px 0;color:#64748b;border-top:1px solid #f1f5f9">Registration Status</td><td style="padding:8px 0;font-weight:700;color:#b45309;border-top:1px solid #f1f5f9">${escapeHtml(status)}</td></tr>
      </table>
      <p style="margin:16px 0 0;color:#64748b;font-size:12px">Velvora Solutions &bull; velvorasolutions.com</p>
    </div>
  `;

  return sendEmail({ to: email, subject, text, html, requireSmtp: true });
};

module.exports = {
  sendOtpEmail,
  sendAdminRegistrationEmail,
  sendStudentRegistrationEmail,
  isEmailConfigured,
  isSmtpConfigured,
};
