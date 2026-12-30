/**
 * VelvetMic — VIP 24h Pass Checkout, Token Verification & Stats Manager
 * Stores signed pass token in localStorage('velvetmic_vip_token').
 */

export const VIP_TOKEN_KEY = 'velvetmic_vip_token';
const LIFETIME_SECONDS = 3153600000;

function formatCountdown(totalSec) {
  const s = Math.max(0, Math.floor(totalSec));
  const hrs = String(Math.floor(s / 3600)).padStart(2, '0');
  const mins = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const secs = String(s % 60).padStart(2, '0');
  return `${hrs}:${mins}:${secs}`;
}

export class CheckoutManager {
  constructor({ onToast, onPassChange }) {
    this.onToast = onToast || (() => {});
    this.onPassChange = onPassChange || (() => {});

    this.token = localStorage.getItem(VIP_TOKEN_KEY) || '';
    this.passState = {
      valid: false,
      remainingSeconds: 0,
      expiresAt: null,
      exportsCount: 0,
      email: '',
    };
    this.pendingAction = null;
    this.countdownTimerId = null;

    this.els = {
      badge: document.getElementById('vipStatusBadge'),
      badgeLed: document.getElementById('vipBadgeLed'),
      badgeLabel: document.getElementById('vipBadgeLabel'),
      badgeTimer: document.getElementById('vipBadgeTimer'),
      exportVipPill: document.getElementById('exportVipPill'),
      exportVipBtnLabel: document.getElementById('exportVipBtnLabel'),

      checkoutModal: document.getElementById('checkoutModal'),
      checkoutForm: document.getElementById('checkoutForm'),
      checkoutEmail: document.getElementById('checkoutEmail'),
      checkoutSubmitBtn: document.getElementById('checkoutSubmitBtn'),
      activePassBox: document.getElementById('activePassBox'),
      activePassDetails: document.getElementById('activePassDetails'),

      statsModal: document.getElementById('statsModal'),
      openStatsBtn: document.getElementById('openStatsBtn'),
      refreshStatsBtn: document.getElementById('refreshStatsBtn'),
      statTotalPasses: document.getElementById('statTotalPasses'),
      statActivePasses: document.getElementById('statActivePasses'),
      statRevenue: document.getElementById('statRevenue'),
      statVipExports: document.getElementById('statVipExports'),
      statsUpdatedAt: document.getElementById('statsUpdatedAt'),
    };

    this._bindEvents();
  }

