export class ApiError extends Error {
    constructor(message, status, code) { super(message); this.name = 'ApiError'; this.status = status; this.code = code; }
}
export async function api(path, { method = 'GET', data, body, signal, headers = {} } = {}) { const response = await fetch('/api/v2' + path, { method, credentials: 'same-origin', signal, headers: { ...(data !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, ...(data !== undefined ? { body: JSON.stringify(data) } : body ? { body } : {}) }); const raw = await response.text(); let result; try {
    result = raw ? JSON.parse(raw) : {};
}
catch {
    result = {};
} if (!response.ok) {
    const message = typeof result.error === 'string' ? result.error : result.error?.message || result.message || `The request could not finish (${response.status}).`;
    if (response.status === 401 && !path.startsWith('/auth/'))
        document.dispatchEvent(new Event('v2-signed-out'));
    throw new ApiError(message, response.status, result.code || result.error?.code);
} return result; }
export const shopApi = (shop, tail, options) => api(`/shops/${encodeURIComponent(shop.id)}${tail ? '/' + tail : ''}`, options);
export async function uploadAsset(shop, file) { const form = new FormData(); form.set('file', file); form.set('origin', 'seller_upload'); const r = await shopApi(shop, 'assets', { method: 'POST', body: form }); return r.asset; }
