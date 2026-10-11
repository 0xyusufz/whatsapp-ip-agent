import assert from 'node:assert/strict';
import test from 'node:test';
import { filterIncompleteConversations, type IncompleteConversationFilters } from './incompleteConversationFilters';
import type { IncompleteConversation } from '../types';

const conversations: IncompleteConversation[] = [
  {
    id: 'started',
    channel: 'whatsapp',
    externalUserId: '+1 (555) 123-4567',
    currentQuestionId: 'patent_type',
    isCompleted: false,
    createdAt: '',
    updatedAt: '',
    progress: { answered: 0, total: 10, percentage: 0 }
  },
  {
    id: 'progressing',
    channel: 'whatsapp',
    externalUserId: '15559876543',
    currentQuestionId: 'shared_name',
    isCompleted: false,
    createdAt: '',
    updatedAt: '',
    progress: { answered: 2, total: 10, percentage: 20 }
  },
  {
    id: 'unknown',
    channel: 'legacy',
    externalUserId: '15550000000',
    currentQuestionId: null,
    isCompleted: false,
    createdAt: '',
    updatedAt: '',
    progress: { answered: 0, total: 0, percentage: 0 }
  }
];

const defaultFilters: IncompleteConversationFilters = {
  phoneSearch: '',
  progress: 'all',
  channel: 'all'
};

test('phone search normalizes punctuation and rejects a non-empty query without digits', () => {
  assert.deepStrictEqual(
    filterIncompleteConversations(conversations, { ...defaultFilters, phoneSearch: '+1-555 123' })
      .map(conversation => conversation.id),
    ['started']
  );
  assert.deepStrictEqual(
    filterIncompleteConversations(conversations, { ...defaultFilters, phoneSearch: '+ ()-' }),
    []
  );
});

test('progress categories distinguish not started, in progress, and unavailable', () => {
  assert.deepStrictEqual(
    filterIncompleteConversations(conversations, { ...defaultFilters, progress: 'not-started' })
      .map(conversation => conversation.id),
    ['started']
  );
  assert.deepStrictEqual(
    filterIncompleteConversations(conversations, { ...defaultFilters, progress: 'in-progress' })
      .map(conversation => conversation.id),
    ['progressing']
  );
  assert.deepStrictEqual(
    filterIncompleteConversations(conversations, { ...defaultFilters, progress: 'unavailable' })
      .map(conversation => conversation.id),
    ['unknown']
  );
});

test('phone, progress, and channel filters combine', () => {
  assert.deepStrictEqual(
    filterIncompleteConversations(conversations, {
      ...defaultFilters,
      phoneSearch: '555',
      progress: 'in-progress',
      channel: 'whatsapp'
    }).map(conversation => conversation.id),
    ['progressing']
  );
});