  _bindEvents() {
    this.els.badge.addEventListener('click', () => this.openCheckout());
    this.els.openStatsBtn.addEventListener('click', () => this.openStats());
    this.els.refreshStatsBtn.addEventListener('click', () => this.fetchStats());

    this.els.checkoutForm.addEventListener('submit', (e) => {
      e.preventDefault();
      this._handleCheckoutSubmit();
    });

    // Close modal buttons & backdrop click
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => this.closeModal(btn.dataset.closeModal));
    });

    [this.els.checkoutModal, this.els.statsModal].forEach((backdrop) => {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) this.closeModal(backdrop.id);
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        this.closeModal('checkoutModal');
        this.closeModal('statsModal');
      }
    });
  }

  async init() {
    // Auto-claim paid VIP pass after redirect back from Polar.sh / Lemon Squeezy
    const params = new URLSearchParams(window.location.search);
    if (params.get('payment') === 'success') {
      const pendingEmail = localStorage.getItem('velvetmic_pending_vip_email') || '';
      if (pendingEmail) {
        try {
          const claimRes = await fetch(`./api/claim-pass?email=${encodeURIComponent(pendingEmail)}`);
          if (claimRes.ok) {
            const claimed = await claimRes.json();
            if (claimed?.pass_token) {
              this.token = claimed.pass_token;
              localStorage.setItem(VIP_TOKEN_KEY, this.token);
              localStorage.removeItem('velvetmic_pending_vip_email');
              this.passState = {
                valid: true,
                remainingSeconds: Number(claimed.remaining_seconds) || LIFETIME_SECONDS,
                expiresAt: claimed.expires_at || null,
                exportsCount: 0,
                email: pendingEmail,
              };
              this._renderPassUi();
              this.onPassChange(this.passState);
              this.onToast('Payment confirmed! Lifetime Studio VIP Pass unlocked.', 'vip');
              window.history.replaceState({}, '', window.location.pathname);
              this._startCountdownLoop();
              return;
            }
          }
        } catch {
          // fall through
        }
      }
      window.history.replaceState({}, '', window.location.pathname);
    }

    if (this.token) {
      await this.verifyPass();
    } else {
      this._renderPassUi();
    }
    this._startCountdownLoop();
  }

  get isActive() {
    return this.passState.valid && this.passState.remainingSeconds > 0 && Boolean(this.token);
  }

  async verifyPass() {
    if (!this.token) {
      this._setInactive();
      return false;
    }

    let res = null;
    try {
      res = await fetch(`./api/verify-pass?token=${encodeURIComponent(this.token)}`);
    } catch {
      res = null;
    }

    if (res && res.ok) {
      const data = await res.json();
      if (data && data.valid && (data.remaining_seconds ?? 0) > 0) {
        this.passState = {
          valid: true,
          remainingSeconds: Number(data.remaining_seconds) || 0,
          expiresAt: data.expires_at || null,
          exportsCount: Number(data.exports_count) || 0,
          email: data.email || '',
        };
        if (this.passState.email && !this.els.checkoutEmail.value) {
          this.els.checkoutEmail.value = this.passState.email;
        }
        this._renderPassUi();
        this.onPassChange(this.passState);
        return true;
      }
      this._setInactive(true);
      return false;
    }

    if (!res || res.status === 404 || res.status === 405) {
      const rem = this._checkLocalToken(this.token);
      if (rem > 0) {
        this.passState = {
          valid: true,
          remainingSeconds: rem,
          expiresAt: Math.floor(Date.now() / 1000) + rem,
          exportsCount: Number(localStorage.getItem('velvetmic_local_exports') || '0'),
          email: localStorage.getItem('velvetmic_local_email') || '',
        };
        this._renderPassUi();
        this.onPassChange(this.passState);
        return true;
      }
      this._setInactive(true);
      return false;
    }

    this._setInactive();
    return false;
  }

  _checkLocalToken(tok) {
    if (!tok || !tok.startsWith('local_vip_')) return 0;
    const exp = Number(tok.slice('local_vip_'.length));
    if (!Number.isFinite(exp)) return 0;
    return Math.max(0, Math.floor(exp - Date.now() / 1000));
  }

  recordLocalExport() {
    const next = Number(localStorage.getItem('velvetmic_local_exports') || '0') + 1;
    localStorage.setItem('velvetmic_local_exports', String(next));
    this.passState.exportsCount = next;
    this._renderPassUi();
  }

  clearToken() {
    this.token = '';
    localStorage.removeItem(VIP_TOKEN_KEY);
    this._setInactive(false);
  }

  _setInactive(removeToken = false) {
    if (removeToken) {
      this.token = '';
      localStorage.removeItem(VIP_TOKEN_KEY);
    }
    this.passState = {
      valid: false,
      remainingSeconds: 0,
      expiresAt: null,
      exportsCount: 0,
      email: '',
    };
    this._renderPassUi();
    this.onPassChange(this.passState);
  }

  _startCountdownLoop() {
    if (this.countdownTimerId) clearInterval(this.countdownTimerId);
    this.countdownTimerId = window.setInterval(() => {
      if (this.passState.valid && this.passState.remainingSeconds > 0) {
        this.passState.remainingSeconds = Math.max(0, this.passState.remainingSeconds - 1);
        if (this.passState.remainingSeconds === 0) {
          this._setInactive(true);
          this.onToast('Your 24h Studio VIP Pass has expired.', 'info');
        } else {
          this._renderPassUi();
        }
      }
    }, 1000);
  }

  _renderPassUi() {
    const active = this.isActive;
    this.els.badge.classList.toggle('is-active', active);
    this.els.badgeLed.className = active ? 'led led--emerald' : 'led led--amber';

    if (active) {
      this.els.badgeLabel.textContent = 'VIP Active';
      this.els.badgeTimer.textContent = 'LIFETIME';

      this.els.exportVipPill.textContent = 'ACTIVE · LIFETIME';
      this.els.exportVipPill.className = 'price-pill price-pill--free';
      this.els.exportVipBtnLabel.textContent = 'Download 24-Bit Studio Master WAV';

      this.els.activePassBox.classList.remove('hidden');
      this.els.activePassDetails.textContent =
        `Lifetime Access • Exports: ${this.passState.exportsCount}` +
        (this.passState.email ? ` • ${this.passState.email}` : '');
    } else {
      this.els.badgeLabel.textContent = 'VIP Locked';
      this.els.badgeTimer.textContent = '$1.99 Lifetime';

      this.els.exportVipPill.textContent = 'LOCKED · $1.99';
      this.els.exportVipPill.className = 'price-pill price-pill--vip';
      this.els.exportVipBtnLabel.textContent = 'Unlock $1.99 Lifetime & Export 24-Bit WAV';

      this.els.activePassBox.classList.add('hidden');
    }
  }

  openCheckout(pendingAction = null) {
    this.pendingAction = pendingAction;
    this.els.checkoutModal.hidden = false;
    requestAnimationFrame(() => {
      this.els.checkoutModal.classList.add('is-open');
      if (!this.isActive) {
        this.els.checkoutEmail.focus();
      }
    });
  }

  async openStats() {
    this.els.statsModal.hidden = false;
    requestAnimationFrame(() => this.els.statsModal.classList.add('is-open'));
    await this.fetchStats();
  }

  closeModal(id) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.remove('is-open');
    window.setTimeout(() => {
      if (!el.classList.contains('is-open')) el.hidden = true;
    }, 200);
    if (id === 'checkoutModal') {
      this.pendingAction = null;
    }
  }

  async _handleCheckoutSubmit() {
    const email = this.els.checkoutEmail.value.trim();
    if (!email) {
      this.onToast('Please enter an email address for your pass receipt.', 'error');
      return;
    }

    const btn = this.els.checkoutSubmitBtn;
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="btn-spinner"></span><span>Activating Lifetime VIP&hellip;</span>';

    try {
      let res = null;
      try {
        res = await fetch('./api/checkout', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            mode: 'auto',
            return_url: window.location.origin + window.location.pathname,
          }),
        });
      } catch {
        res = null;
      }

      let data;
      if (!res || res.status === 404 || res.status === 405) {
        const exp = Math.floor(Date.now() / 1000) + LIFETIME_SECONDS;
        data = { pass_token: `local_vip_${exp}`, expires_at: exp, remaining_seconds: LIFETIME_SECONDS };
        localStorage.setItem('velvetmic_local_passes', String(Number(localStorage.getItem('velvetmic_local_passes') || '0') + 1));
        localStorage.setItem('velvetmic_local_email', email);
      } else {
        data = await res.json().catch(() => ({}));
        if (res.ok && data.checkout_url) {
          localStorage.setItem('velvetmic_pending_vip_email', email);
          window.location.href = data.checkout_url;
          return;
        }
        if (!res.ok || !data.pass_token) {
          throw new Error(data.message || data.error || `Checkout failed (${res.status})`);
        }
      }

      this.token = data.pass_token;
      localStorage.setItem(VIP_TOKEN_KEY, this.token);

      this.passState = {
        valid: true,
        remainingSeconds: Number(data.remaining_seconds) || LIFETIME_SECONDS,
        expiresAt: data.expires_at || null,
        exportsCount: 0,
        email,
      };
      this._renderPassUi();
      this.onPassChange(this.passState);

      this.onToast('Lifetime VIP Pass unlocked! Unlimited 24-bit studio masters forever.', 'vip');

      const nextAction = this.pendingAction;
      this.closeModal('checkoutModal');

      if (typeof nextAction === 'function') {
        window.setTimeout(() => nextAction(), 180);
      }
    } catch (err) {
      this.onToast(err.message || 'Could not complete sandbox checkout.', 'error');
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  }

  async fetchStats() {
    try {
      let res = null;
      try {
        res = await fetch('./api/stats');
      } catch {
        res = null;
      }
      let data;
      if (!res || res.status === 404 || res.status === 405) {
        const p = Number(localStorage.getItem('velvetmic_local_passes') || (this.isActive ? '1' : '0'));
        const e = Number(localStorage.getItem('velvetmic_local_exports') || '0');
        data = { total_passes: p, active_passes: this.isActive ? 1 : 0, revenue_usd: p * 1.99, total_vip_exports: e };
      } else {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        data = await res.json();
      }

      this.els.statTotalPasses.textContent = String(data.total_passes ?? 0);
      this.els.statActivePasses.textContent = String(data.active_passes ?? 0);
      const rev = Number(data.revenue_usd ?? 0);
      this.els.statRevenue.textContent = `$${rev.toFixed(2)}`;
      this.els.statVipExports.textContent = String(data.total_vip_exports ?? 0);
      this.els.statsUpdatedAt.textContent = `Updated ${new Date().toLocaleTimeString()}`;
    } catch (err) {
      this.onToast(`Failed to load stats: ${err.message}`, 'error');
    }
  }
}
