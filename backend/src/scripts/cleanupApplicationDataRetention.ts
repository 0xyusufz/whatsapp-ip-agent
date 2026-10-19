import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export function validateCleanupArgs(args: string[]): void {
  if (args.length !== 0) {
    throw new Error('Usage: cleanupApplicationDataRetention.js');
  }
}

async function main(): Promise<void> {
  try {
    validateCleanupArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid cleanup arguments.');
    process.exitCode = 1;
    return;
  }

  if (!process.env.DATABASE_URL) {
    console.error('Application data retention cleanup requires DATABASE_URL.');
    process.exitCode = 1;
    return;
  }

  let prisma: typeof import('../db/prisma').default | undefined;
  try {
    const [{ cleanupApplicationDataRetention }, prismaModule] = await Promise.all([
      import('../maintenance/applicationDataRetentionCleanup'),
      import('../db/prisma')
    ]);
    prisma = prismaModule.default;

    const result = await cleanupApplicationDataRetention();
    console.log(JSON.stringify({
      ...result,
      note: 'Report only. No application data was changed.'
    }, null, 2));
  } catch (error) {
    const errorType = error instanceof Error ? error.name : 'UnknownError';
    console.error(`Application data retention cleanup failed (${errorType}).`);
    process.exitCode = 1;
  } finally {
    if (prisma) {
      try {
        await prisma.$disconnect();
      } catch (error) {
        const errorType = error instanceof Error ? error.name : 'UnknownError';
        console.error(`Application data retention cleanup could not disconnect Prisma (${errorType}).`);
        process.exitCode = 1;
      }
    }
  }
}

if (require.main === module) {
  void main();
}
