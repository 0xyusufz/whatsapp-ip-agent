export const MONTHLY_RETENTION_RUN_STATES = [
  'CLAIMED',
  'RUNNING',
  'RETRY_WAIT',
  'COMPLETED',
  'PARTIAL',
  'FAILED',
  'CANCELLED'
] as const;

export const CONVERSATION_RETENTION_OUTCOME_STATES = [
  'PENDING',
  'PROCESSING',
  'RETRY_WAIT',
  'REVIEW_ELIGIBLE',
  'BLOCKED',
  'FAILED'
] as const;

type RunState = typeof MONTHLY_RETENTION_RUN_STATES[number];
type OutcomeState = typeof CONVERSATION_RETENTION_OUTCOME_STATES[number];
type WorkflowState = RunState | OutcomeState;

export interface RetentionWorkflowState {
  status: string;
  attempt: number;
  reasonCode?: string | null;
}

export type RetentionTransitionResult =
  | { valid: true; kind: 'transition' | 'duplicate' }
  | {
      valid: false;
      reason:
        | 'malformed_state'
        | 'unknown_status'
        | 'invalid_attempt'
        | 'invalid_retry_limit'
        | 'retry_limit_reached'
        | 'invalid_attempt_sequence'
        | 'transition_not_allowed'
        | 'contradictory_outcome';
    };

interface ParsedState {
  status: WorkflowState;
  attempt: number;
  reasonCode: string | null;
}

const MONTHLY_TRANSITIONS: Record<RunState, readonly RunState[]> = {
  CLAIMED: ['RUNNING', 'FAILED', 'CANCELLED'],
  RUNNING: ['RETRY_WAIT', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED'],
  RETRY_WAIT: ['RUNNING', 'FAILED', 'CANCELLED'],
  COMPLETED: [],
  PARTIAL: [],
  FAILED: [],
  CANCELLED: []
};

const OUTCOME_TRANSITIONS: Record<OutcomeState, readonly OutcomeState[]> = {
  PENDING: ['PROCESSING'],
  PROCESSING: ['RETRY_WAIT', 'REVIEW_ELIGIBLE', 'BLOCKED', 'FAILED'],
  RETRY_WAIT: ['PROCESSING'],
  REVIEW_ELIGIBLE: [],
  BLOCKED: [],
  FAILED: []
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseState(value: unknown, allowedStates: readonly string[]): ParsedState | null {
  if (!isRecord(value)) return null;
  if (typeof value.status !== 'string' || !allowedStates.includes(value.status)) return null;
  if (!Number.isSafeInteger(value.attempt) || (value.attempt as number) < 0) return null;
  if (
    value.reasonCode !== undefined &&
    value.reasonCode !== null &&
    typeof value.reasonCode !== 'string'
  ) {
    return null;
  }

  return {
    status: value.status as WorkflowState,
    attempt: value.attempt as number,
    reasonCode: value.reasonCode ?? null
  };
}

function validateTransition(
  currentValue: unknown,
  nextValue: unknown,
  maxAttemptsValue: unknown,
  allowedStates: readonly string[],
  transitions: Record<string, readonly string[]>,
  activeState: string,
  initialState: string
): RetentionTransitionResult {
  if (!Number.isSafeInteger(maxAttemptsValue) || (maxAttemptsValue as number) < 1) {
    return { valid: false, reason: 'invalid_retry_limit' };
  }
  const maxAttempts = maxAttemptsValue as number;

  if (!isRecord(currentValue) || !isRecord(nextValue)) {
    return { valid: false, reason: 'malformed_state' };
  }
  if (
    typeof currentValue.status !== 'string' ||
    typeof nextValue.status !== 'string' ||
    !allowedStates.includes(currentValue.status) ||
    !allowedStates.includes(nextValue.status)
  ) {
    return { valid: false, reason: 'unknown_status' };
  }
  const current = parseState(currentValue, allowedStates);
  const next = parseState(nextValue, allowedStates);
  if (!current || !next) return { valid: false, reason: 'malformed_state' };
  if (current.attempt > maxAttempts) {
    return { valid: false, reason: 'invalid_attempt' };
  }

  if (current.status === next.status) {
    if (current.attempt !== next.attempt) {
      return { valid: false, reason: 'contradictory_outcome' };
    }
    // Duplicate equivalence covers only the fields this validator receives; persisted outcome
    // payload fields such as dependency counts and reason are outside this contract.
    return current.reasonCode === next.reasonCode
      ? { valid: true, kind: 'duplicate' }
      : { valid: false, reason: 'contradictory_outcome' };
  }

  const allowedNextStates = transitions[current.status];
  if (!allowedNextStates?.includes(next.status)) {
    return { valid: false, reason: 'transition_not_allowed' };
  }

  const startsAttempt =
    next.status === activeState &&
    (current.status === initialState || current.status === 'RETRY_WAIT');
  if (startsAttempt && current.attempt >= maxAttempts) {
    return { valid: false, reason: 'retry_limit_reached' };
  }
  if (next.attempt > maxAttempts) {
    return { valid: false, reason: startsAttempt ? 'retry_limit_reached' : 'invalid_attempt' };
  }

  const expectedAttempt = startsAttempt ? current.attempt + 1 : current.attempt;
  if (next.attempt !== expectedAttempt) {
    return { valid: false, reason: 'invalid_attempt_sequence' };
  }
  if (next.status === 'RETRY_WAIT' && current.attempt >= maxAttempts) {
    return { valid: false, reason: 'retry_limit_reached' };
  }

  return { valid: true, kind: 'transition' };
}

export function validateMonthlyRetentionRunTransition(
  current: unknown,
  next: unknown,
  maxAttempts: unknown
): RetentionTransitionResult {
  return validateTransition(
    current,
    next,
    maxAttempts,
    MONTHLY_RETENTION_RUN_STATES,
    MONTHLY_TRANSITIONS,
    'RUNNING',
    'CLAIMED'
  );
}

export function validateConversationRetentionOutcomeTransition(
  current: unknown,
  next: unknown,
  maxAttempts: unknown
): RetentionTransitionResult {
  return validateTransition(
    current,
    next,
    maxAttempts,
    CONVERSATION_RETENTION_OUTCOME_STATES,
    OUTCOME_TRANSITIONS,
    'PROCESSING',
    'PENDING'
  );
}
