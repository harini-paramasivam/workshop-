(async () => {
  const f = document.getElementById('f');
  const msg = document.getElementById('msg');
  if (!f || !msg) return;

  const params = new URLSearchParams(location.search);
  const pid = params.get('razorpay_payment_id') || params.get('payment_id') || '';
  if (pid && f.elements.id) {
    f.elements.id.value = pid;
  }

  // If Razorpay Payment Link redirected with signed callback params, verify automatically
  if (
    params.get('razorpay_payment_id') &&
    params.get('razorpay_payment_link_id') &&
    params.get('razorpay_payment_link_status') === 'paid' &&
    params.get('razorpay_signature')
  ) {
    msg.textContent = 'Verifying your payment…';
    try {
      const r = await fetch('/api/verify-callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          razorpay_payment_id: params.get('razorpay_payment_id'),
          razorpay_payment_link_id: params.get('razorpay_payment_link_id'),
          razorpay_payment_link_reference_id: params.get('razorpay_payment_link_reference_id') || '',
          razorpay_payment_link_status: params.get('razorpay_payment_link_status'),
          razorpay_signature: params.get('razorpay_signature'),
        }),
      });
      if (r.ok) {
        location.href = '/confirmed';
        return;
      }
      const d = await r.json().catch(() => ({}));
      msg.textContent = r.status === 503
        ? 'Payment ID detected. Enter your email below to access the WhatsApp group.'
        : (d.error || 'Please verify using your payment ID and email below.');
    } catch {
      msg.textContent = 'Enter your email below to complete verification.';
    }
  }

  f.onsubmit = async (e) => {
    e.preventDefault();
    const b = f.querySelector('button');
    b.disabled = true;
    msg.textContent = 'Checking…';
    try {
      const r = await fetch('/api/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(f))),
      });
      const d = await r.json();
      if (!r.ok) throw Error(d.error);
      location.href = '/confirmed';
    } catch (x) {
      msg.textContent = x.message || 'Could not connect. Please try again.';
      b.disabled = false;
    }
  };
})();
