import { ConversationData } from './types';
import { QUESTIONNAIRE } from './questions';

export interface DecodedAnswer {
  questionId: string;
  questionLabel: string;
  rawValue: string;
  displayValue: string;
}

export function decodeAnswers(answers: Record<string, unknown>): DecodedAnswer[] {
  const result: DecodedAnswer[] = [];
  const persistedFieldLabels: Record<string, string> = {
    shared_mobile: 'Mobile Number:'
  };

  for (const [key, value] of Object.entries(answers)) {
    // Skip internal fields
    if (key === 'flowType') continue;

    const questionDef = QUESTIONNAIRE[key];
    const rawValueStr = stringifyAnswerValue(value);

    let displayValue = rawValueStr;
    let questionLabel = persistedFieldLabels[key] || key;

    if (questionDef) {
      const lines = questionDef.text.split('\n');
      let labelLine = lines[0];
      if (questionDef.type !== 'choice') {
        labelLine = lines.find(l => l.match(/^(Q\d+|\d+)\.\s/)) || lines[0];
      }
      questionLabel = labelLine.replace(/^Q\d+\.\s*/, '').trim();

      if (questionDef.type === 'choice' && questionDef.options) {
        const option = questionDef.options.find(o => o.id === rawValueStr);
        if (option && option.text) {
          displayValue = option.text;
        } else {
          // Extract from the question text using simple string matching (no dynamic regex)
          const prefix = `${rawValueStr}. `;
          const matchLine = lines.find(line => line.trim().startsWith(prefix));
          if (matchLine) {
            displayValue = matchLine.trim().substring(prefix.length).trim();
          }
        }
      }
    }

    result.push({
      questionId: key,
      questionLabel,
      rawValue: rawValueStr,
      displayValue
    });
  }

  return result;
}

function stringifyAnswerValue(value: unknown): string {
  try {
    return String(value);
  } catch {
    try {
      return JSON.stringify(value) ?? '';
    } catch {
      return '';
    }
  }
}

