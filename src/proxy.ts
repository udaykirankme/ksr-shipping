import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { jwtVerify } from 'jose';
import { isAdminHostname } from '@/lib/admin-host';

const jwtSecret = new TextEncoder().encode(process.env.JWT_SECRET || 'secret');

async function isValidToken(token: string): Promise<boolean> {
  try {
    await jwtVerify(token, jwtSecret);
    return true;
  } catch {
    return false;
  }
}

function withNoIndex(response: NextResponse): NextResponse {
  response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  return response;
}

function redirectClearingInvalidToken(
  targetPath: string,
  request: NextRequest,
  hasToken: boolean,
  noIndex = false
): NextResponse {
  const response = NextResponse.redirect(new URL(targetPath, request.url));
  if (hasToken) {
    response.cookies.delete('auth_token');
  }
  return noIndex ? withNoIndex(response) : response;
}

function rewriteToPath(targetPath: string, request: NextRequest): NextResponse {
  const rewriteUrl = new URL(targetPath, request.url);
  rewriteUrl.search = request.nextUrl.search;
  return NextResponse.rewrite(rewriteUrl);
}

function normalizePathname(pathname: string): string {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    // Keep original pathname if percent-encoding is malformed
  }
  const collapsed = decoded.replace(/\/{2,}/g, '/');
  return collapsed.length > 1 ? collapsed.replace(/\/+$/, '') || '/' : collapsed;
}

const VALID_ADMIN_DASHBOARD_PATH_RE =
  /^\/admin\/dashboard(?:\/(?:alerts|documents|messages|notifications)(?:\/[^/]+)?|\/(?:quotations|shipments)(?:\/(?:new|[^/]+))?|\/reports(?:\/(?:customers(?:\/[^/]+)?|financials(?:\/[^/]+)?|carriers|exports))?|\/settings)?$/;

async function handleAdminSubdomain(request: NextRequest): Promise<NextResponse> {
  const rawPath = request.nextUrl.pathname;
  const pathname = normalizePathname(rawPath);
  const { search } = request.nextUrl;

  if (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/_next/') ||
    pathname === '/health'
  ) {
    return NextResponse.next();
  }

  if (pathname === '/admin/not-found') {
    return withNoIndex(
      rawPath === '/admin/not-found' ? NextResponse.next() : rewriteToPath('/admin/not-found', request)
    );
  }

  const token = request.cookies.get('auth_token')?.value;

  if (pathname === '/robots.txt') {
    return withNoIndex(
      new NextResponse('User-agent: *\nDisallow: /\n', {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    );
  }

  if (pathname === '/track') {
    return NextResponse.redirect(`https://www.ksrshipping.com/track${search}`, 307);
  }

  if (pathname === '/admin') {
    return withNoIndex(NextResponse.redirect(new URL('/', request.url)));
  }

  if (pathname === '/') {
    if (token && (await isValidToken(token))) {
      return withNoIndex(rewriteToPath('/admin/dashboard', request));
    }
    return redirectClearingInvalidToken('/login', request, Boolean(token), true);
  }

  if (pathname === '/login') {
    if (token && (await isValidToken(token))) {
      return withNoIndex(NextResponse.redirect(new URL('/', request.url)));
    }
    const response = rewriteToPath('/admin/login', request);
    if (token) {
      response.cookies.delete('auth_token');
    }
    return withNoIndex(response);
  }

  if (pathname === '/admin/login') {
    if (token && (await isValidToken(token))) {
      return withNoIndex(NextResponse.redirect(new URL('/', request.url)));
    }
    const response = rawPath === '/admin/login' ? NextResponse.next() : rewriteToPath('/admin/login', request);
    if (token) {
      response.cookies.delete('auth_token');
    }
    return withNoIndex(response);
  }

  if (pathname === '/admin/dashboard' || pathname.startsWith('/admin/dashboard/')) {
    if (!token || !(await isValidToken(token))) {
      return redirectClearingInvalidToken('/login', request, Boolean(token), true);
    }
    if (!VALID_ADMIN_DASHBOARD_PATH_RE.test(pathname)) {
      return withNoIndex(rewriteToPath('/admin/not-found', request));
    }
    if (rawPath !== pathname) {
      return withNoIndex(rewriteToPath(pathname, request));
    }
    return withNoIndex(NextResponse.next());
  }

  return withNoIndex(rewriteToPath('/admin/not-found', request));
}

export default async function middleware(request: NextRequest) {
  const hostHeader = request.headers.get('x-forwarded-host') || request.headers.get('host');
  if (isAdminHostname(hostHeader)) {
    return handleAdminSubdomain(request);
  }

  const pathname = normalizePathname(request.nextUrl.pathname);
  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    return rewriteToPath('/__not_found__', request);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!api(?:/|$)|_next/|health$|sw\\.js$|manifest\\.webmanifest$|.*\\.(?:ico|png|jpg|jpeg|svg|webp|avif|gif|css|js|map|woff2?|ttf|otf|eot)$).*)',
  ],
};
