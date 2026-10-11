"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { IncompleteConversation } from '@/types';
import { fetchApi } from '@/lib/api';
import { formatQuestionnaireProgress, formatWhatsAppDisplayIdentity } from '@/lib/formatters';
import { filterIncompleteConversations, type IncompleteConversationFilters } from '@/lib/incompleteConversationFilters';
import Link from 'next/link';
import CustomSelect, { type SelectOption } from '@/components/CustomSelect';
import DatePicker from '@/components/DatePicker';
import { useDashboardDateFilter } from '@/hooks/useDashboardDateFilter';

function IncompleteConversationsContent() {
  const { bounds, inputs, hasOverride, setDate, clearOverride, navigationHref } = useDashboardDateFilter();
  const [conversations, setConversations] = useState<IncompleteConversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [phoneSearch, setPhoneSearch] = useState('');
  const [progressFilter, setProgressFilter] = useState<IncompleteConversationFilters['progress']>('all');
  const [channelFilter, setChannelFilter] = useState('all');

  const loadConversations = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (bounds.dateFrom) params.set('dateFrom', bounds.dateFrom);
      if (bounds.dateTo) params.set('dateTo', bounds.dateTo);
      const query = params.toString();
      const data = await fetchApi(`/admin/conversations${query ? `?${query}` : ''}`);
      setConversations(data.conversations || []);
    } catch {
      setError('We could not load incomplete conversations. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [bounds.dateFrom, bounds.dateTo]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const channelOptions = useMemo(
    (): SelectOption[] => [
      { value: 'all', label: 'All channels' },
      ...[...new Set(conversations
        .map(conversation => conversation.channel)
        .filter((channel): channel is string => typeof channel === 'string' && channel.trim() !== ''))]
        .sort((first, second) => first.localeCompare(second))
        .map(channel => ({ value: channel, label: channel }))
    ],
    [conversations]
  );
  const progressOptions: SelectOption[] = [
    { value: 'all', label: 'All' },
    { value: 'not-started', label: 'Not started' },
    { value: 'in-progress', label: 'In progress' },
    { value: 'unavailable', label: 'Progress unavailable' }
  ];
  const filteredConversations = useMemo(
    () => filterIncompleteConversations(conversations, {
      phoneSearch,
      progress: progressFilter,
      channel: channelFilter
    }),
    [conversations, phoneSearch, progressFilter, channelFilter]
  );
  const hasActiveFilters = Boolean(
    phoneSearch || progressFilter !== 'all' || channelFilter !== 'all' || hasOverride
  );

  const resetFilters = () => {
    setPhoneSearch('');
    setProgressFilter('all');
    setChannelFilter('all');
    if (hasOverride) clearOverride();
  };

  return (
    <div className="page-container">
      <header className="page-header">
        <div><p className="eyebrow">Work queue</p><h1>Incomplete Conversations</h1><p className="page-subtitle">People who started an enquiry but have not finished it yet.</p></div>
        <span className="record-count">{conversations.length} active</span>
      </header>

      {error && <div className="alert error-panel" role="alert"><span>{error}</span><button className="button subtle" onClick={() => window.location.reload()}>Retry</button></div>}
      <section className="leads-filter-card panel">
        <div className="leads-search-row">
          <label className="leads-search-input-wrap">
            <span className="sr-only">Search by phone number</span>
            <input
              aria-label="Search by phone number"
              className="leads-search-input"
              type="search"
              inputMode="tel"
              placeholder="Search by phone number..."
              value={phoneSearch}
              onChange={event => setPhoneSearch(event.target.value)}
            />
          </label>
          {hasActiveFilters && (
            <button type="button" className="leads-reset-btn" onClick={resetFilters}>
              Reset filters
            </button>
          )}
        </div>
        <div className="leads-filter-grid conversation-filter-grid">
          <div className="leads-filter-col">
            <label className="leads-filter-label" htmlFor="conversation-progress-filter">Progress</label>
            <CustomSelect
              id="conversation-progress-filter"
              value={progressFilter}
              onChange={value => setProgressFilter(
                value === 'not-started' || value === 'in-progress' || value === 'unavailable'
                  ? value
                  : 'all'
              )}
              options={progressOptions}
              placeholder="All"
            />
          </div>
          <div className="leads-filter-col">
            <label className="leads-filter-label" htmlFor="conversation-channel-filter">Channel</label>
            <CustomSelect
              id="conversation-channel-filter"
              value={channelFilter}
              onChange={setChannelFilter}
              options={channelOptions}
              placeholder="All channels"
            />
          </div>
          <div className="leads-filter-col">
            <label className="leads-filter-label">From</label>
            <DatePicker value={inputs.dateFrom} onChange={value => setDate('dateFrom', value)} placeholder="From date" />
          </div>
          <div className="leads-filter-col">
            <label className="leads-filter-label">To</label>
            <DatePicker value={inputs.dateTo} onChange={value => setDate('dateTo', value)} placeholder="To date" align="right" />
          </div>
        </div>
      </section>
      {loading ? (
        <div className="panel empty-state"><div className="skeleton line-skeleton" style={{ width: '80%' }} /><div className="skeleton line-skeleton" style={{ width: '65%' }} /></div>
      ) : error ? (
        <div className="panel empty-state"><strong>Conversation queue unavailable</strong><p>Retry to see current customer progress.</p></div>
      ) : filteredConversations.length === 0 ? (
        conversations.length > 0 ? (
          <div className="panel empty-state"><span className="empty-icon">⌕</span><strong>No conversations match these filters</strong><p>Adjust the search or filters to see more results.</p></div>
        ) : (
          <div className="panel empty-state"><span className="empty-icon">✓</span><strong>No incomplete conversations</strong><p>Everyone is currently caught up.</p></div>
        )
      ) : (
        <section className="panel table-panel"><table className="data-table">
          <thead>
            <tr>
              <th>Person</th>
              <th>Channel</th>
              <th>Progress</th>
              <th>Current Question</th>
              <th>Last Updated</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {filteredConversations.map(conversation => (
              <tr key={conversation.id}>
                <td><Link href={navigationHref(`/dashboard/conversations/${conversation.id}`)} className="lead-cell"><span className="avatar">{formatWhatsAppDisplayIdentity(conversation.externalUserId || '').slice(0, 1)}</span><span><strong>{formatWhatsAppDisplayIdentity(conversation.externalUserId || '')}</strong><small>Incomplete enquiry</small></span></Link></td>
                <td>{typeof conversation.channel === 'string' && conversation.channel.trim() ? conversation.channel : '—'}</td>
                <td>
                  {conversation.progress.total > 0 && (
                    <span className="progress-track"><span style={{ width: `${conversation.progress.percentage}%` }} /></span>
                  )}
                  <small className="progress-label">{formatQuestionnaireProgress(conversation.progress)}</small>
                </td>
                <td>{typeof conversation.currentQuestionId === 'string' && conversation.currentQuestionId.trim() ? conversation.currentQuestionId : 'Main menu'}</td>
                <td>{new Date(conversation.updatedAt).toLocaleString()}</td>
                <td><Link href={navigationHref(`/dashboard/conversations/${conversation.id}`)}>View</Link></td>
              </tr>
            ))}
          </tbody>
        </table></section>
      )}
    </div>
  );
}

export default function IncompleteConversations() {
  return (
    <Suspense fallback={<div className="page-container"><div className="skeleton-grid" /></div>}>
      <IncompleteConversationsContent />
    </Suspense>
  );
}
