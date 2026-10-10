"use client";

import { useRouter } from 'next/navigation';

export default function SessionUnavailable() {
  const router = useRouter();

  return (
    <main className="page-container">
      <section className="panel empty-state" role="alert">
        <strong>Dashboard access could not be verified because the authentication service is unavailable.</strong>
        <button type="button" className="button primary" onClick={() => router.refresh()}>
          Retry
        </button>
      </section>
    </main>
  );
}
