import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildClientCaptchaPayload } from './captchaService.js';

export function handleFastCaptchaRequest(_req: IncomingMessage, res: ServerResponse): void {
  const built = buildClientCaptchaPayload();
  if (built.ok === false) {
    res.statusCode = built.status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.end(
      JSON.stringify({
        success: false,
        message: built.error,
        data: null,
        meta: { timestamp: new Date().toISOString() },
      })
    );
    return;
  }

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.end(
    JSON.stringify({
      success: true,
      message: 'OK',
      data: built.payload,
      meta: {
        timestamp: new Date().toISOString(),
      },
    })
  );
}
