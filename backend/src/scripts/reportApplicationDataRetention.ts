import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

async function main(): Promise<void> {
  const [{ createApplicationDataRetentionReport }, { default: prisma }] = await Promise.all([
    import('../maintenance/applicationDataRetentionReport'),
    import('../db/prisma')
  ]);

  try {
    const report = await createApplicationDataRetentionReport();
    console.log(JSON.stringify({
      ...report,
      note: 'Eligible counts are candidates for review only. This report is read-only and does not delete or update data.'
    }, null, 2));
  } catch (error) {
    const errorType = error instanceof Error ? error.name : 'UnknownError';
    console.error(`Application data retention report failed (${errorType}).`);
    process.exitCode = 1;
  } finally {
    try {
      await prisma.$disconnect();
    } catch (error) {
      const errorType = error instanceof Error ? error.name : 'UnknownError';
      console.error(`Application data retention report could not disconnect Prisma (${errorType}).`);
      process.exitCode = 1;
    }
  }
}

void main();
