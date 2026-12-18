(() => {
  const modal = document.getElementById('regModal');
  const regForm = document.getElementById('regForm');
  const statusForm = document.getElementById('statusForm');
  const proofField = document.getElementById('proofField');
  const regResult = document.getElementById('regResult');
  const statusResult = document.getElementById('statusResult');
  const tempBanner = document.getElementById('tempSuccessBanner');
  const heroPaymentId = document.getElementById('heroPaymentId');
  const heroWaBtn = document.getElementById('heroWaBtn');
  const waFloat = document.getElementById('waFloat');
  const tabRegister = document.getElementById('tabRegister');
  const tabStatus = document.getElementById('tabStatus');
  const tabs = modal ? Array.from(modal.querySelectorAll('.modal-tab')) : [];
  if (!modal || !regForm || !statusForm) return;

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
    if (heroWaBtn) heroWaBtn.href = '#';
    if (waFloat) {
      waFloat.hidden = true;
      waFloat.href = '#';
    }
    if (proofField) proofField.hidden = true;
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

  const showTempHeroSuccess = (paymentId, whatsappUrl) => {
    if (!paymentId || !whatsappUrl) return;
    if (tempBanner && heroPaymentId) {
      heroPaymentId.textContent = paymentId;
      if (heroWaBtn) heroWaBtn.href = whatsappUrl;
      tempBanner.hidden = false;
    }
    if (waFloat) {
      waFloat.href = whatsappUrl;
      waFloat.hidden = false;
    }
  };

  const renderResultCard = (container, { tone, badge, title, detail, paymentId, whatsappUrl, actionBtn }) => {
    container.innerHTML = '';
    container.hidden = false;
    container.className = `modal-result tone-${tone}`;

    if (badge) {
      const b = document.createElement('span');
      b.className = `status-badge status-${tone}`;
      b.textContent = badge;
      container.appendChild(b);
    }

    if (title) {
      const h = document.createElement('strong');
      h.className = 'result-title';
      h.textContent = title;
      container.appendChild(h);
    }

    if (detail) {
      const p = document.createElement('p');
      p.className = 'result-detail';
      p.textContent = detail;
      container.appendChild(p);
    }

    if (paymentId) {
      const pidBox = document.createElement('div');
      pidBox.className = 'result-pid';
      const lbl = document.createElement('span');
      lbl.textContent = 'Payment ID';
      const val = document.createElement('code');
      val.textContent = paymentId;
      pidBox.append(lbl, val);
      container.appendChild(pidBox);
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

  // Registration & Duplicate Prevention -> Razorpay Checkout
  regForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = regForm.querySelector('button[type="submit"]');
    const formData = Object.fromEntries(new FormData(regForm));
    btn.disabled = true;
    regResult.hidden = true;

    try {
      const r = await fetch('/api/create-order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      });
      const d = await r.json();

      if (r.status === 409 && d.duplicate) {
        renderResultCard(regResult, {
          tone: 'pending',
          badge: 'Already Registered',
          title: 'Duplicate payment prevented',
          detail: d.message || 'This email already has a verified payment.',
          actionBtn: {
            label: 'Check Payment Status',
            onClick: () => {
              if (statusForm.elements.email) statusForm.elements.email.value = formData.email || '';
              switchTab('status');
            },
          },
        });
        return;
      }

      if (!r.ok) {
        renderResultCard(regResult, {
          tone: 'failed',
          badge: 'Error',
          title: 'Could not start registration',
          detail: d.error || 'Please check your details and try again.',
        });
        return;
      }

      if (d.mode !== 'checkout' || typeof window.Razorpay !== 'function') {
        location.href = d.paymentLinkUrl || 'https://rzp.io/rzp/8pKfC5IY';
        return;
      }

      const rzp = new window.Razorpay({
        key: d.keyId,
        amount: d.amount,
        currency: d.currency,
        name: 'Velvora Solutions',
        description: 'AI POWER UP 2027 Workshop',
        order_id: d.orderId,
        prefill: { name: d.username, email: d.email },
        theme: { color: '#1668cc' },
        handler: async (resp) => {
          renderResultCard(regResult, {
            tone: 'pending',
            badge: 'Verifying',
            title: 'Verifying payment signature…',
            detail: 'Confirming your payment securely with the backend.',
          });
          try {
            const vr = await fetch('/api/verify-payment', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                razorpay_order_id: resp.razorpay_order_id,
                razorpay_payment_id: resp.razorpay_payment_id,
                razorpay_signature: resp.razorpay_signature,
                email: d.email,
                username: d.username,
              }),
            });
            const vd = await vr.json();
            if (!vr.ok) throw Error(vd.error || 'Signature verification failed.');
            renderResultCard(regResult, {
              tone: 'paid',
              badge: 'Payment Verified',
              title: 'Payment Successful!',
              detail: 'Your registration for AI POWER UP 2027 is confirmed. Save your Payment ID and join the WhatsApp group below.',
              paymentId: vd.paymentId,
              whatsappUrl: vd.whatsappUrl,
            });
            showTempHeroSuccess(vd.paymentId, vd.whatsappUrl);
          } catch (err) {
            renderResultCard(regResult, {
              tone: 'failed',
              badge: 'Verification Failed',
              title: 'Could not verify payment',
              detail: err.message || 'Please check your payment status or try verifying on /success.html.',
            });
          }
        },
        modal: {
          ondismiss: () => {
            renderResultCard(regResult, {
              tone: 'pending',
              badge: 'Payment Pending',
              title: 'Checkout closed before completion',
              detail: 'Your registration is saved as pending. Complete payment to unlock the WhatsApp group link.',
            });
          },
        },
      });

      rzp.on('payment.failed', (resp) => {
        renderResultCard(regResult, {
          tone: 'failed',
          badge: 'Payment Unsuccessful',
          title: 'Payment failed',
          detail: resp?.error?.description || 'Your payment could not be completed. Please try again.',
        });
      });

      rzp.open();
    } catch {
      renderResultCard(regResult, {
        tone: 'failed',
        badge: 'Network Error',
        title: 'Connection failed',
        detail: 'Could not reach the server. Please try again.',
      });
    } finally {
      btn.disabled = false;
    }
  });

  // Already Registered? Check Payment Status (backend DB + strict authorization)
  statusForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = statusForm.querySelector('button[type="submit"]');
    const email = String(statusForm.elements.email.value || '').trim();
    const paymentId = String(statusForm.elements.paymentId?.value || '').trim();
    if (!email) return;

    btn.disabled = true;
    statusResult.hidden = true;

    try {
      const r = await fetch('/api/check-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, paymentId }),
      });
      const d = await r.json();

      if (r.status === 401 && d.requiresProof) {
        if (proofField) {
          proofField.hidden = false;
          const proofInput = proofField.querySelector('input');
          if (proofInput) proofInput.focus();
        }
        renderResultCard(statusResult, {
          tone: 'pending',
          badge: 'Authorization Required',
          title: 'Confirm your payment receipt',
          detail: d.message || 'Enter your Razorpay Payment ID above to verify ownership.',
        });
        return;
      }

      if (!r.ok) throw Error(d.error || 'Could not check status.');

      if (!d.found || d.status === 'not_found') {
        renderResultCard(statusResult, {
          tone: 'pending',
          badge: 'Not Found',
          title: 'No registration found',
          detail: 'We could not find a registration for that email address.',
          actionBtn: {
            label: 'Register Now',
            onClick: () => switchTab('register'),
          },
        });
        return;
      }

      if (d.status === 'paid' && d.verified && d.whatsappUrl) {
        renderResultCard(statusResult, {
          tone: 'paid',
          badge: 'Payment Verified',
          title: 'Registration Confirmed',
          detail: 'Your ₹199 workshop payment is verified. Join the WhatsApp group below.',
          paymentId: d.paymentId,
          whatsappUrl: d.whatsappUrl,
        });
        showTempHeroSuccess(d.paymentId, d.whatsappUrl);
        return;
      }

      if (d.status === 'pending') {
        renderResultCard(statusResult, {
          tone: 'pending',
          badge: 'Payment Pending',
          title: 'Payment not completed yet',
          detail: 'Your registration was created, but payment is still pending. Complete payment to unlock WhatsApp group access.',
          actionBtn: {
            label: 'Complete Payment (₹199)',
            onClick: () => {
              if (regForm.elements.email) regForm.elements.email.value = email;
              switchTab('register');
            },
          },
        });
        return;
      }

      renderResultCard(statusResult, {
        tone: 'failed',
        badge: d.status === 'refunded' ? 'Refunded' : 'Payment Unsuccessful',
        title: d.status === 'refunded' ? 'Payment was refunded' : 'Payment unsuccessful',
        detail:
          d.status === 'refunded'
            ? 'This registration was refunded and no longer has group access.'
            : 'The payment attempt was unsuccessful. Please try registering again.',
        actionBtn: {
          label: 'Register & Pay Again',
          onClick: () => switchTab('register'),
        },
      });
    } catch (err) {
      renderResultCard(statusResult, {
        tone: 'failed',
        badge: 'Error',
        title: 'Status check failed',
        detail: err.message || 'Please try again.',
      });
    } finally {
      btn.disabled = false;
    }
  });

  // Handle Razorpay Payment Link redirect callback strictly via backend HMAC signature verification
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
          showTempHeroSuccess(d.paymentId, d.whatsappUrl);
          openModal('register');
          renderResultCard(regResult, {
            tone: 'paid',
            badge: 'Payment Verified',
            title: 'Payment Successful!',
            detail: 'Your registration for AI POWER UP 2027 is confirmed.',
            paymentId: d.paymentId,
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
