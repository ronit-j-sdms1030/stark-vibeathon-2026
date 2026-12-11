export type AccountUser = { id: string; name: string; email: string; role: string };
export async function accountRequest<T>(path: string, body?: Record<string, string>): Promise<T> {
  const response = await fetch('/api/auth/' + path, {
    method: body ? 'POST' : 'GET', credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data;
  try { data = await response.json(); }
  catch { throw new Error('Account service is unavailable. Restart the local server and try again.'); }
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : data.error?.message || 'Something went wrong. Please try again.');
  return data as T;
}
