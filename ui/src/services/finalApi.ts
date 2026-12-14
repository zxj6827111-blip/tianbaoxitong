const base = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:3000').replace(/\/$/, '') + '/api/final';

export async function finalApi<T>(path: string, method = 'GET', payload?: unknown, pdf = false): Promise<T> {
  const body = payload instanceof FormData ? payload : JSON.stringify(payload);
  const res = await fetch(base + path, {
    method, body, cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + localStorage.getItem('auth_token'),
      ...(typeof body === 'string' ? { 'Content-Type': 'application/json' } : {})
    }
  });
  if (res.status === 401) {
    localStorage.removeItem('auth_token');
    localStorage.removeItem('user');
    window.location.assign('/login');
  }
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    throw new Error(res.status === 501 ? '本环境未启用决算填报。'
      : res.status === 413 ? '文件或本次补录内容过大，请核对。'
      : (error.message || '操作失败，请重试。'));
  }
  if (pdf && !res.headers.get('Content-Type')?.startsWith('application/pdf')) throw new Error('未收到有效 PDF。');
  return pdf ? await res.blob() as T : await res.json();
}
