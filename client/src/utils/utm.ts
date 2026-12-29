const UTM_STORAGE_KEY = 'fk_utm_attribution';
const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign'] as const;

export interface UtmAttribution {
    utmSource?: string;
    utmMedium?: string;
    utmCampaign?: string;
}

function sanitizeUtm(value: string | null): string | undefined {
    if (!value) {
        return undefined;
    }
    const clean = value.trim().toLowerCase().slice(0, 64);
    return /^[a-z0-9._-]+$/.test(clean) ? clean : undefined;
}

export function captureUtmFromSearch(search: string): UtmAttribution | null {
    if (!search) {
        return getStoredUtm();
    }

    const params = new URLSearchParams(search);
    const utmSource = sanitizeUtm(params.get('utm_source'));
    const utmMedium = sanitizeUtm(params.get('utm_medium'));
    const utmCampaign = sanitizeUtm(params.get('utm_campaign'));

    if (!utmSource && !utmMedium && !utmCampaign) {
        return getStoredUtm();
    }

    const next: UtmAttribution = {};
    if (utmSource) next.utmSource = utmSource;
    if (utmMedium) next.utmMedium = utmMedium;
    if (utmCampaign) next.utmCampaign = utmCampaign;

    try {
        sessionStorage.setItem(UTM_STORAGE_KEY, JSON.stringify(next));
    } catch {
        // Ignore storage restrictions in private browsing modes
    }
    return next;
}

export function getStoredUtm(): UtmAttribution | null {
    try {
        const raw = sessionStorage.getItem(UTM_STORAGE_KEY);
        if (!raw) {
            return null;
        }
        const parsed = JSON.parse(raw) as UtmAttribution;
        const result: UtmAttribution = {};
        const src = sanitizeUtm(parsed.utmSource ?? null);
        const med = sanitizeUtm(parsed.utmMedium ?? null);
        const cmp = sanitizeUtm(parsed.utmCampaign ?? null);
        if (src) result.utmSource = src;
        if (med) result.utmMedium = med;
        if (cmp) result.utmCampaign = cmp;
        return Object.keys(result).length > 0 ? result : null;
    } catch {
        return null;
    }
}

export function clearStoredUtm(): void {
    try {
        sessionStorage.removeItem(UTM_STORAGE_KEY);
    } catch {
        // Ignore storage restrictions
    }
}

export function stripUtmFromSearch(search: string): string {
    if (!search) {
        return '';
    }
    const params = new URLSearchParams(search);
    let removed = false;
    for (const key of [...UTM_KEYS, 'utm_content', 'utm_term']) {
        if (params.has(key)) {
            params.delete(key);
            removed = true;
        }
    }
    if (!removed) {
        return search;
    }
    const rest = params.toString();
    return rest ? `?${rest}` : '';
}
