export type AdminSessionStatus = 'authenticated' | 'unauthenticated' | 'unavailable';

export function classifyAdminSessionResponse(status: number): AdminSessionStatus {
  if (status >= 200 && status < 300) return 'authenticated';
  if (status === 401) return 'unauthenticated';
  return 'unavailable';
}
