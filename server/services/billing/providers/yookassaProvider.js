const YOOKASSA_API_BASE = 'https://api.yookassa.ru/v3';

function createYooKassaError(message, code, statusCode = 502) {
    const err = new Error(message);
    err.code = code;
    err.statusCode = statusCode;
    return err;
}

function createYooKassaProvider({ shopId, secretKey, fetchImpl = fetch }) {
    const normalizedShopId = String(shopId || '').trim();
    const normalizedSecret = String(secretKey || '').trim();

    if (!normalizedShopId || !normalizedSecret) {
        throw createYooKassaError(
            'YOOKASSA_SHOP_ID и YOOKASSA_SECRET_KEY обязательны для BILLING_PROVIDER=yookassa',
            'YOOKASSA_NOT_CONFIGURED',
            500
        );
    }

    const authHeader = `Basic ${Buffer.from(`${normalizedShopId}:${normalizedSecret}`).toString('base64')}`;
    const isSandbox = normalizedSecret.startsWith('test_');

    return {
        name: 'yookassa',
        isSandbox,

        async createPayment({ amountRub, description, returnUrl, idempotenceKey, metadata }) {
            const payload = {
                amount: {
                    value: Number(amountRub).toFixed(2),
                    currency: 'RUB',
                },
                capture: true,
                confirmation: {
                    type: 'redirect',
                    return_url: returnUrl,
                },
                description: String(description || 'FinKeeper24 Семейный PRO').slice(0, 128),
                metadata: metadata || {},
            };

            const response = await fetchImpl(`${YOOKASSA_API_BASE}/payments`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: authHeader,
                    'Idempotence-Key': String(idempotenceKey),
                },
                body: JSON.stringify(payload),
            });

            const data = await response.json().catch(() => null);
            if (!response.ok || !data?.id || !data?.confirmation?.confirmation_url) {
                throw createYooKassaError(
                    data?.description || 'ЮKassa вернула ошибку при создании платежа',
                    'YOOKASSA_CREATE_FAILED',
                    502
                );
            }

            return {
                externalPaymentId: data.id,
                status: data.status || 'pending',
                confirmationUrl: data.confirmation.confirmation_url,
                raw: data,
            };
        },

        async getPayment(externalPaymentId) {
            const response = await fetchImpl(
                `${YOOKASSA_API_BASE}/payments/${encodeURIComponent(String(externalPaymentId))}`,
                {
                    method: 'GET',
                    headers: {
                        Authorization: authHeader,
                    },
                }
            );

            const data = await response.json().catch(() => null);
            if (!response.ok || !data?.id) {
                throw createYooKassaError(
                    data?.description || 'Не удалось проверить статус платежа в ЮKassa',
                    'YOOKASSA_FETCH_FAILED',
                    502
                );
            }

            return {
                externalPaymentId: data.id,
                status: data.status || 'pending',
                paid: Boolean(data.paid),
                raw: data,
            };
        },
    };
}

module.exports = {
    createYooKassaProvider,
};
