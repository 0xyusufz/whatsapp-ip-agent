import { ConversationData } from './types';
import { QUESTIONNAIRE } from './questions';

export interface DecodedAnswer {
  questionId: string;
  questionLabel: string;
  rawValue: string;
  displayValue: string;
}

export function decodeAnswers(answers: Record<string, any>): DecodedAnswer[] {
  const result: DecodedAnswer[] = [];
  const persistedFieldLabels: Record<string, string> = {
    shared_mobile: 'Mobile Number:'
  };

  for (const [key, value] of Object.entries(answers)) {
    // Skip internal fields
    if (key === 'flowType') continue;

    const questionDef = QUESTIONNAIRE[key];
    const rawValueStr = String(value);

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
