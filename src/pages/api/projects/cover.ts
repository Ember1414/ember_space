import type { APIRoute } from 'astro';
import { authorizeWrite } from '../../../lib/auth/http';
import { uploadContentImage } from '../../../lib/image-upload';

export const prerender = false;

export const POST: APIRoute = async (context) => {
  const auth = await authorizeWrite(context, 'owner');
  if (auth instanceof Response) return auth;
  return uploadContentImage(context.request, auth.env);
};
