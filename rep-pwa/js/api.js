const API_BASE = '/api';

const Api = {
  token: localStorage.getItem('rep_token') || null,
  setToken(t) { this.token = t; if (t) localStorage.setItem('rep_token', t); else localStorage.removeItem('rep_token'); },
  async request(method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const hadToken = !!this.token;
    let res;
    try {
      res = await fetch(API_BASE + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch (err) {
      // A real network-level failure (no connection) — surface a clear Arabic message
      // instead of a cryptic "Failed to fetch" (this app is online-only, see README).
      throw new Error('لا يوجد اتصال بالإنترنت — تحقق من اتصالك وحاول مجدداً');
    }
    if (res.status === 401 && hadToken) {
      this.setToken(null);
      showLogin();
      throw new Error('انتهت الجلسة، يرجى تسجيل الدخول مجدداً');
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'حدث خطأ غير متوقع');
    return data;
  },
  get(path) { return this.request('GET', path); },
  post(path, body) { return this.request('POST', path, body); },
  put(path, body) { return this.request('PUT', path, body); },
};

function money(n) { return (Number(n) || 0).toFixed(2) + ' ر.س'; }
function escapeHtml(str) { const d = document.createElement('div'); d.textContent = str == null ? '' : String(str); return d.innerHTML; }
function fmtDateTime(d) { return new Date(d).toLocaleString('ar-SA-u-nu-latn', { dateStyle: 'short', timeStyle: 'short' }); }
