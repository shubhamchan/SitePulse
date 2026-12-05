/* API client: JWT auth header, consistent errors, authenticated file downloads. */
const TOKEN_KEY = 'site.token';
let memoryToken = null;

export const tokenStore = {
  get() { try { return localStorage.getItem(TOKEN_KEY) || memoryToken; } catch { return memoryToken; } },
  set(t) { memoryToken = t; try { localStorage.setItem(TOKEN_KEY, t); } catch { /* storage unavailable */ } },
  clear() { memoryToken = null; try { localStorage.removeItem(TOKEN_KEY); } catch { /* storage unavailable */ } },
};

let unauthorizedHandler = () => {};
export const onUnauthorized = (fn) => { unauthorizedHandler = fn; };

// How a downloaded Blob is handed to the user (overridable, e.g. for embedded previews)
let saveBlobImpl = async (blob, filename) => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
};
export const setSaveBlob = (fn) => { saveBlobImpl = fn; };

async function request(method, url, body, { raw = false } = {}) {
  const token = tokenStore.get();
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  let res;
  try {
    res = await fetch(`/api${url}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  } catch {
    throw Object.assign(new Error('Cannot reach the server. Check your internet connection.'), { status: 0 });
  }
  if (res.status === 401 && !url.startsWith('/auth/')) unauthorizedHandler();
  if (raw && res.ok) return res;
  if (res.status === 204) return null;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    let message = data && data.error;
    if (!message) {
      // No JSON error from our API: the request never reached it (dev proxy / host returned an error page)
      message = res.status >= 500
        ? 'Cannot reach the Site server. Start the backend (npm run dev in the project folder) and try again.'
        : `Request failed (${res.status})`;
    }
    throw Object.assign(new Error(message), { status: res.status, data: data || {}, code: data && data.code });
  }
  return data;
}

/** Server + database status for the sign-in page. Never throws. */
export async function checkServer() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    return { reachable: true, db: !!data.db, dbError: data.dbError || null };
  } catch {
    return { reachable: false, db: false, dbError: null };
  }
}

export const api = {
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  patch: (url, body) => request('PATCH', url, body),
  put: (url, body) => request('PUT', url, body),
  del: (url) => request('DELETE', url),
};

async function saveResponse(res, fallback) {
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  const name = m ? decodeURIComponent(m[1]) : fallback;
  await saveBlobImpl(blob, name);
  return name;
}

/** Download a stored report by its report id (Reports page). */
export async function downloadReportFile(reportId, fileName) {
  const res = await request('GET', `/reports/file/${reportId}`, undefined, { raw: true });
  return saveResponse(res, fileName || `Site_report_${reportId}.pptx`);
}

/** Download the report of a completed conversation (generated once if missing). */
export async function downloadReport(conversationId) {
  const res = await request('GET', `/reports/${conversationId}`, undefined, { raw: true });
  return saveResponse(res, `Site_report_${conversationId}.pptx`);
}

/** Download any file from the API (e.g. a dashboard PowerPoint export). */
export async function downloadFile(url, fallback) {
  const res = await request('GET', url, undefined, { raw: true });
  return saveResponse(res, fallback);
}
