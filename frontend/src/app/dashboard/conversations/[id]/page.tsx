"use client";

import { Suspense, useEffect, useState, use } from 'react';
import { IncompleteConversation } from '@/types';
import { fetchApi } from '@/lib/api';
import { formatWhatsAppDisplayIdentity } from '@/lib/formatters';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { dashboardNavigationHref, parseDashboardRange } from '@/lib/dashboardDateRange';

function labelFor(key: string) {
  return key.replace(/^shared_/, '').replace(/_/g, ' ').replace(/\b\w/g, character => character.toUpperCase());
}

function IncompleteConversationDetailContent({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const range = parseDashboardRange(searchParams.get('range'));
  const backHref = dashboardNavigationHref('/dashboard/conversations', range, pathname, query);
  const [conversation, setConversation] = useState<IncompleteConversation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  useEffect(() => {
    const loadConversation = async () => {
      try {
        const data = await fetchApi(`/admin/conversations/${id}`);
        setConversation(data.conversation);
      } catch {
        setConversation(null);
        setError('This conversation could not be loaded.');
      } finally { setLoading(false); }
    };
    void loadConversation();
  }, [id]);

  if (loading) return <div className="page-container"><div className="panel empty-state">Loading conversation...</div></div>;
  if (!conversation) return <div className="page-container"><div className="panel empty-state"><strong>{error || 'Conversation not found'}</strong><p>It may have been completed or removed.</p></div></div>;

  const decodedAnswers = conversation.decodedAnswers ?? [];
  const progressAvailable = Number.isFinite(conversation.progress.total) &&
    conversation.progress.total > 0 &&
    Number.isFinite(conversation.progress.percentage);

  return <div className="page-container formal-lead-page incomplete-conversation-detail">
    <div className="formal-breadcrumb-row">
      <Link href={backHref} className="formal-back-link">
        <span aria-hidden="true">←</span>
        <span>Back to incomplete conversations</span>
      </Link>
    </div>

    <div className="formal-header-card">
      <div className="formal-header-main">
        <div className="formal-avatar">{formatWhatsAppDisplayIdentity(conversation.externalUserId).slice(0, 1) || '—'}</div>
        <div className="formal-header-details">
          <div className="formal-meta-line-top">
            <span className="formal-status-tag">Waiting for customer</span>
          </div>
          <h1 className="formal-lead-title">{formatWhatsAppDisplayIdentity(conversation.externalUserId)}</h1>
        </div>
      </div>
    </div>

    <div className="incomplete-conversation-detail-content">
      <section className="formal-panel">
        <div className="formal-panel-header">
          <div>
            <h2 className="formal-panel-title">Conversation Summary</h2>
            <p className="formal-panel-desc">Current status and customer activity</p>
          </div>
        </div>
        <div className="formal-divider" />
        <div className="formal-spec-grid">
          <div className="formal-spec-col">
            <div className="formal-spec-row">
              <span className="formal-spec-key">Channel</span>
              <span className="formal-spec-val">{conversation.channel || '—'}</span>
            </div>
            <div className="formal-spec-row">
              <span className="formal-spec-key">Started</span>
              <span className="formal-spec-val">{new Date(conversation.createdAt).toLocaleString()}</span>
            </div>
            <div className="formal-spec-row">
              <span className="formal-spec-key">Last activity</span>
              <span className="formal-spec-val">{new Date(conversation.updatedAt).toLocaleString()}</span>
            </div>
          </div>
          <div className="formal-spec-col">
            <div className="formal-spec-row">
              <span className="formal-spec-key">Current question</span>
              <span className="formal-spec-val">{labelFor(conversation.currentQuestionId || 'main_menu')}</span>
            </div>
            <div className="formal-spec-row">
              <span className="formal-spec-key">Progress</span>
              <span className="formal-spec-val">
                {!progressAvailable ? (
                  'Progress unavailable'
                ) : (
                  <>
                    <span className="progress-track detail-progress">
                      <span style={{ width: `${conversation.progress.percentage}%` }} />
                    </span>
                    <small>{conversation.progress.answered} of {conversation.progress.total} questions ({conversation.progress.percentage}%)</small>
                  </>
                )}
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="formal-panel">
        <div className="formal-panel-header">
          <div>
            <h2 className="formal-panel-title">Collected Enquiry Details</h2>
            <p className="formal-panel-desc">Recorded responses from the customer conversation</p>
          </div>
          <span className="formal-count-badge">{decodedAnswers.length} Responses</span>
        </div>
        <div className="formal-divider" />
        {decodedAnswers.length > 0 ? (
          <div className="formal-qa-list">
            {decodedAnswers.map((answer, index) => {
              const answerValue = answer.displayValue || answer.rawValue || '—';
              return (
                <div className="formal-qa-item" key={`${answer.questionId}-${index}`}>
                  <div className="formal-qa-header">
                    <span className="formal-qa-label">{answer.questionLabel}</span>
                  </div>
                  <div className="formal-qa-body">{answerValue}</div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="formal-empty-box">
            <p>No questionnaire responses on file for this conversation.</p>
          </div>
        )}
      </section>
    </div>
  </div>;
}

export default function IncompleteConversationDetail({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<div className="page-container"><div className="panel empty-state">Loading conversation...</div></div>}>
      <IncompleteConversationDetailContent params={params} />
    </Suspense>
  );
}
