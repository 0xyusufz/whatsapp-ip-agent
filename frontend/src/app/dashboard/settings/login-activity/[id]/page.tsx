import AccountLoginActivity from '../../AccountLoginActivity';

export default async function AccountLoginActivityPage({
  params
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <AccountLoginActivity key={id} accountId={id} />;
}
