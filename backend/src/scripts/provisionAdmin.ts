import { AccountRole } from '@prisma/client';
import prisma from '../db/prisma';
import { env } from '../config/env';
import { normalizeUsername } from '../services/accountService';

const BCRYPT_HASH_PATTERN = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

async function provisionAdministrator(): Promise<void> {
  const username = normalizeUsername(env.ADMIN_USERNAME);
  const passwordHash = env.ADMIN_PASSWORD_HASH;
  if (!BCRYPT_HASH_PATTERN.test(passwordHash)) {
    throw new Error('Configured administrator password hash is not a valid bcrypt hash');
  }

  const matchingAccount = await prisma.adminAccount.findFirst({
    where: { username: { equals: username, mode: 'insensitive' } }
  });
  if (matchingAccount) {
    if (
      matchingAccount.role === AccountRole.ADMIN &&
      matchingAccount.enabled &&
      matchingAccount.username === username &&
      matchingAccount.passwordHash === passwordHash
    ) {
      console.log('Administrator provisioning is already complete.');
      return;
    }
    throw new Error('A conflicting account already uses the configured administrator identity');
  }

  const administratorCount = await prisma.adminAccount.count({
    where: { role: AccountRole.ADMIN }
  });
  if (administratorCount > 0) {
    throw new Error('An administrator account already exists; refusing to provision another');
  }

  await prisma.adminAccount.create({
    data: {
      username,
      passwordHash,
      role: AccountRole.ADMIN,
      enabled: true
    }
  });
  console.log('Administrator provisioning completed.');
}

provisionAdministrator()
  .catch(() => {
    console.error('Administrator provisioning failed; no credential values were logged.');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
