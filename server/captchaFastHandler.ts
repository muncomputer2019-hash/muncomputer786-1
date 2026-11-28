import type { IncomingMessage, ServerResponse } from 'node:http';
import { getCaptchaConfig, issueStatelessSvgCaptcha } from './captchaService.js';

export function handleFastCaptchaRequest(_req: IncomingMessage, res: ServerResponse): void {
  const captchaConfig = getCaptchaConfig();
  const svgChallenge = issueStatelessSvgCaptcha();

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
      data: {
        provider: captchaConfig.provider,
        siteKey: captchaConfig.siteKey,
        challengeId: svgChallenge.captchaId,
        svg: svgChallenge.svg,
        questionHint: svgChallenge.questionHint,
      },
      meta: {
        timestamp: new Date().toISOString(),
      },
    })
  );
}
