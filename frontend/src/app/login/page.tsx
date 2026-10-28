import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import LoginForm from './LoginForm';
import { hasValidAdminSession } from '@/lib/serverAuth';

export const dynamic = 'force-dynamic';

export default async function LoginPage() {
  const cookieStore = await cookies();
  const sessionStatus = await hasValidAdminSession(cookieStore.get('auth_token')?.value);

  if (sessionStatus === 'authenticated') {
    redirect('/dashboard');
  }
  if (sessionStatus === 'unavailable') {
    return (
      <main className="login-page">
        <section className="login-card login-unavailable" role="alert">
          <p className="login-eyebrow">ADMINISTRATOR PORTAL</p>
          <h1>Authentication unavailable</h1>
          <p>We could not verify your session. Refresh this page when the authentication service is available.</p>
        </section>
      </main>
    );
  }

  return <LoginForm />;
}
