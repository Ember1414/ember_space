import { defineMiddleware } from 'astro:middleware';
import { withAdminSecurityHeaders } from './lib/http/security-headers';

export const onRequest = defineMiddleware(async (context, next) => {
  if (/^\/admin\/(?:projects|members|about)(?:\/|$)/.test(context.url.pathname)) {
    const { authorizeRead } = await import('./lib/auth/http');
    const auth = await authorizeRead(context, 'owner');
    if (auth instanceof Response) return withAdminSecurityHeaders(auth, context.url.pathname);
  }
  const response = await next();
  return withAdminSecurityHeaders(response, context.url.pathname);
});
