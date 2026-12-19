(() => {
  const modal = document.getElementById('regModal');
  const regForm = document.getElementById('regForm');
  const statusForm = document.getElementById('statusForm');
  const statusSubmitBtn = document.getElementById('statusSubmitBtn');
  const regResult = document.getElementById('regResult');
  const statusResult = document.getElementById('statusResult');
  const tempBanner = document.getElementById('tempSuccessBanner');
  const heroPaymentId = document.getElementById('heroPaymentId');
  const heroStudentName = document.getElementById('heroStudentName');
  const heroStudentEmail = document.getElementById('heroStudentEmail');
  const heroWaBtn = document.getElementById('heroWaBtn');
  const waFloat = document.getElementById('waFloat');
  const tabRegister = document.getElementById('tabRegister');
  const tabStatus = document.getElementById('tabStatus');
  const tabs = modal ? Array.from(modal.querySelectorAll('.modal-tab')) : [];
  if (!modal || !regForm || !statusForm) return;

  const INVALID_PAYMENT_MSG =
    "We couldn't find a verified payment associated with this Payment ID. Please check the ID and try again.";
  const UNAVAILABLE_PAYMENT_MSG =
    'Unable to initiate your payment right now. Please try again in a few moments.';
  const REG_NOT_FOUND_MSG =
    'No successful workshop registration was found for this Payment ID. Please complete your ₹199 registration to access the workshop.';

  const STATUS_ICONS = {
    paid: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>',
    pending: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    failed: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v4m0 4h.01"/></svg>',
  };

  const WA_SVG =
    '<svg width="20" height="20" fill="currentColor" aria-hidden="true" viewBox="0 0 24 24"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>';

  const switchTab = (name) => {
    const isReg = name === 'register';
    tabRegister.hidden = !isReg;
    tabStatus.hidden = isReg;
    tabs.forEach((t) => {
      const active = t.dataset.tab === name;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', String(active));
    });
  };

  const resetTemporaryUi = () => {
    if (tempBanner) tempBanner.hidden = true;
    if (heroPaymentId) heroPaymentId.textContent = '';
    if (heroStudentName) heroStudentName.textContent = '';
    if (heroStudentEmail) heroStudentEmail.textContent = '';
    if (heroWaBtn) heroWaBtn.href = '#';
    if (waFloat) {
      waFloat.hidden = true;
      waFloat.href = '#';
    }
    regResult.hidden = true;
    regResult.innerHTML = '';
    statusResult.hidden = true;
    statusResult.innerHTML = '';
    regForm.reset();
    statusForm.reset();
    modal.hidden = true;
    document.body.classList.remove('modal-open');
  };

  const openModal = (tabName = 'register') => {
    if (tabName === 'register' && regResult.hidden) {
      regForm.reset();
    }
    if (tabName === 'status' && statusResult.hidden) {
      statusForm.reset();
    }
    switchTab(tabName);
    modal.hidden = false;
    document.body.classList.add('modal-open');
    const firstInput = (tabName === 'register' ? regForm : statusForm).querySelector('input');
    if (firstInput) setTimeout(() => firstInput.focus(), 40);
  };

  const closeModal = () => {
    modal.hidden = true;
    document.body.classList.remove('modal-open');
  };

  const showTempHeroSuccess = ({ paymentId, username, email, whatsappUrl }) => {
    if (!paymentId || !whatsappUrl) return;
    if (tempBanner && heroPaymentId) {
      heroPaymentId.textContent = paymentId;
      if (heroStudentName) heroStudentName.textContent = username || 'Verified Student';
      if (heroStudentEmail) heroStudentEmail.textContent = email || '';
      if (heroWaBtn) heroWaBtn.href = whatsappUrl;
      tempBanner.hidden = false;
    }
    if (waFloat) {
      waFloat.href = whatsappUrl;
      waFloat.hidden = false;
    }
  };

  const renderResultCard = (
    container,
    {
      tone,
      title,
      detail,
      registrationId,
      username,
      email,
      contact,
      registrationStatus,
      paymentId,
      amountPaid,
      whatsappUrl,
      actionBtn,
    }
  ) => {
    container.innerHTML = '';
    container.hidden = false;
    container.className = `modal-result tone-${tone}`;

    if (title) {
      const head = document.createElement('div');
      head.className = 'result-head';
      const icon = document.createElement('span');
      icon.className = `result-icon status-${tone}`;
      icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = STATUS_ICONS[tone] || STATUS_ICONS.failed;
      const h = document.createElement('strong');
      h.className = 'result-title';
      h.textContent = title;
      head.append(icon, h);
      container.appendChild(head);
    }

    if (detail) {
      const p = document.createElement('p');
      p.className = 'result-detail';
      p.textContent = detail;
      container.appendChild(p);
    }

    if (registrationId || paymentId || username || email || contact || registrationStatus || amountPaid) {
      const grid = document.createElement('div');
      grid.className = 'result-details-grid';
      const rows = [
        registrationId ? ['Registration ID', registrationId] : null,
        username ? ['Full Name', username] : null,
        email ? ['Email Address', email] : null,
        contact ? ['Phone Number', contact] : null,
        registrationStatus ? ['Status', registrationStatus] : null,
        paymentId ? ['Razorpay Payment ID', paymentId] : null,
        amountPaid ? ['Amount Paid', `₹${amountPaid}`] : null,
      ].filter(Boolean);

      rows.forEach(([label, value]) => {
        const item = document.createElement('div');
        item.className = 'result-pid';
        const lbl = document.createElement('span');
        lbl.textContent = label;
        const val = document.createElement(
          label === 'Razorpay Payment ID' || label === 'Registration ID' ? 'code' : 'strong'
        );
        val.textContent = value;
        item.append(lbl, val);
        grid.appendChild(item);
      });
      container.appendChild(grid);
    }

    if (whatsappUrl) {
      const wa = document.createElement('a');
      wa.className = 'btn wa btn-block';
      wa.href = whatsappUrl;
      wa.target = '_blank';
      wa.rel = 'noopener';
      wa.innerHTML = WA_SVG;
      const span = document.createElement('span');
      span.textContent = 'Join WhatsApp Workshop Group';
      wa.appendChild(span);
      container.appendChild(wa);
    }

    if (actionBtn) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-sm';
      btn.textContent = actionBtn.label;
      btn.addEventListener('click', actionBtn.onClick);
      container.appendChild(btn);
    }
  };

  modal.querySelector('.modal-close')?.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) closeModal();
  });
  tabs.forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  document.addEventListener('click', (e) => {
    const regLink = e.target.closest('a[href="https://rzp.io/rzp/8pKfC5IY"]');
    if (regLink && !regLink.closest('.modal-alt-link')) {
      e.preventDefault();
      openModal('register');
      return;
    }
    const statusTrigger = e.target.closest('[data-open-modal="status"]');
    if (statusTrigger) {
      e.preventDefault();
      openModal('status');
    }
  });

  // Registration Form Submission (Full Name + Email + Indian Phone -> Backend DB + Nodemailer SMTP)
  regForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = regForm.querySelector('button[type="submit"]');
    const username = String(regForm.elements.username.value || '').trim().replace(/\s+/g, ' ');
    const email = String(regForm.elements.email.value || '').trim().toLowerCase();
    const contact = String(regForm.elements.contact.value || '').trim();
    regResult.hidden = true;

    if (!username || username.length < 2) {
      renderResultCard(regResult, {
        tone: 'failed',
        title: 'CHECK YOUR DETAILS',
        detail: 'Please enter your full name (minimum 2 characters).',
      });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      renderResultCard(regResult, {
        tone: 'failed',
        title: 'CHECK YOUR DETAILS',
        detail: 'Please enter a valid email address.',
      });
      return;
    }
    if (!/^[6-9]\d{9}$/.test(contact)) {
      renderResultCard(regResult, {
        tone: 'failed',
        title: 'CHECK YOUR DETAILS',
        detail: 'Please enter a valid 10-digit Indian mobile number starting with 6–9.',
      });
      return;
    }

    btn.disabled = true;
    btn.textContent = 'Registering…';

    try {
      const r = await fetch('/api/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, email, contact }),
      });
      const d = await r.json();

      if (r.status === 409 && d.duplicate) {
        renderResultCard(regResult, {
          tone: 'pending',
          title: 'ALREADY REGISTERED',
          detail: d.error || 'This email address is already registered for AI POWER UP 2027.',
          registrationId: d.registrationId || null,
          ...(d.status === 'paid'
            ? {
                actionBtn: {
                  label: 'Check Payment Status',
                  onClick: () => switchTab('status'),
                },
              }
            : {}),
        });
        return;
      }

      if (!r.ok || !d.ok) {
        renderResultCard(regResult, {
          tone: 'failed',
          title: r.status >= 500 ? 'REGISTRATION UNAVAILABLE' : 'CHECK YOUR DETAILS',
          detail: r.status >= 500
            ? 'Unable to complete registration right now. Please try again in a few moments.'
            : (d.error || 'Please check your registration details and try again.'),
        });
        return;
      }

      renderResultCard(regResult, {
        tone: 'paid',
        title: 'REGISTRATION SUCCESSFUL',
        detail: d.emailStatus?.studentSent
          ? 'Your registration for AI POWER UP 2027 is saved and a confirmation email has been sent.'
          : 'Your registration for AI POWER UP 2027 has been saved. Please keep your Registration ID for reference.',
        registrationId: d.registrationId,
        username: d.username,
        email: d.email,
        contact: d.contact,
        registrationStatus: d.registrationStatus || 'Pending Payment',
      });
      regForm.reset();
    } catch {
      renderResultCard(regResult, {
        tone: 'failed',
        title: 'CONNECTION FAILED',
        detail: 'Could not reach the server. Please try again in a few moments.',
      });
    } finally {
      btn.disabled = false;
      btn.textContent = 'Register Now';
    }
  });

  // Check Payment Status using Razorpay Payment ID
  statusForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const paymentId = String(statusForm.elements.paymentId.value || '').trim();
    statusResult.hidden = true;

    if (!/^pay_[A-Za-z0-9]{10,30}$/.test(paymentId)) {
      renderResultCard(statusResult, {
        tone: 'failed',
        title: 'INVALID PAYMENT ID',
        detail: INVALID_PAYMENT_MSG,
      });
      return;
    }

    statusSubmitBtn.disabled = true;
    statusSubmitBtn.textContent = 'Verifying…';

    try {
      const r = await fetch('/api/verify-payment-id', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paymentId }),
      });
      const d = await r.json();

      if (!r.ok || !d.verified || d.status !== 'paid' || !d.whatsappUrl) {
        let title = 'INVALID PAYMENT ID';
        let detail = INVALID_PAYMENT_MSG;
        if (d.errorCode === 'REGISTRATION_NOT_FOUND') {
          title = 'REGISTRATION NOT FOUND';
          detail = REG_NOT_FOUND_MSG;
        } else if (d.errorCode === 'PAYMENT_UNAVAILABLE' || r.status >= 500) {
          title = 'PAYMENT UNAVAILABLE';
          detail = 'Unable to verify your payment right now. Please try again in a few moments.';
        } else if (d.errorCode === 'RATE_LIMITED' || r.status === 429) {
          title = 'TOO MANY ATTEMPTS';
          detail = d.error || 'Too many verification attempts. Please try again in a few moments.';
        }
        renderResultCard(statusResult, {
          tone: 'failed',
          title,
          detail,
        });
        return;
      }

      renderResultCard(statusResult, {
        tone: 'paid',
        title: 'PAYMENT SUCCESSFUL',
        detail: 'Your workshop payment is confirmed. Join the WhatsApp group below.',
        username: d.username,
        email: d.email,
        paymentId: d.paymentId,
        amountPaid: d.amountPaid || 199,
        whatsappUrl: d.whatsappUrl,
      });
      showTempHeroSuccess(d);
    } catch {
      renderResultCard(statusResult, {
        tone: 'failed',
        title: 'PAYMENT UNAVAILABLE',
        detail: 'Unable to verify your payment right now. Please try again in a few moments.',
      });
    } finally {
      statusSubmitBtn.disabled = false;
      statusSubmitBtn.textContent = 'Verify Payment';
    }
  });

  // Handle Razorpay Payment Link redirect callback strictly via backend HMAC + live API verification
  const handleRedirectCallback = async () => {
    const params = new URLSearchParams(location.search);
    if (
      params.get('razorpay_payment_id') &&
      params.get('razorpay_payment_link_id') &&
      params.get('razorpay_payment_link_status') === 'paid' &&
      params.get('razorpay_signature')
    ) {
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
        const d = await r.json();
        history.replaceState(null, '', location.pathname);
        if (r.ok && d.paymentId && d.whatsappUrl) {
          showTempHeroSuccess(d);
          openModal('register');
          renderResultCard(regResult, {
            tone: 'paid',
            title: 'PAYMENT SUCCESSFUL',
            detail: 'Your registration for AI POWER UP 2027 is confirmed.',
            username: d.username,
            email: d.email,
            paymentId: d.paymentId,
            amountPaid: d.amountPaid || 199,
            whatsappUrl: d.whatsappUrl,
          });
        }
      } catch {
        history.replaceState(null, '', location.pathname);
      }
    }
  };

  resetTemporaryUi();
  handleRedirectCallback();
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) resetTemporaryUi();
  });
})();
