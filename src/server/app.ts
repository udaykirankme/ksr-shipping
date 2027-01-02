import express from 'express';
import cookieParser from 'cookie-parser';
import authRoutes from './routes/auth';
import publicRoutes from './routes/public';
import adminRoutes from './routes/admin';
import webhookRoutes from './routes/webhooks';

const app = express();

app.set('etag', false);
app.disable('x-powered-by');

app.use(express.json({
  limit: '5mb',
  verify: (req: express.Request & { rawBody?: Buffer }, _res, buf) => {
    req.rawBody = buf;
  }
}));
app.use(cookieParser());

app.use((_req, res, next) => {
  if (!res.getHeader('Cache-Control')) {
    res.set('Cache-Control', 'private, no-cache');
  }
  next();
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.use('/api/auth', authRoutes);
app.use('/api', publicRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/webhooks', webhookRoutes);

 
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err?.type === 'entity.too.large' || err?.status === 413) {
    return res.status(413).json({
      success: false,
      message: 'Request payload is too large. Please split your upload into smaller batches.',
    });
  }
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && (err as { status?: number })?.status === 400)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid JSON request body.',
    });
  }
  console.error(err?.stack || err);
  res.status(500).json({ success: false, message: 'Something went wrong!' });
});

export default app;
