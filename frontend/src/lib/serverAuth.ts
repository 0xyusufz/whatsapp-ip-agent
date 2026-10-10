import 'server-only';
import { classifyAdminSessionResponse, type AdminSessionStatus } from './sessionStatus';

export async function hasValidAdminSession(
  token: string | undefined,
  backendUrl = process.env.BACKEND_INTERNAL_URL,
  fetcher: typeof fetch = fetch
): Promise<AdminSessionStatus> {
  if (!token) return 'unauthenticated';
  if (!backendUrl) return 'unavailable';

  try {
    const sessionUrl = new URL('/admin/session', backendUrl);
    const response = await fetcher(sessionUrl, {
      method: 'GET',
      headers: { cookie: `auth_token=${token}` },
      cache: 'no-store',
      redirect: 'manual'
    });
    return classifyAdminSessionResponse(response.status);
  } catch {
    return 'unavailable';
  }
}
