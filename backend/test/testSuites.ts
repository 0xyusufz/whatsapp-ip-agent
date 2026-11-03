import fs from 'node:fs';
import path from 'node:path';

export const UNIT_TEST_FILES = [
  'adminAuthHeaders.test.ts',
  'aiRequestQuota.test.ts',
  'answerDecoder.test.ts',
  'applicationDataRetentionCleanup.test.ts',
  'applicationDataRetentionPipeline.test.ts',
  'applicationDataRetentionReport.test.ts',
  'applicationDataRetentionStateMachine.test.ts',
  'auth.test.ts',
  'appLifecycle.test.ts',
  'engine.test.ts',
  'env.test.ts',
  'loginActivityAccess.test.ts',
  'loginRateLimitService.test.ts',
  'n8nNotifier.test.ts',
  'origin.test.ts',
  'payloadParser.test.ts',
  'provider.test.ts',
  'questionnaireProgress.test.ts',
  'sessionActivity.test.ts',
  'signatureVerifier.test.ts',
  'testDatabaseConfig.test.ts',
  'testDatabaseGuard.test.ts',
  'testSuites.test.ts',
  'whatsappClient.test.ts'
] as const;

export const INTEGRATION_TEST_FILES = [
  'admin.test.ts',
  'ai.test.ts',
  'continuity.test.ts',
  'db.test.ts',
  'evolution.test.ts',
  'health.test.ts',
  'n8n.test.ts',
  'whatsapp.test.ts',
  'whatsappDelivery.test.ts',
  'whatsappInboundProcessing.test.ts'
] as const;

export function validateTestFileClassification(
  discovered: string[],
  unitFiles: readonly string[],
  integrationFiles: readonly string[]
): { unit: string[]; integration: string[] } {
  const duplicates = (files: readonly string[]) =>
    [...new Set(files.filter((file, index) => files.indexOf(file) !== index))].sort();
  const duplicateUnit = duplicates(unitFiles);
  const duplicateIntegration = duplicates(integrationFiles);
  const overlap = unitFiles.filter(file => integrationFiles.includes(file)).sort();
  const unit = [...unitFiles].sort();
  const integration = [...integrationFiles].sort();
  const classified = new Set<string>([...unit, ...integration]);
  const unclassified = discovered.filter(file => !classified.has(file));
  const missing = [...classified].filter(file => !discovered.includes(file));

  if (
    duplicateUnit.length > 0 ||
    duplicateIntegration.length > 0 ||
    overlap.length > 0 ||
    unclassified.length > 0 ||
    missing.length > 0
  ) {
    const details = [
      duplicateUnit.length > 0 ? `duplicate unit entries: ${duplicateUnit.join(', ')}` : '',
      duplicateIntegration.length > 0 ? `duplicate integration entries: ${duplicateIntegration.join(', ')}` : '',
      overlap.length > 0 ? `classified as both unit and integration: ${overlap.join(', ')}` : '',
      unclassified.length > 0 ? `unclassified: ${unclassified.join(', ')}` : '',
      missing.length > 0 ? `missing: ${missing.join(', ')}` : ''
    ].filter(Boolean).join('; ');
    throw new Error(`Test suite classification is incomplete (${details}).`);
  }

  return { unit, integration };
}

export function getClassifiedTestFiles(testDirectory: string): {
  unit: string[];
  integration: string[];
} {
  const discovered = fs.readdirSync(testDirectory)
    .filter(file => file.endsWith('.test.ts'))
    .sort();
  return validateTestFileClassification(discovered, UNIT_TEST_FILES, INTEGRATION_TEST_FILES);
}

export function resolveTestFile(testDirectory: string, file: string): string {
  return path.resolve(testDirectory, file);
}
