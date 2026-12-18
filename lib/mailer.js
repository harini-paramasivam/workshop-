const tls = require('tls');

const readSmtpReply = (socket) =>
  new Promise((resolve, reject) => {
    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/).filter(Boolean);
      const last = lines[lines.length - 1];
      if (last && /^\d{3} /.test(last)) {
        cleanup();
        resolve({ code: Number(last.slice(0, 3)), text: buf });
      }
    };
    const onErr = (err) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      socket.off('data', onData);
      socket.off('error', onErr);
    };
    socket.on('data', onData);
    socket.on('error', onErr);
  });

const sendViaSmtp = async ({ to, subject, text, html }) => {
  const host = process.env.SMTP_HOST || 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  const from = process.env.EMAIL_FROM || user;
  if (!user || !pass) throw new Error('SMTP credentials missing');

  const socket = tls.connect({ host, port, servername: host });
  const cmd = async (line, expectedCode) => {
    if (line !== null) socket.write(line + '\r\n');
    const res = await readSmtpReply(socket);
    if (expectedCode && res.code !== expectedCode) {
      throw new Error(`SMTP error ${res.code}: ${res.text}`);
    }
    return res;
  };

  try {
    await cmd(null, 220);
    await cmd(`EHLO velvora-workshop`, 250);
    await cmd('AUTH LOGIN', 334);
    await cmd(Buffer.from(user).toString('base64'), 334);
    await cmd(Buffer.from(pass).toString('base64'), 235);
    await cmd(`MAIL FROM:<${from}>`, 250);
    await cmd(`RCPT TO:<${to}>`, 250);
    await cmd('DATA', 354);

    const boundary = 'bnd_' + Date.now().toString(36);
    const msg = [
      `From: Velvora Solutions <${from}>`,
      `To: <${to}>`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      text,
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      html,
      `--${boundary}--`,
      '.',
    ].join('\r\n');

    await cmd(msg, 250);
    await cmd('QUIT', 221);
  } finally {
    socket.destroy();
  }
};

const sendOtpEmail = async ({ to, otp }) => {
  const subject = 'Your AI POWER UP 2027 Verification Code';
  const text = `Your verification OTP is ${otp}. It is valid for 5 minutes. Do not share this code with anyone.`;
  const html = `
    <div style="font-family:Manrope,Arial,sans-serif;max-width:480px;margin:auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px">
      <h2 style="margin:0 0 12px;color:#111827">AI POWER UP 2027 – Verification Code</h2>
      <p style="margin:0 0 16px;color:#4b5563">Use the one-time password below to check your registration and payment status:</p>
      <div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:14px 20px;background:#eef4fd;color:#1668cc;border-radius:8px;text-align:center;margin-bottom:16px">${otp}</div>
      <p style="margin:0;color:#6b7280;font-size:13px">This code expires in 5 minutes. If you did not request this, you can safely ignore this email.</p>
    </div>
  `;

  if (process.env.RESEND_API_KEY) {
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

  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    await sendViaSmtp({ to, subject, text, html });
    return { provider: 'smtp' };
  }

  throw new Error('EMAIL_NOT_CONFIGURED');
};

const isEmailConfigured = () =>
  Boolean(process.env.RESEND_API_KEY || (process.env.SMTP_USER && process.env.SMTP_PASS));

module.exports = { sendOtpEmail, isEmailConfigured };
