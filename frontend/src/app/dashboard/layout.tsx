import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import DashboardShell from './DashboardShell';
import SessionUnavailable from './SessionUnavailable';
import { hasValidAdminSession } from '@/lib/serverAuth';

export const dynamic = 'force-dynamic';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const cookieStore = await cookies();
  const token = cookieStore.get('auth_token')?.value;
  const sessionStatus = await hasValidAdminSession(token);
  if (sessionStatus === 'unauthenticated') {
    redirect('/login');
  }
  if (sessionStatus === 'unavailable') return <SessionUnavailable />;

  return <DashboardShell>{children}</DashboardShell>;
}
