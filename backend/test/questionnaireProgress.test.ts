import assert from 'node:assert/strict';
import test from 'node:test';
import { getQuestionnaireProgress } from '../src/engine/questionnaireProgress';

test('progress counts saved answers rather than the current question position', () => {
  assert.deepStrictEqual(
    getQuestionnaireProgress('patent_stage', { flowType: 'patent' }),
    { answered: 0, total: 10, percentage: 0 }
  );
  assert.deepStrictEqual(
    getQuestionnaireProgress('patent_stage', {
      flowType: 'patent',
      main_menu: '1',
      patent_type: '9'
    }),
    { answered: 2, total: 10, percentage: 20 }
  );
});

test('missing, empty, whitespace, and invalid answers are unanswered', () => {
  assert.deepStrictEqual(
    getQuestionnaireProgress('shared_name', {
      flowType: 'trademark',
      main_menu: '2',
      trademark_what: '99',
      trademark_desc: '   ',
      trademark_usage: '',
      trademark_service: 1,
      trademark_class: '   '
    }),
    { answered: 1, total: 11, percentage: 9 }
  );
});

test('metadata and non-question fields do not count as answers', () => {
  assert.deepStrictEqual(
    getQuestionnaireProgress('patent_stage', {
      flowType: 'patent',
      shared_mobile: '15551234567',
      _conversationMeta: { continuityPrompt: 'incomplete' },
      navigationCommand: 'BACK'
    }),
    { answered: 0, total: 10, percentage: 0 }
  );
});

test('a valid menu answer recovers a missing or invalid flow type', () => {
  for (const flowType of [undefined, 'legacy-invalid']) {
    assert.deepStrictEqual(
      getQuestionnaireProgress('patent_stage', {
        ...(flowType ? { flowType } : {}),
        main_menu: '3',
        design_product: 'A lamp'
      }),
      { answered: 2, total: 10, percentage: 20 }
    );
  }
});

test('unresolvable flow reports progress as unavailable regardless of saved answers or current position', () => {
  for (const data of [
    { flowType: 'unknown', patent_type: '9', shared_name: 'Taylor' },
    { shared_mobile: '15551234567', _conversationMeta: { continuityPrompt: 'incomplete' } }
  ]) {
    assert.deepStrictEqual(
      getQuestionnaireProgress('patent_stage', data),
      { answered: 0, total: 0, percentage: 0 }
    );
  }
});

test('known-flow answer-based progress remains available', () => {
  assert.deepStrictEqual(
    getQuestionnaireProgress('main_menu', {
      flowType: 'patent',
      main_menu: '1',
      patent_type: '9'
    }),
    { answered: 2, total: 10, percentage: 20 }
  );
});

test('unknown flow is not inferred from current question position', () => {
  assert.deepStrictEqual(getQuestionnaireProgress('shared_name', {
    flowType: 'unknown',
    patent_type: '9',
  }), { answered: 0, total: 0, percentage: 0 });
});

test('off-path answers do not count when a valid flow path is available', () => {
  assert.deepStrictEqual(
    getQuestionnaireProgress('trademark_what', {
      flowType: 'patent',
      main_menu: '2',
      patent_type: '9',
      trademark_what: '1'
    }),
    { answered: 2, total: 11, percentage: 18 }
  );
});

test('each service path uses its own questionnaire length and recognizes its saved answers', () => {
  const cases = [
    { flowType: 'patent', mainMenu: '1', answerKey: 'patent_type', total: 10 },
    { flowType: 'trademark', mainMenu: '2', answerKey: 'trademark_what', total: 11 },
    { flowType: 'design', mainMenu: '3', answerKey: 'design_product', total: 10 },
    { flowType: 'copyright', mainMenu: '4', answerKey: 'copyright_type', total: 9 },
    { flowType: 'notsure', mainMenu: '5', answerKey: 'notsure_desc', total: 7 }
  ] as const;

  for (const item of cases) {
    assert.deepStrictEqual(
      getQuestionnaireProgress('main_menu', {
        flowType: item.flowType,
        main_menu: item.mainMenu,
        [item.answerKey]: item.answerKey.endsWith('_desc') ? 'Need guidance' : '1'
      }),
      { answered: 2, total: item.total, percentage: Math.round((2 / item.total) * 100) },
      item.flowType
    );
  }
});

test('service-specific paths and the conditional phone-time branch are preserved', () => {
  assert.deepStrictEqual(
    getQuestionnaireProgress('shared_phone_time', {
      flowType: 'patent',
      main_menu: '1',
      patent_type: '9',
      patent_stage: '1',
      patent_service: '1',
      patent_desc: 'An invention',
      shared_name: 'Taylor',
      shared_org: 'Example',
      shared_email: 'taylor@example.com',
      shared_city: 'Boston',
      shared_comm: '2',
      shared_phone_time: 'Tuesday afternoon'
    }),
    { answered: 11, total: 11, percentage: 100 }
  );

  assert.deepStrictEqual(
    getQuestionnaireProgress('shared_phone_time', {
      flowType: 'patent',
      main_menu: '1',
      patent_type: '9',
      patent_stage: '1',
      patent_service: '1',
      patent_desc: 'An invention',
      shared_name: 'Taylor',
      shared_org: 'Example',
      shared_email: 'taylor@example.com',
      shared_city: 'Boston',
      shared_comm: '1',
      shared_phone_time: 'stale answer'
    }),
    { answered: 10, total: 10, percentage: 100 }
  );
});

test('a conditional choice only branches when its saved value is valid', () => {
  assert.deepStrictEqual(
    getQuestionnaireProgress('shared_phone_time', {
      flowType: 'patent',
      main_menu: '1',
      patent_type: '9',
      patent_stage: '1',
      patent_service: '1',
      patent_desc: 'An invention',
      shared_name: 'Taylor',
      shared_org: 'Example',
      shared_email: 'taylor@example.com',
      shared_city: 'Boston',
      shared_comm: 'invalid',
      shared_phone_time: 'Tuesday afternoon'
    }),
    { answered: 9, total: 10, percentage: 90 }
  );
});