function fallbackAnswerLabel(key: string): string {
  const label = key
    .replace(/^shared_/, '')
    .split(/[_\-\s]+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
  return label || key;
}

function stringifyAnswer(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? String(value);
}

export function decodeConversationDisplayAnswers(
  answers: Record<string, unknown> | null | undefined,
  externalUserId: string
): DecodedAnswer[] {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return [];

  const nonEmptyEntries = Object.entries(answers).filter(([key, value]) =>
    key !== 'flowType' &&
    key !== '_conversationMeta' &&
    value !== null &&
    value !== undefined &&
    stringifyAnswer(value).trim() !== ''
  );
  const decodableEntries = nonEmptyEntries.filter(([key]) =>
    Object.prototype.hasOwnProperty.call(QUESTIONNAIRE, key) || key === 'shared_mobile'
  );
  const decodedById = new Map(
    decodeAnswers(Object.fromEntries(decodableEntries)).map(answer => [answer.questionId, answer])
  );
  const phoneDigits = externalUserId.replace(/\D/g, '');

  return nonEmptyEntries.flatMap(([questionId, value]) => {
    const rawValue = stringifyAnswer(value);
    if (
      questionId === 'shared_mobile' &&
      phoneDigits &&
      rawValue.replace(/\D/g, '') === phoneDigits
    ) {
      return [];
    }

    const decoded = decodedById.get(questionId);
    return [{
      questionId,
      questionLabel: decoded
        ? decoded.questionLabel.replace(/^(?:Q\d+|\d+)\.\s*/i, '').trim() || fallbackAnswerLabel(questionId)
        : fallbackAnswerLabel(questionId),
      rawValue,
      displayValue: decoded?.displayValue ?? rawValue
    }];
  });
}

const PROFILE_ANSWER_FIELDS: Record<string, keyof LeadAnswerProfile> = {
  shared_name: 'name',
  shared_org: 'organization',
  shared_email: 'email',
  shared_mobile: 'mobile',
  shared_city: 'city',
  shared_comm: 'preferredComm',
  shared_phone_time: 'phoneCallTime'
};

export interface LeadAnswerProfile {
  name?: string | null;
  organization?: string | null;
  email?: string | null;
  mobile?: string | null;
  city?: string | null;
  preferredComm?: string | null;
  phoneCallTime?: string | null;
  flowType?: string | null;
}

function getFlowStartQuestionId(flowType: string | null | undefined): string | undefined {
  const mainMenu = QUESTIONNAIRE.main_menu;
  if (typeof mainMenu.nextState === 'string') return undefined;

  for (const option of mainMenu.options ?? []) {
    const data: ConversationData = {};
    const nextQuestionId = mainMenu.nextState(option.id, data);
    if (data.flowType === flowType) return nextQuestionId;
  }

  return undefined;
}

function matchesProfileValue(value: string, profileValue: string | null | undefined): boolean {
  return typeof profileValue === 'string' &&
    profileValue.trim() !== '' &&
    value.trim() === profileValue.trim();
}

function isRepresentedByProfile(
  answer: DecodedAnswer,
  answers: Record<string, unknown>,
  profile: LeadAnswerProfile
): boolean {
  if (answer.questionId === 'shared_phone_time') {
    return profile.preferredComm?.trim() === '2' &&
      matchesProfileValue(answer.rawValue, profile.phoneCallTime);
  }

  const profileField = PROFILE_ANSWER_FIELDS[answer.questionId];
  if (profileField) {
    return matchesProfileValue(answer.rawValue, profile[profileField]);
  }

  if (answer.questionId !== 'main_menu') return false;
  const mainMenu = QUESTIONNAIRE.main_menu;
  const resolveNextState = mainMenu.nextState;
  if (typeof resolveNextState === 'string') return false;

  return (mainMenu.options ?? []).some(option => {
    const data: ConversationData = {};
    resolveNextState(option.id, data);
    return data.flowType === profile.flowType && option.id === String(answers.main_menu);
  });
}

function getFlowQuestionIds(
  flowType: string | null | undefined,
  answers: Record<string, unknown>
): string[] {
  let questionId = getFlowStartQuestionId(flowType);
  const questionIds: string[] = [];
  const visited = new Set<string>();

  while (
    questionId &&
    questionId !== 'completed' &&
    QUESTIONNAIRE[questionId] &&
    !visited.has(questionId) &&
    visited.size < Object.keys(QUESTIONNAIRE).length
  ) {
    visited.add(questionId);
    questionIds.push(questionId);

    const question = QUESTIONNAIRE[questionId];
    const nextState = question.nextState;
    if (typeof nextState === 'string') {
      questionId = nextState;
      continue;
    }

    if (questionId === 'shared_comm') {
      const communicationAnswer = answers.shared_comm === undefined
        ? (answers.shared_phone_time === undefined ? '1' : '2')
        : String(answers.shared_comm);
      questionId = nextState(communicationAnswer, {});
      continue;
    }

    questionId = undefined;
  }

  return questionIds;
}

function removeNumberingPrefix(label: string): string {
  return label.replace(/^(?:Q\d+|\d+)\.\s*/i, '').trim();
}

export function decodeLeadDisplayAnswers(
  answers: Record<string, unknown>,
  profile: LeadAnswerProfile
): DecodedAnswer[] {
  const decodedById = new Map(
    decodeAnswers(answers).map(answer => [
      answer.questionId,
      { ...answer, questionLabel: removeNumberingPrefix(answer.questionLabel) }
    ])
  );
  const flowQuestionIds = getFlowQuestionIds(profile.flowType || String(answers.flowType || ''), answers);
  const orderedIds = [
    ...flowQuestionIds,
    ...[...decodedById.keys()].filter(questionId => !flowQuestionIds.includes(questionId)).sort()
  ];

  return orderedIds.flatMap(questionId => {
    const answer = decodedById.get(questionId);
    if (!answer || isRepresentedByProfile(answer, answers, profile)) return [];
    return [answer];
  });
}
