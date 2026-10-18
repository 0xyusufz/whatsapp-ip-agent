import {
  applyTestDatabaseConfig,
  readTestDatabaseEnvironment,
  validateTestDatabaseConfig
} from './testDatabaseConfig';

const testEnvironment = readTestDatabaseEnvironment();
const testDatabaseConfig = validateTestDatabaseConfig(testEnvironment, true);
Object.assign(process.env, testEnvironment);
applyTestDatabaseConfig(process.env, testDatabaseConfig);

const expectedDatabaseName = 'whatsapp_agent_test';

async function resetTestDatabase(): Promise<void> {
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient();
  try {
    const result = await prisma.$queryRaw<Array<{ databaseName: string }>>`
      SELECT current_database() AS "databaseName"
    `;
    const actualDatabaseName = result[0]?.databaseName;
    if (actualDatabaseName !== expectedDatabaseName) {
      throw new Error(
        `Refusing to reset test database: connected database is ${actualDatabaseName}, expected ${expectedDatabaseName}`
      );
    }

    await prisma.lead.deleteMany({});
    await prisma.conversation.deleteMany({});
    await prisma.processedWhatsappMessage.deleteMany({});
    await prisma.whatsappOutboundMessage.deleteMany({});
  } finally {
    await prisma.$disconnect();
  }
}

resetTestDatabase().catch(() => {
  console.error('Database reset failed; error details omitted to protect connection information.');
  process.exitCode = 1;
});
