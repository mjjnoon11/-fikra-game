// اتصال بالخادم مع كلمة المرور (إن وُجدت).

export class AuthError extends Error {}

let password = null;
try { password = localStorage.getItem('office:password'); } catch { /* ignore */ }

export function getPassword() { return password; }
export function setPassword(p) {
  password = p;
  try { localStorage.setItem('office:password', p); } catch { /* ignore */ }
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const res = await fetch(path, {
    method,
    signal,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(password ? { 'X-App-Password': password } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (res.status === 401) throw new AuthError(data?.error || 'غير مصرّح');
  if (!res.ok) throw new Error(data?.error || `خطأ من الخادم (${res.status})`);
  return data;
}
