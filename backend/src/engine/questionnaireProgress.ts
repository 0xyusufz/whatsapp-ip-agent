import { QUESTIONNAIRE } from './questions';
import { ConversationData, QuestionDefinition } from './types';

export interface QuestionnaireProgress {
  answered: number;
  total: number;
  percentage: number;
}

const toConversationData = (data: Readonly<Record<string, unknown>>): ConversationData => {
  const result: ConversationData = {};
  for (const [key, value] of Object.entries(data)) {
    if (typeof value === 'string') result[key] = value;
  }
  return result;
};

const isFlowType = (value: unknown): value is NonNullable<ConversationData['flowType']> => {
  if (typeof value !== 'string') return false;
  const mainMenu = QUESTIONNAIRE.main_menu;
  const resolveNextState = mainMenu.nextState;
  if (typeof resolveNextState === 'string') return false;
  return mainMenu.options?.some((option) => {
    const data: ConversationData = {};
    resolveNextState(option.id, data);
    return data.flowType === value;
  }) ?? false;
};

function nextQuestionId(
  question: QuestionDefinition,
  data: Readonly<Record<string, unknown>>,
  flowType: NonNullable<ConversationData['flowType']>,
  currentQuestionId: string
): string | undefined {
  const resolveNextState = question.nextState;
  if (typeof resolveNextState === 'string') return resolveNextState;

  if (question.id === 'main_menu') {
    const option = question.options?.find((candidate) => {
      const nextData = toConversationData(data);
      resolveNextState(candidate.id, nextData);
      return nextData.flowType === flowType;
    });
    return option ? resolveNextState(option.id, toConversationData(data)) : undefined;
  }

  if (question.id === 'shared_comm') {
    const answer = data.shared_comm === '2' && currentQuestionId === 'shared_phone_time' ? '2' : '1';
    return resolveNextState(answer, toConversationData(data));
  }

  return undefined;
}

export function getQuestionnaireProgress(
  currentQuestionId: string | null,
  data: Readonly<Record<string, unknown>>
): QuestionnaireProgress {
  const flowType = data.flowType;
  if (!isFlowType(flowType) || currentQuestionId === null || currentQuestionId === 'main_menu') {
    return { answered: 0, total: 1, percentage: 0 };
  }

  const path: string[] = [];
  let questionId: string | undefined = 'main_menu';
  while (questionId && questionId !== 'completed' && path.length <= Object.keys(QUESTIONNAIRE).length) {
    path.push(questionId);
    questionId = nextQuestionId(QUESTIONNAIRE[questionId], data, flowType, currentQuestionId);
  }

  const activeIndex = path.indexOf(currentQuestionId);
  if (activeIndex < 0) return { answered: 0, total: 1, percentage: 0 };

  const answered = activeIndex;
  const total = path.length;
  return {
    answered,
    total,
    percentage: Math.round((answered / total) * 100)
  };
}
