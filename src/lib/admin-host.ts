const DEV_ADMIN_HOSTNAMES = new Set(['admin.ksrshipping.com', 'admin.localhost']);

export function extractHostname(hostHeader?: string | null): string {
  if (!hostHeader) return '';
  const firstHost = hostHeader.split(',')[0]?.trim().toLowerCase() ?? '';
  return firstHost.replace(/:\d+$/, '');
}

export function isAdminHostname(hostname?: string | null): boolean {
  const normalized = extractHostname(hostname);
  if (!normalized) return false;
  if (normalized === 'admin.ksrshipping.com') return true;
  return process.env.NODE_ENV !== 'production' && DEV_ADMIN_HOSTNAMES.has(normalized);
}

export function isAdminBrowserHost(): boolean {
  if (typeof window === 'undefined') return false;
  return isAdminHostname(window.location.hostname);
}

export function getAdminOrigin(): string {
  const configured = process.env.NEXT_PUBLIC_ADMIN_URL?.trim().replace(/\/$/, '');
  if (configured) return configured;
  return process.env.NODE_ENV === 'production'
    ? 'https://admin.ksrshipping.com'
    : 'http://admin.localhost:3000';
}

export function resolveAdminNotificationUrl(rawUrl?: string | null): string {
  const origin = getAdminOrigin();
  if (!rawUrl || rawUrl === '/admin' || rawUrl === '/admin/' || rawUrl === '/admin/dashboard') {
    return `${origin}/`;
  }
  if (/^https?:\/\//i.test(rawUrl)) {
    return rawUrl;
  }
  const normalizedPath = rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`;
  return `${origin}${normalizedPath}`;
}

export function getAdminHomePath(): string {
  return isAdminBrowserHost() ? '/' : '/admin/dashboard';
}

export function getAdminLoginPath(): string {
  return isAdminBrowserHost() ? '/login' : '/admin/login';
}
