import test from 'node:test';
import assert from 'node:assert';
import {
  decodeAnswers,
  decodeConversationDisplayAnswers,
  decodeLeadDisplayAnswers
} from '../src/engine/answerDecoder';

test.describe('Answer Decoder', () => {
  test('1. Choice answers are decoded to labels', () => {
    const raw = {
      trademark_what: '1',
      trademark_usage: '2',
      trademark_service: '1'
    };
    const decoded = decodeAnswers(raw);

    assert.strictEqual(decoded.length, 3);

    const what = decoded.find(d => d.questionId === 'trademark_what');
    assert.strictEqual(what?.rawValue, '1');
    assert.strictEqual(what?.displayValue, 'Brand Name');
    assert.ok(what?.questionLabel.includes('What do you want to protect?'));

    const usage = decoded.find(d => d.questionId === 'trademark_usage');
    assert.strictEqual(usage?.displayValue, 'No, proposed to be used');

    const service = decoded.find(d => d.questionId === 'trademark_service');
    assert.strictEqual(service?.displayValue, 'Trademark Search');
  });

  test('2. Text answers pass through unchanged and labels are correct', () => {
    const raw = {
      shared_name: 'Phase Seven Test User',
      shared_org: 'Test Innovation Labs',
      shared_email: 'phase7.test@example.com',
      shared_mobile: '9999999999',
      shared_city: 'Bhubaneswar, India',
      shared_comm: '1',
      trademark_desc: 'My Brand'
    };
    const decoded = decodeAnswers(raw);

    const name = decoded.find(d => d.questionId === 'shared_name');
    assert.strictEqual(name?.displayValue, 'Phase Seven Test User');
    assert.strictEqual(name?.questionLabel, '1. Your Name:');

    const org = decoded.find(d => d.questionId === 'shared_org');
    assert.strictEqual(org?.displayValue, 'Test Innovation Labs');
    assert.strictEqual(org?.questionLabel, '2. Organization/Company Name:');

    const email = decoded.find(d => d.questionId === 'shared_email');
    assert.strictEqual(email?.displayValue, 'phase7.test@example.com');
    assert.strictEqual(email?.questionLabel, '3. Email ID:');

    const mobile = decoded.find(d => d.questionId === 'shared_mobile');
    assert.strictEqual(mobile?.displayValue, '9999999999');
    assert.strictEqual(mobile?.questionLabel, 'Mobile Number:');

    const city = decoded.find(d => d.questionId === 'shared_city');
    assert.strictEqual(city?.displayValue, 'Bhubaneswar, India');
    assert.strictEqual(city?.questionLabel, '4. City/Country:');

    const comm = decoded.find(d => d.questionId === 'shared_comm');
    assert.strictEqual(comm?.displayValue, 'WhatsApp');
    assert.strictEqual(comm?.questionLabel, 'Preferred mode of communication:');

    assert.strictEqual(decoded.find(d => d.questionId === 'trademark_desc')?.displayValue, 'My Brand');
  });

  test('3. Unknown question IDs are handled gracefully', () => {
    const raw = {
      unknown_id: '123'
    };
    const decoded = decodeAnswers(raw);

    assert.strictEqual(decoded[0].questionId, 'unknown_id');
    assert.strictEqual(decoded[0].questionLabel, 'unknown_id');
    assert.strictEqual(decoded[0].displayValue, '123');
  });

  test('4. Empty answers produce empty output', () => {
    const decoded = decodeAnswers({});
    assert.strictEqual(decoded.length, 0);
  });

  test('5. Internal fields like flowType are skipped', () => {
    const raw = {
      flowType: 'trademark',
      shared_name: 'John'
    };
    const decoded = decodeAnswers(raw);

    assert.strictEqual(decoded.length, 1);
    assert.strictEqual(decoded[0].questionId, 'shared_name');
  });

  test('malformed recognized JSON-like answers do not crash decoding', () => {
    const malformedAnswer = { toString: 1 };
    const decoded = decodeConversationDisplayAnswers(
      { shared_name: malformedAnswer },
      '15551234567'
    );

    assert.strictEqual(decoded.length, 1);
    assert.strictEqual(decoded[0].questionId, 'shared_name');
    assert.strictEqual(decoded[0].rawValue, '{"toString":1}');
    assert.strictEqual(decoded[0].displayValue, '{"toString":1}');
  });

  test('Incomplete conversation display decodes all service paths and configured choice labels', () => {
    const cases = [
      { key: 'patent_type', value: '9', label: 'Other' },
      { key: 'trademark_what', value: '2', label: 'Company/Business Name' },
      { key: 'design_distinctive', value: '3', label: 'Pattern' },
      { key: 'copyright_completion', value: '2', label: 'Partially completed' },
      { key: 'notsure_desc', value: 'Need help selecting IP protection', label: 'Need help selecting IP protection' }
    ];

    for (const item of cases) {
      const decoded = decodeConversationDisplayAnswers(
        { [item.key]: item.value, flowType: 'invalid-or-missing' },
        '15551234567@s.whatsapp.net'
      );
      assert.strictEqual(decoded[0]?.questionId, item.key);
      assert.strictEqual(decoded[0]?.displayValue, item.label);
    }

    const conditional = decodeConversationDisplayAnswers({
      shared_comm: '2',
      shared_phone_time: 'Weekday mornings'
    }, '15551234567');
    assert.deepStrictEqual(
      conditional.map(answer => answer.questionId),
      ['shared_comm', 'shared_phone_time']
    );
    assert.strictEqual(conditional[0].displayValue, 'Phone Call (preferred date and time)');
  });

  test('Incomplete conversation display omits metadata and empty values', () => {
    const decoded = decodeConversationDisplayAnswers({
      flowType: 'patent',
      _conversationMeta: { continuityPrompt: 'incomplete' },
      patent_desc: ' \t\n',
      patent_type: '',
      patent_stage: '1'
    }, '15551234567');

    assert.deepStrictEqual(decoded.map(answer => answer.questionId), ['patent_stage']);
    assert.strictEqual(decoded[0].displayValue, 'Idea/concept stage');
  });

  test('Incomplete conversation display suppresses only a matching saved mobile answer', () => {
    assert.deepStrictEqual(
      decodeConversationDisplayAnswers({ shared_mobile: '+1 (555) 123-4567' }, '15551234567@s.whatsapp.net'),
      []
    );
    const unmatched = decodeConversationDisplayAnswers(
      { shared_mobile: '15557654321' },
      '15551234567@s.whatsapp.net'
    );
    assert.strictEqual(unmatched[0].questionLabel, 'Mobile Number:');
    assert.strictEqual(unmatched[0].displayValue, '15557654321');
  });

  test('Incomplete conversation display preserves unknown and legacy answers safely', () => {
    const decoded = decodeConversationDisplayAnswers({
      legacy_field: 'Saved response',
      unknown_value: 42,
      constructor: 'Legacy constructor answer'
    }, '15551234567');

    assert.deepStrictEqual(
      decoded.map(answer => [answer.questionId, answer.questionLabel, answer.displayValue]),
      [
        ['legacy_field', 'Legacy Field', 'Saved response'],
        ['unknown_value', 'Unknown Value', '42'],
        ['constructor', 'Constructor', 'Legacy constructor answer']
      ]
    );

    const specialKey = Object.fromEntries([['__proto__', 'Legacy prototype answer']]);
    assert.strictEqual(
      decodeConversationDisplayAnswers(specialKey, '15551234567')[0].displayValue,
      'Legacy prototype answer'
    );
  });

  test('Incomplete conversation display decodes known answers when flow information is missing', () => {
    const decoded = decodeConversationDisplayAnswers({ design_distinctive: '6' }, '15551234567');
    assert.strictEqual(decoded[0].questionLabel, 'What aspect of the product is new or distinctive?');
    assert.strictEqual(decoded[0].displayValue, 'Not sure');
  });

  test('Lead display follows the Patent flow and hides matching profile fields', () => {
    const answers = {
      shared_comm: '1',
      patent_desc: 'My invention description',
      shared_city: 'Bhubaneswar',
      patent_service: '2',
      main_menu: '1',
      shared_name: 'Taylor',
      patent_stage: '4',
      shared_org: 'Example Labs',
      shared_email: 'taylor@example.test',
      patent_type: '3',
      flowType: 'patent'
    };
    const decoded = decodeLeadDisplayAnswers(answers, {
      flowType: 'patent',
      name: 'Taylor',
      organization: 'Example Labs',
      email: 'taylor@example.test',
      city: 'Bhubaneswar',
      preferredComm: '1'
    });

    assert.deepStrictEqual(decoded.map(answer => answer.questionId), [
      'patent_type',
      'patent_stage',
      'patent_service',
      'patent_desc'
    ]);
    assert.deepStrictEqual(decoded.map(answer => answer.displayValue), [
      'Chemical',
      'Experimental results or data available',
      'Patent Drafting & Filing',
      'My invention description'
    ]);
    assert.strictEqual(decoded.length, 4);
    assert.ok(decoded.every(answer => !/^(?:Q\d+|\d+)\.\s/.test(answer.questionLabel)));
  });

  test('Lead display moves matching conditional phone-time answer to the profile detail', () => {
    const answers = {
      shared_phone_time: 'Tuesday afternoon',
      shared_comm: '2',
      trademark_class: '9',
      trademark_service: '3',
      trademark_usage: '1',
      shared_city: 'Boston',
      trademark_desc: 'Consumer software',
      main_menu: '2',
      shared_name: 'Jordan',
      trademark_what: '1',
      flowType: 'trademark'
    };
    const decoded = decodeLeadDisplayAnswers(answers, {
      flowType: 'trademark',
      name: 'Jordan',
      city: 'Boston',
      preferredComm: '2',
      phoneCallTime: 'Tuesday afternoon'
    });

    assert.deepStrictEqual(decoded.map(answer => answer.questionId), [
      'trademark_what',
      'trademark_desc',
      'trademark_usage',
      'trademark_service',
      'trademark_class'
    ]);
    assert.ok(!decoded.some(answer => answer.questionId === 'shared_phone_time'));

    const unmatched = decodeLeadDisplayAnswers(answers, {
      flowType: 'trademark',
      preferredComm: '2'
    });
    assert.strictEqual(
      unmatched.find(answer => answer.questionId === 'shared_phone_time')?.displayValue,
      'Tuesday afternoon'
    );

    const otherChannel = decodeLeadDisplayAnswers(answers, {
      flowType: 'trademark',
      preferredComm: '1',
      phoneCallTime: 'Tuesday afternoon'
    });
    assert.strictEqual(
      otherChannel.find(answer => answer.questionId === 'shared_phone_time')?.displayValue,
      'Tuesday afternoon'
    );
  });

  test('Lead display follows Design, Copyright, and Not sure service paths', () => {
    const cases = [
      {
        flowType: 'design',
        answers: {
          design_assistance: '1',
          design_product: 'A lamp',
          design_disclosure: '1',
          design_distinctive: '2'
        },
        expected: ['design_product', 'design_distinctive', 'design_disclosure', 'design_assistance']
      },
      {
        flowType: 'copyright',
        answers: {
          copyright_assistance: '1',
          copyright_type: '6',
          copyright_completion: '2'
        },
        expected: ['copyright_type', 'copyright_completion', 'copyright_assistance']
      },
      {
        flowType: 'notsure',
        answers: { notsure_desc: 'I need help identifying the right protection.' },
        expected: ['notsure_desc']
      }
    ];

    for (const item of cases) {
      const decoded = decodeLeadDisplayAnswers(item.answers, { flowType: item.flowType });
      assert.deepStrictEqual(decoded.map(answer => answer.questionId), item.expected, item.flowType);
    }
  });

  test('Lead display preserves mismatched profile answers, off-path answers, and legacy keys', () => {
    const decoded = decodeLeadDisplayAnswers({
      legacy_field: 'legacy value',
      trademark_what: '1',
      shared_org: 'New Organization',
      patent_type: '2',
      flowType: 'patent'
    }, {
      flowType: 'patent',
      organization: 'Profile Organization'
    });

    assert.deepStrictEqual(decoded.map(answer => answer.questionId), [
      'patent_type',
      'shared_org',
      'legacy_field',
      'trademark_what'
    ]);
    assert.strictEqual(decoded.find(answer => answer.questionId === 'legacy_field')?.displayValue, 'legacy value');
    assert.strictEqual(decoded.find(answer => answer.questionId === 'shared_org')?.displayValue, 'New Organization');
    assert.strictEqual(decoded.find(answer => answer.questionId === 'trademark_what')?.displayValue, 'Brand Name');
  });

  test('Lead display retains all answers when service path is unknown and strips only numbering prefixes', () => {
    const decoded = decodeLeadDisplayAnswers({
      '2. legacy numbered key': 'legacy answer',
      shared_name: 'A name',
      flowType: 'unknown'
    }, { flowType: 'unknown' });

    assert.deepStrictEqual(decoded.map(answer => answer.questionId), ['2. legacy numbered key', 'shared_name']);
    assert.strictEqual(decoded[0].questionLabel, 'legacy numbered key');
    assert.strictEqual(decoded[1].questionLabel, 'Your Name:');
  });
});
