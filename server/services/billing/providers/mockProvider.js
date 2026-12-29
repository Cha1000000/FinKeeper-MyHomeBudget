const crypto = require('crypto');

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function createMockProvider() {
    return {
        name: 'mock',
        isSandbox: true,

        async createPayment({ amountRub, description, returnUrl, publicBaseUrl, metadata }) {
            const externalPaymentId = `mock_${crypto.randomUUID().replace(/-/g, '')}`;
            const base = (publicBaseUrl || '').replace(/\/+$/, '');
            const confirmationUrl = `${base}/api/billing/mock-checkout/${encodeURIComponent(externalPaymentId)}`;
            return {
                externalPaymentId,
                status: 'pending',
                confirmationUrl,
                raw: {
                    provider: 'mock',
                    amountRub,
                    description,
                    returnUrl: returnUrl || null,
                    metadata: metadata || {},
                },
            };
        },

        async getPayment(externalPaymentId, currentRow) {
            return {
                externalPaymentId,
                status: currentRow?.status || 'pending',
                paid: currentRow?.status === 'succeeded',
                raw: {
                    provider: 'mock',
                    status: currentRow?.status || 'pending',
                },
            };
        },
    };
}

function renderMockCheckoutHtml({ externalPaymentId, planTitle, amountRub, status, returnUrl }) {
    const isFinal = status === 'succeeded' || status === 'canceled';
    const safeReturnUrl = typeof returnUrl === 'string' && /^https?:\/\//i.test(returnUrl) ? returnUrl : '';
    const formattedAmount = Number(amountRub).toLocaleString('ru-RU');

    const statusBlock = status === 'succeeded'
        ? `<div class="status ok">Оплата прошла успешно! Подписка <b>Семейный PRO</b> активирована.</div>`
        : status === 'canceled'
            ? `<div class="status cancel">Оплата отменена. Деньги не списаны.</div>`
            : '';

    const actionsBlock = isFinal
        ? (safeReturnUrl
            ? `<a class="btn primary" href="${escapeHtml(safeReturnUrl)}">Вернуться в FinKeeper24</a>`
            : `<p class="hint">Вы можете закрыть эту вкладку и вернуться в приложение FinKeeper24 — статус подписки обновится автоматически.</p>`)
        : `
            <form method="POST" action="/api/billing/mock-checkout/${encodeURIComponent(externalPaymentId)}/complete" class="actions">
                <button type="submit" name="action" value="succeed" class="btn primary">Оплатить ${escapeHtml(formattedAmount)} ₽ (СБП / Карта)</button>
                <button type="submit" name="action" value="cancel" class="btn secondary">Отменить оплату</button>
            </form>
        `;

    return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>FinKeeper24 — Тестовая оплата (Sandbox)</title>
<style>
  body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: linear-gradient(135deg, #064e3b 0%, #0f172a 100%); color: #f8fafc; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
  .card { width: 100%; max-width: 420px; background: rgba(15, 23, 42, 0.88); border: 1px solid rgba(52, 211, 153, 0.28); border-radius: 24px; padding: 28px; box-shadow: 0 24px 60px rgba(0,0,0,0.45); }
  .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: rgba(245, 158, 11, 0.18); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.35); margin-bottom: 14px; }
  h1 { margin: 0 0 8px; font-size: 22px; }
  .sub { margin: 0 0 20px; color: #94a3b8; font-size: 14px; }
  .summary { background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.08); border-radius: 16px; padding: 16px; margin-bottom: 20px; }
  .row { display: flex; justify-content: space-between; align-items: center; font-size: 14px; margin-bottom: 8px; }
  .row:last-child { margin-bottom: 0; font-size: 18px; font-weight: 800; color: #34d399; padding-top: 8px; border-top: 1px solid rgba(255,255,255,0.08); }
  .actions { display: flex; flex-direction: column; gap: 10px; }
  .btn { display: block; width: 100%; text-align: center; box-sizing: border-box; border: 0; border-radius: 14px; padding: 14px 18px; font-size: 15px; font-weight: 700; cursor: pointer; text-decoration: none; }
  .btn.primary { background: linear-gradient(135deg, #10b981, #059669); color: #ffffff; }
  .btn.secondary { background: rgba(255,255,255,0.08); color: #cbd5e1; border: 1px solid rgba(255,255,255,0.12); }
  .status { border-radius: 14px; padding: 14px; font-size: 14px; margin-bottom: 16px; }
  .status.ok { background: rgba(16, 185, 129, 0.18); border: 1px solid rgba(16, 185, 129, 0.4); color: #a7f3d0; }
  .status.cancel { background: rgba(244, 63, 94, 0.16); border: 1px solid rgba(244, 63, 94, 0.35); color: #fecdd3; }
  .hint { margin: 0; font-size: 13px; color: #94a3b8; text-align: center; line-height: 1.5; }
</style>
</head>
<body>
  <div class="card">
    <div class="badge">SANDBOX · ТЕСТОВЫЙ РЕЖИМ</div>
    <h1>FinKeeper24 Семейный PRO</h1>
    <p class="sub">Имитация платёжной страницы (реальные средства не списываются)</p>
    <div class="summary">
      <div class="row"><span>Тариф</span><span>${escapeHtml(planTitle)}</span></div>
      <div class="row"><span>Способ</span><span>СБП / Банковская карта</span></div>
      <div class="row"><span>К оплате</span><span>${escapeHtml(formattedAmount)} ₽</span></div>
    </div>
    ${statusBlock}
    ${actionsBlock}
  </div>
</body>
</html>`;
}

module.exports = {
    createMockProvider,
    renderMockCheckoutHtml,
};
