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
  const rewriteUrl = request.nextUrl.clone();
  rewriteUrl.pathname = targetPath;
  return NextResponse.rewrite(rewriteUrl);
}

async function handleAdminSubdomain(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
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

  if (pathname === '/admin' || pathname === '/admin/') {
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
    const response = NextResponse.next();
    if (token) {
      response.cookies.delete('auth_token');
    }
    return withNoIndex(response);
  }

  if (pathname === '/admin/dashboard' || pathname.startsWith('/admin/dashboard/')) {
    if (!token || !(await isValidToken(token))) {
      return redirectClearingInvalidToken('/login', request, Boolean(token), true);
    }
    return withNoIndex(NextResponse.next());
  }

  return withNoIndex(
    new NextResponse('Not Found', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  );
}

export default async function middleware(request: NextRequest) {
  const hostHeader = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  if (isAdminHostname(hostHeader)) {
    return handleAdminSubdomain(request);
  }

  const token = request.cookies.get('auth_token')?.value;
  const isDashboard = request.nextUrl.pathname.startsWith('/admin/dashboard');
  const isLogin = request.nextUrl.pathname === '/admin/login';
  const isAdminRoot = request.nextUrl.pathname === '/admin';

  if (isAdminRoot) {
    return NextResponse.redirect(new URL('/admin/dashboard', request.url));
  }

  if (isDashboard) {
    if (!token || !(await isValidToken(token))) {
      return redirectClearingInvalidToken('/admin/login', request, Boolean(token));
    }
  }

  if (isLogin) {
    if (token && (await isValidToken(token))) {
      return NextResponse.redirect(new URL('/admin/dashboard', request.url));
    }

    if (token) {
      const response = NextResponse.next();
      response.cookies.delete('auth_token');
      return response;
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!api(?:/|$)|_next/static|_next/image|health$|sw\\.js$|manifest\\.webmanifest$|.*\\.(?:ico|png|jpg|jpeg|svg|webp|avif|gif|css|js|map|woff2?)$).*)',
  ],
};
