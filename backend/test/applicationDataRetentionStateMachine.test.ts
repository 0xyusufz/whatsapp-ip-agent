import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateConversationRetentionOutcomeTransition,
  validateMonthlyRetentionRunTransition
} from '../src/maintenance/applicationDataRetentionStateMachine';

test('monthly run state machine accepts claim, processing, completion, and retry transitions', () => {
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'CLAIMED', attempt: 0 },
      { status: 'RUNNING', attempt: 1 },
      2
    ),
    { valid: true, kind: 'transition' }
  );
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'RUNNING', attempt: 1 },
      { status: 'RETRY_WAIT', attempt: 1, reasonCode: 'transient_failure' },
      2
    ),
    { valid: true, kind: 'transition' }
  );
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'RETRY_WAIT', attempt: 1, reasonCode: 'transient_failure' },
      { status: 'RUNNING', attempt: 2 },
      2
    ),
    { valid: true, kind: 'transition' }
  );
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'RUNNING', attempt: 2 },
      { status: 'COMPLETED', attempt: 2 },
      2
    ),
    { valid: true, kind: 'transition' }
  );
});

test('monthly run state machine rejects retry-limit violations and terminal-state changes', () => {
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'RUNNING', attempt: 2 },
      { status: 'RETRY_WAIT', attempt: 2 },
      2
    ),
    { valid: false, reason: 'retry_limit_reached' }
  );
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'COMPLETED', attempt: 2 },
      { status: 'RUNNING', attempt: 2 },
      2
    ),
    { valid: false, reason: 'transition_not_allowed' }
  );
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'FAILED', attempt: 2 },
      { status: 'RETRY_WAIT', attempt: 2 },
      2
    ),
    { valid: false, reason: 'transition_not_allowed' }
  );

  const terminalStates = ['COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'];
  const activeStates = ['CLAIMED', 'RUNNING', 'RETRY_WAIT'];
  for (const terminalState of terminalStates) {
    for (const activeState of activeStates) {
      assert.deepStrictEqual(
        validateMonthlyRetentionRunTransition(
          { status: terminalState, attempt: 1 },
          { status: activeState, attempt: 1 },
          2
        ),
        { valid: false, reason: 'transition_not_allowed' }
      );
    }
  }

  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'CLAIMED', attempt: 0 },
      { status: 'RETRY_WAIT', attempt: 0 },
      2
    ),
    { valid: false, reason: 'transition_not_allowed' }
  );
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'RETRY_WAIT', attempt: 1 },
      { status: 'COMPLETED', attempt: 1 },
      2
    ),
    { valid: false, reason: 'transition_not_allowed' }
  );
});

test('Conversation outcome state machine accepts processing, retries, and non-destructive results', () => {
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'PENDING', attempt: 0 },
      { status: 'PROCESSING', attempt: 1 },
      2
    ),
    { valid: true, kind: 'transition' }
  );
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'PROCESSING', attempt: 1 },
      { status: 'RETRY_WAIT', attempt: 1, reasonCode: 'transient_failure' },
      2
    ),
    { valid: true, kind: 'transition' }
  );
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'RETRY_WAIT', attempt: 1, reasonCode: 'transient_failure' },
      { status: 'PROCESSING', attempt: 2 },
      2
    ),
    { valid: true, kind: 'transition' }
  );
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'PROCESSING', attempt: 2 },
      { status: 'REVIEW_ELIGIBLE', attempt: 2 },
      2
    ),
    { valid: true, kind: 'transition' }
  );
});

test('Conversation outcome state machine rejects retries beyond the limit and terminal changes', () => {
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'RETRY_WAIT', attempt: 2 },
      { status: 'PROCESSING', attempt: 3 },
      2
    ),
    { valid: false, reason: 'retry_limit_reached' }
  );
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'BLOCKED', attempt: 1, reasonCode: 'linked_lead_exists' },
      { status: 'PROCESSING', attempt: 1 },
      2
    ),
    { valid: false, reason: 'transition_not_allowed' }
  );

  const terminalStates = ['REVIEW_ELIGIBLE', 'BLOCKED', 'FAILED'];
  const activeStates = ['PENDING', 'PROCESSING', 'RETRY_WAIT'];
  for (const terminalState of terminalStates) {
    for (const activeState of activeStates) {
      assert.deepStrictEqual(
        validateConversationRetentionOutcomeTransition(
          { status: terminalState, attempt: 1 },
          { status: activeState, attempt: 1 },
          2
        ),
        { valid: false, reason: 'transition_not_allowed' }
      );
    }
  }

  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'PENDING', attempt: 0 },
      { status: 'FAILED', attempt: 0 },
      2
    ),
    { valid: false, reason: 'transition_not_allowed' }
  );
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'RETRY_WAIT', attempt: 1 },
      { status: 'BLOCKED', attempt: 1 },
      2
    ),
    { valid: false, reason: 'transition_not_allowed' }
  );
});

test('identical state attempts are idempotent while contradictory outcomes are rejected', () => {
  const duplicate = { status: 'BLOCKED', attempt: 1, reasonCode: 'linked_lead_exists' };
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(duplicate, { ...duplicate }, 3),
    { valid: true, kind: 'duplicate' }
  );
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      duplicate,
      { ...duplicate, reasonCode: 'retention_outcome_reference_exists' },
      3
    ),
    { valid: false, reason: 'contradictory_outcome' }
  );
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'COMPLETED', attempt: 2 },
      { status: 'COMPLETED', attempt: 1 },
      3
    ),
    { valid: false, reason: 'contradictory_outcome' }
  );
});

test('state-machine validators reject malformed states, unknown statuses, and invalid limits', () => {
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(null, { status: 'RUNNING', attempt: 1 }, 3),
    { valid: false, reason: 'malformed_state' }
  );
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'UNRECOGNIZED', attempt: 0 },
      { status: 'RUNNING', attempt: 1 },
      3
    ),
    { valid: false, reason: 'unknown_status' }
  );
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'PENDING', attempt: -1 },
      { status: 'PROCESSING', attempt: 1 },
      3
    ),
    { valid: false, reason: 'malformed_state' }
  );
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'PENDING', attempt: 0 },
      { status: 'PROCESSING', attempt: 1, reasonCode: 42 },
      3
    ),
    { valid: false, reason: 'malformed_state' }
  );
  assert.deepStrictEqual(
    validateMonthlyRetentionRunTransition(
      { status: 'CLAIMED', attempt: 0 },
      { status: 'RUNNING', attempt: 1 },
      0
    ),
    { valid: false, reason: 'invalid_retry_limit' }
  );

  const invalidAttempts = [undefined, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY];
  for (const attempt of invalidAttempts) {
    assert.deepStrictEqual(
      validateMonthlyRetentionRunTransition(
        { status: 'CLAIMED', attempt },
        { status: 'RUNNING', attempt: 1 },
        3
      ),
      { valid: false, reason: 'malformed_state' }
    );
    assert.deepStrictEqual(
      validateConversationRetentionOutcomeTransition(
        { status: 'PENDING', attempt: 0 },
        { status: 'PROCESSING', attempt },
        3
      ),
      { valid: false, reason: 'malformed_state' }
    );
  }

  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'PENDING', attempt: 0 },
      { status: 'PROCESSING', attempt: 1 },
      1
    ),
    { valid: true, kind: 'transition' }
  );
  assert.deepStrictEqual(
    validateConversationRetentionOutcomeTransition(
      { status: 'PROCESSING', attempt: 1 },
      { status: 'RETRY_WAIT', attempt: 1 },
      1
    ),
    { valid: false, reason: 'retry_limit_reached' }
  );
});
