import { NextResponse } from 'next/server';
import { business } from '@/lib/config';

const ADMIN_NOT_FOUND_HTML = `<!DOCTYPE html>
<html lang="en-IN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>404 - Page Not Found | ${business.name} Admin</title>
  <link rel="icon" href="/favicon.ico" />
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: linear-gradient(135deg, #FFF7F0 0%, #FFF3E8 50%, #FFE8D6 100%);
      color: #1A1A1A;
      -webkit-font-smoothing: antialiased;
    }
    .card {
      width: 100%;
      max-width: 28rem;
      background: rgba(255, 255, 255, 0.78);
      backdrop-filter: blur(20px);
      -webkit-backdrop-filter: blur(20px);
      border: 1px solid rgba(255, 255, 255, 0.5);
      border-radius: 1.5rem;
      box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.14);
      padding: 2.25rem 2rem;
      text-align: center;
    }
    .logo {
      height: 3.5rem;
      width: auto;
      object-fit: contain;
      margin: 0 auto 1.25rem;
      display: block;
    }
    .code {
      font-size: 3.75rem;
      font-weight: 900;
      line-height: 1;
      color: rgba(255, 106, 0, 0.82);
      user-select: none;
    }
    h1 {
      margin-top: 0.75rem;
      font-size: 1.5rem;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: #111827;
    }
    p.desc {
      margin-top: 0.5rem;
      font-size: 0.875rem;
      line-height: 1.5;
      color: #6B7280;
    }
    .cta {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      height: 2.75rem;
      margin-top: 1.75rem;
      padding: 0 1.25rem;
      border-radius: 0.75rem;
      background: #FF6A00;
      color: #FFFFFF;
      font-size: 0.875rem;
      font-weight: 600;
      text-decoration: none;
      box-shadow: 0 8px 20px -6px rgba(255, 106, 0, 0.45);
      transition: background-color 0.15s ease, transform 0.15s ease;
    }
    .cta:hover { background: #E85D00; transform: translateY(-1px); }
    .cta:focus-visible { outline: 2px solid #FF6A00; outline-offset: 2px; }
  </style>
</head>
<body>
  <main class="card">
    <img src="${business.logoUrl || '/logo.png'}" alt="${business.name}" class="logo" />
    <div class="code" aria-hidden="true">404</div>
    <h1>Page Not Found</h1>
    <p class="desc">The requested admin page does not exist or could not be found.</p>
    <a href="/" class="cta">Return to Admin</a>
  </main>
</body>
</html>`;

export async function GET() {
  return new NextResponse(ADMIN_NOT_FOUND_HTML, {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Robots-Tag': 'noindex, nofollow',
      'Cache-Control': 'no-store',
    },
  });
}
