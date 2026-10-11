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
  flowType: NonNullable<ConversationData['flowType']>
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
    const answer = data.shared_comm;
    if (typeof answer !== 'string' || !question.options?.some(option => option.id === answer)) {
      return undefined;
    }
    return resolveNextState(answer, toConversationData(data));
  }

  return undefined;
}

function isValidAnswer(question: QuestionDefinition, value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '') return false;
  if (question.type === 'choice') {
    return question.options?.some(option => option.id === value) ?? false;
  }
  return true;
}

function getFlowType(data: Readonly<Record<string, unknown>>): ConversationData['flowType'] {
  const mainMenuAnswer = data.main_menu;
  const mainMenu = QUESTIONNAIRE.main_menu;
  if (
    typeof mainMenuAnswer === 'string' &&
    mainMenu.options?.some(option => option.id === mainMenuAnswer)
  ) {
    const selectedData: ConversationData = {};
    const resolveNextState = mainMenu.nextState;
    if (typeof resolveNextState !== 'string') {
      resolveNextState(mainMenuAnswer, selectedData);
      return selectedData.flowType;
    }
  }

  return isFlowType(data.flowType) ? data.flowType : undefined;
}

function getQuestionPath(
  flowType: NonNullable<ConversationData['flowType']>,
  data: Readonly<Record<string, unknown>>
): string[] {
  const path = ['main_menu'];
  const mainMenu = QUESTIONNAIRE.main_menu;
  const validMenuAnswer = isValidAnswer(mainMenu, data.main_menu) ? data.main_menu : undefined;
  const menuData: ConversationData = {};
  const resolveMainMenu = mainMenu.nextState;
  let questionId: string | undefined;

  if (typeof resolveMainMenu === 'string') {
    questionId = resolveMainMenu;
  } else if (validMenuAnswer) {
    questionId = resolveMainMenu(validMenuAnswer, menuData);
  } else {
    questionId = mainMenu.options?.find(option => {
      const candidateData: ConversationData = {};
      resolveMainMenu(option.id, candidateData);
      return candidateData.flowType === flowType;
    })?.id;
    if (questionId) questionId = resolveMainMenu(questionId, menuData);
  }

  const visited = new Set(path);
  while (questionId && questionId !== 'completed' && QUESTIONNAIRE[questionId] && !visited.has(questionId)) {
    path.push(questionId);
    visited.add(questionId);
    questionId = nextQuestionId(QUESTIONNAIRE[questionId], data, flowType);
  }
  return path;
}

export function getQuestionnaireProgress(
  _currentQuestionId: string | null,
  data: Readonly<Record<string, unknown>>
): QuestionnaireProgress {
  const flowType = getFlowType(data);
  if (!flowType) {
    return { answered: 0, total: 0, percentage: 0 };
  }

  const path = getQuestionPath(flowType, data);
  const answered = path.reduce((count, questionId) => {
    const question = QUESTIONNAIRE[questionId];
    return question && isValidAnswer(question, data[questionId]) ? count + 1 : count;
  }, 0);
  const total = path.length;
  return {
    answered,
    total,
    percentage: total ? Math.round((answered / total) * 100) : 0
  };
}
