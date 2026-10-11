import type { IncompleteConversation } from '../types';

export interface IncompleteConversationFilters {
  phoneSearch: string;
  progress: 'all' | 'not-started' | 'in-progress' | 'unavailable';
  channel: string;
}

export function filterIncompleteConversations(
  conversations: IncompleteConversation[],
  filters: IncompleteConversationFilters
): IncompleteConversation[] {
  const normalizedSearch = filters.phoneSearch.replace(/\D/g, '');
  if (filters.phoneSearch && !normalizedSearch) return [];

  return conversations.filter(conversation => {
    if (normalizedSearch) {
      const identifier = typeof conversation.externalUserId === 'string'
        ? conversation.externalUserId.replace(/\D/g, '')
        : '';
      if (!identifier.includes(normalizedSearch)) return false;
    }

    if (filters.progress !== 'all') {
      const category = conversation.progress.total === 0
        ? 'unavailable'
        : conversation.progress.answered === 0
          ? 'not-started'
          : 'in-progress';
      if (category !== filters.progress) return false;
    }

    if (filters.channel !== 'all' && conversation.channel !== filters.channel) return false;
    return true;
  });
}
