"use client";

import { FormEvent, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { fetchApi, getApiErrorMessage } from '@/lib/api';
import { FollowUp, Lead, LeadsResponse } from '@/types';
import DateTimePicker from '@/components/DateTimePicker';
import CustomSelect from '@/components/CustomSelect';
import DatePicker from '@/components/DatePicker';
import { useDashboardDateFilter } from '@/hooks/useDashboardDateFilter';
import { formatBusinessDateTime, getBusinessDayBounds, getFollowUpLeadId, getFollowUpLeadSelection, isSameBusinessDay } from '@/lib/dashboardDateRange';
import { instantToIstWallClock, istWallClockToISOString } from '@/lib/followUpDateTime';

const FOLLOW_UP_SECTIONS = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'completed', label: 'Completed' },
  { key: 'cancelled', label: 'Cancelled' }
] as const;

type FollowUpSectionKey = typeof FOLLOW_UP_SECTIONS[number]['key'];

function timestampValue(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function sortFollowUpsNewestFirst(
  followUps: FollowUp[],
  getTimestamp: (followUp: FollowUp) => number | undefined
): FollowUp[] {
  return followUps
    .map((followUp, index) => ({ followUp, index, timestamp: getTimestamp(followUp) }))
    .sort((first, second) => {
      if (first.timestamp === undefined) return second.timestamp === undefined
        ? first.index - second.index
        : 1;
      if (second.timestamp === undefined) return -1;
      return second.timestamp - first.timestamp || first.index - second.index;
    })
    .map(({ followUp }) => followUp);
}

function FollowUpStatusIcon({ status }: { status: FollowUpSectionKey }) {
  const paths: Record<FollowUpSectionKey, string> = {
    overdue: 'M10 2.75 1.8 17h16.4L10 2.75Zm0 4.75v4.25m0 2.75h.01',
    today: 'M6.5 2.75v2.5m7-2.5v2.5M3 8h14m-12.5-3h11A1.5 1.5 0 0 1 17 6.5v9A1.5 1.5 0 0 1 15.5 17h-11A1.5 1.5 0 0 1 3 15.5v-9A1.5 1.5 0 0 1 4.5 5Z',
    upcoming: 'M10 2.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15Zm0 4v4l2.75 1.75',
    completed: 'M10 2.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15Zm-3.5 7.5 2.5 2.5 5-5',
    cancelled: 'M10 2.5a7.5 7.5 0 1 0 0 15 7.5 7.5 0 0 0 0-15ZM7.5 7.5l5 5m0-5-5 5'
  };

  return (
    <svg className="followups-status-icon" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d={paths[status]} />
    </svg>
  );
}

function getInitials(name: string) {
  const clean = name.replace(/^(Dr\.|Mr\.|Ms\.|Mrs\.|Prof\.)\s*/i, '').trim();
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'LE';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function formatFollowUpDate(dateStr: string) {
  return formatBusinessDateTime(dateStr, new Date());
}

function getDateTone(scheduledAt: string, isPending: boolean) {
  if (!isPending) return 'neutral';
  const time = new Date(scheduledAt).getTime();
  const now = new Date();
  if (time < now.getTime()) return 'overdue';
  if (isSameBusinessDay(scheduledAt, now)) return 'today';
  return 'upcoming';
}

export function getFollowUpGroups(
  followUps: FollowUp[],
  todayFollowUps: FollowUp[],
  now: Date
) {
  const nowTime = now.getTime();
  return {
    today: sortFollowUpsNewestFirst(todayFollowUps.filter(item => item.status === 'PENDING'
      && timestampValue(item.scheduledAt) !== undefined
      && isSameBusinessDay(item.scheduledAt, now)
      && new Date(item.scheduledAt).getTime() >= nowTime), item => timestampValue(item.scheduledAt)),
    upcoming: sortFollowUpsNewestFirst(followUps.filter(item => item.status === 'PENDING'
      && new Date(item.scheduledAt).getTime() >= nowTime
      && !isSameBusinessDay(item.scheduledAt, now)), item => timestampValue(item.scheduledAt)),
    overdue: sortFollowUpsNewestFirst(followUps.filter(item => item.status === 'PENDING'
      && new Date(item.scheduledAt).getTime() < nowTime), item => timestampValue(item.scheduledAt)),
    completed: sortFollowUpsNewestFirst(
      followUps.filter(item => item.status === 'COMPLETED'),
      item => timestampValue(item.completedAt) ?? timestampValue(item.scheduledAt)
    ),
    cancelled: sortFollowUpsNewestFirst(
      followUps.filter(item => item.status === 'CANCELLED'),
      item => timestampValue(item.updatedAt) ?? timestampValue(item.scheduledAt)
    )
  };
}

export function reconcileTodayFollowUps(
  todayFollowUps: FollowUp[],
  updatedFollowUp: FollowUp,
  now: Date
): FollowUp[] {
  const withoutUpdated = todayFollowUps.filter(item => item.id !== updatedFollowUp.id);
  const isPendingToday = updatedFollowUp.status === 'PENDING'
    && new Date(updatedFollowUp.scheduledAt).getTime() >= now.getTime()
    && isSameBusinessDay(updatedFollowUp.scheduledAt, now);
  return isPendingToday ? [...withoutUpdated, updatedFollowUp] : withoutUpdated;
}

export async function applySuccessfulFollowUpMutation(
  mutate: () => Promise<FollowUp>,
  onSuccess: (updatedFollowUp: FollowUp) => void,
  refresh: () => Promise<void>
): Promise<void> {
  const updatedFollowUp = await mutate();
  onSuccess(updatedFollowUp);
  await refresh();
}

export class LatestRequestGuard {
  private generation = 0;

  start() {
    this.generation += 1;
    return this.generation;
  }

  isCurrent(generation: number) {
    return generation === this.generation;
  }

  invalidate() {
    this.generation += 1;
  }
}

function FollowUpCard({
  followUp,
  navigationHref,
  onAction,
  onReschedule
}: {
  followUp: FollowUp;
  navigationHref: (path: string) => string;
  onAction: (id: string, action: 'complete' | 'cancel') => void;
  onReschedule: (id: string, scheduledAt: string, note: string) => void;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [date, setDate] = useState(instantToIstWallClock(followUp.scheduledAt) || '');
  const [dateError, setDateError] = useState('');
  const [note, setNote] = useState(followUp.note);

  const isPending = followUp.status === 'PENDING';
  const isOverdue = isPending && new Date(followUp.scheduledAt).getTime() < Date.now();
  const dateTone = getDateTone(followUp.scheduledAt, isPending);

  const handleSave = () => {
    if (!date || !note.trim()) return;
    const scheduledAt = istWallClockToISOString(date, followUp.scheduledAt);
    if (!scheduledAt) {
      setDateError('Select a valid date and time in India Standard Time.');
      return;
    }
    onReschedule(followUp.id, scheduledAt, note.trim());
    setIsEditing(false);
    setDateError('');
  };

  const handleDiscard = () => {
    setDate(instantToIstWallClock(followUp.scheduledAt) || '');
    setDateError('');
    setNote(followUp.note);
    setIsEditing(false);
  };

  const leadName = followUp.lead?.name || 'Unnamed lead';
  const leadOrg = followUp.lead?.organization || '';
  const initials = getInitials(leadName);

  return (
    <article className={`followup-ticket tone-${dateTone} ${isPending ? 'is-pending' : 'is-resolved'}`}>
      {/* 1. Top Status Bar: Urgency Pill + Cancel link */}
      <div className="ticket-top-bar">
        <div className={`ticket-urgency-pill tone-${dateTone}`}>
          {isOverdue && (
            <span className="overdue-tag-wrap">
              <svg className="overdue-symbol-icon" width="13" height="13" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" />
              </svg>
              <span>Overdue</span>
              <span className="overdue-sep">·</span>
            </span>
          )}
          <span className="urgency-date-text">
            {formatFollowUpDate(followUp.scheduledAt)}
          </span>
        </div>

        {isPending && (
          <button
            type="button"
            className="btn-cancel-link"
            title="Cancel this follow-up"
            onClick={() => onAction(followUp.id, 'cancel')}
          >
            Cancel
          </button>
        )}
      </div>

      {/* 2. Client Identity (Full width, no cramped truncation) */}
      <div className="ticket-client-row">
        <div className={`client-avatar tone-${dateTone}`} aria-hidden="true">
          {initials}
        </div>
        <div className="client-info">
          <Link
            href={navigationHref(`/dashboard/leads/${followUp.lead?.id || followUp.leadId}`)}
            className="client-name"
            title={`View profile for ${leadName}`}
          >
            {leadName}
          </Link>
          {leadOrg && (
            <div className="client-org">
              <svg className="org-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path fillRule="evenodd" d="M4 4a2 2 0 012-2h8a2 2 0 012 2v12a1 1 0 110 2h-3a1 1 0 01-1-1v-2a1 1 0 00-1-1H9a1 1 0 00-1 1v2a1 1 0 01-1 1H4a1 1 0 110-2V4zm3 1a1 1 0 000 2h6a1 1 0 100-2H7zm0 4a1 1 0 000 2h6a1 1 0 100-2H7zm0 4a1 1 0 100 2h6a1 1 0 100-2H7z" clipRule="evenodd" />
              </svg>
              <span>{leadOrg}</span>
            </div>
          )}
        </div>
      </div>

      {!isEditing ? (
        <>
          {/* 3. Task Note Box */}
          <div className="ticket-task-card">
            <div className="task-card-header">
              <svg className="task-card-icon" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M9 2a1 1 0 000 2h2a1 1 0 100-2H9z" />
                <path fillRule="evenodd" d="M4 5a2 2 0 012-2 3 3 0 003 3h2a3 3 0 003-3 2 2 0 012 2v11a2 2 0 01-2 2H6a2 2 0 01-2-2V5zm3 4a1 1 0 000 2h.01a1 1 0 100-2H7zm3 0a1 1 0 000 2h3a1 1 0 100-2h-3zm-3 4a1 1 0 100 2h.01a1 1 0 100-2H7zm3 0a1 1 0 100 2h3a1 1 0 100-2h-3z" clipRule="evenodd" />
              </svg>
              <span className="task-card-tag">Follow-up Task</span>
            </div>
            <p className="task-card-note">{followUp.note}</p>
          </div>

          {/* 4. Action Row */}
          {isPending ? (
            <div className="ticket-action-bar">
              <button
                type="button"
                className="btn-complete-action"
                onClick={() => onAction(followUp.id, 'complete')}
              >
                <svg className="btn-action-icon" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                </svg>
                <span>Complete</span>
              </button>
              <button
                type="button"
                className="btn-reschedule-action"
                onClick={() => setIsEditing(true)}
              >
                <svg className="btn-action-icon" viewBox="0 0 20 20" fill="currentColor">
                  <path fillRule="evenodd" d="M6 2a1 1 0 00-1 1v1H4a2 2 0 00-2 2v10a2 2 0 002 2h12a2 2 0 002-2V6a2 2 0 00-2-2h-1V3a1 1 0 10-2 0v1H7V3a1 1 0 00-1-1zm0 5a1 1 0 000 2h8a1 1 0 100-2H6z" clipRule="evenodd" />
                </svg>
                <span>Reschedule</span>
              </button>
            </div>
          ) : (
            <div className="ticket-resolved-bar">
              {followUp.status === 'COMPLETED' ? (
                <span className="resolved-status-badge completed">
                  <svg className="resolved-status-icon" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" />
                  </svg>
                  <span>Completed</span>
                </span>
              ) : (
                <span className="resolved-status-badge cancelled">
                  <svg className="resolved-status-icon" viewBox="0 0 20 20" fill="currentColor">
                    <path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" />
                  </svg>
                  <span>Cancelled</span>
                </span>
              )}
            </div>
          )}
        </>
      ) : (
        /* In-line Reschedule Form */
        <div className="ticket-reschedule-panel">
          <div className="reschedule-field">
            <label>New date & time</label>
            <DateTimePicker
              value={date}
              onChange={val => {
                setDate(val);
                setDateError('');
              }}
              placeholder="Select new date & time"
            />
            {dateError && <p className="error-text" role="alert">{dateError}</p>}
          </div>
          <div className="reschedule-field">
            <label>Updated task note</label>
            <textarea
              value={note}
              onChange={event => setNote(event.target.value)}
              rows={3}
              className="reschedule-textarea"
              placeholder="What should the team follow up on?"
            />
          </div>
          <div className="reschedule-buttons-row">
            <button
              type="button"
              className="btn-save-reschedule"
              disabled={!date || !note.trim()}
              onClick={handleSave}
            >
              Save changes
            </button>
            <button
              type="button"
              className="btn-discard-reschedule"
              onClick={handleDiscard}
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

function FollowUpsPageContent() {
  const { bounds, inputs, hasOverride, setDate, clearOverride, navigationHref } = useDashboardDateFilter();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const pageFilter = searchParams.get('filter');
  const requestedTab = searchParams.get('tab');
  const requestedLeadId = getFollowUpLeadId(searchParams);
  const selectedStatus = FOLLOW_UP_SECTIONS.find(section => section.key === requestedTab)?.key
    ?? (pageFilter === 'today' ? 'today' : pageFilter === 'overdue' ? 'overdue' : 'upcoming');
  const [followUps, setFollowUps] = useState<FollowUp[]>([]);
  const [todayFollowUps, setTodayFollowUps] = useState<FollowUp[]>([]);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [loading, setLoading] = useState(true);
  const [formLoading, setFormLoading] = useState(true);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [leadId, setLeadId] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');
  const [note, setNote] = useState('');
  const loadGeneration = useRef(new LatestRequestGuard());

  const load = useCallback(async () => {
    const generation = loadGeneration.current.start();
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (bounds.dateFrom) params.set('dateFrom', bounds.dateFrom);
      if (bounds.dateTo) params.set('dateTo', bounds.dateTo);
      const query = params.toString();
      const todayBounds = getBusinessDayBounds(new Date());
      const todayParams = new URLSearchParams({ filter: 'upcoming' });
      if (todayBounds.dateFrom) todayParams.set('dateFrom', todayBounds.dateFrom);
      if (todayBounds.dateTo) todayParams.set('dateTo', todayBounds.dateTo);
      const [data, todayData] = await Promise.all([
        fetchApi(`/admin/follow-ups${query ? `?${query}` : ''}`),
        fetchApi(`/admin/follow-ups?${todayParams.toString()}`)
      ]);
      if (!loadGeneration.current.isCurrent(generation)) return;
      setFollowUps(data.followUps || []);
      setTodayFollowUps(todayData.followUps || []);
    } catch (error) {
      if (loadGeneration.current.isCurrent(generation)) {
        setError(getApiErrorMessage(error, 'We could not load follow-ups. Please try again.'));
      }
    } finally {
      if (loadGeneration.current.isCurrent(generation)) setLoading(false);
    }
  }, [bounds.dateFrom, bounds.dateTo]);

  const loadRef = useRef(load);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    const generationGuard = loadGeneration.current;
    void load();
    return () => generationGuard.invalidate();
  }, [load]);

  useEffect(() => {
    const loadLeads = async () => {
      try {
        const data: LeadsResponse = await fetchApi('/admin/leads?page=1&limit=100');
        const availableLeads = data.leads || [];
        setLeads(availableLeads);
        const selectedLead = getFollowUpLeadSelection(requestedLeadId, availableLeads);
        if (requestedLeadId) {
          if (selectedLead?.id === requestedLeadId) {
            setLeadId(selectedLead.id);
          } else {
            try {
              const selected = await fetchApi(`/admin/leads/${encodeURIComponent(requestedLeadId)}`);
              setLeads(current => [selected.lead, ...current.filter(lead => lead.id !== selected.lead.id)]);
              setLeadId(selected.lead.id);
            } catch {
              setFormError('The selected lead could not be loaded. Select a lead to continue.');
              if (availableLeads[0]) setLeadId(availableLeads[0].id);
            }
          }
        } else if (selectedLead) {
          setLeadId(selectedLead.id);
        }
      } catch (error) {
        setFormError(getApiErrorMessage(error, 'Leads could not be loaded, so a follow-up cannot be created yet.'));
      } finally {
        setFormLoading(false);
      }
    };
    void loadLeads();
  }, [requestedLeadId]);

  const groupedFollowUps = useMemo(
    () => getFollowUpGroups(followUps, todayFollowUps, new Date()),
    [followUps, todayFollowUps]
  );

  const selectStatus = (status: FollowUpSectionKey) => {
    const next = new URLSearchParams(searchParams.toString());
    next.set('tab', status);
    if (status === 'today' || status === 'overdue') next.set('filter', status);
    else next.delete('filter');
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };

  const createFollowUp = async (event: FormEvent) => {
    event.preventDefault();
    setFormError('');
    const scheduledAtInstant = istWallClockToISOString(scheduledAt);
    if (!scheduledAtInstant) {
      setFormError('Select a valid date and time in India Standard Time.');
      return;
    }
    try {
      await fetchApi('/admin/follow-ups', {
        method: 'POST',
        body: JSON.stringify({ leadId, scheduledAt: scheduledAtInstant, note })
      });
      await loadRef.current();
      setScheduledAt('');
      setNote('');
    } catch (error) {
      setFormError(getApiErrorMessage(error, 'We could not create the follow-up. Check the details and try again.'));
    }
  };

  const action = async (id: string, actionName: 'complete' | 'cancel') => {
    try {
      await applySuccessfulFollowUpMutation(
        async () => {
          const data = await fetchApi(`/admin/follow-ups/${id}/${actionName}`, { method: 'POST' });
          return data.followUp;
        },
        updatedFollowUp => {
          const reconciledAt = new Date();
          setTodayFollowUps(current => reconcileTodayFollowUps(current, updatedFollowUp, reconciledAt));
          setFollowUps(current => current.map(item => item.id === id ? updatedFollowUp : item));
        },
        () => loadRef.current()
      );
    } catch (error) {
      setError(getApiErrorMessage(error, 'The follow-up could not be updated. Please try again.'));
    }
  };

  const reschedule = async (id: string, nextDate: string, updatedNote: string) => {
    try {
      await applySuccessfulFollowUpMutation(
        async () => {
          const data = await fetchApi(`/admin/follow-ups/${id}`, {
            method: 'PATCH',
            body: JSON.stringify({ scheduledAt: nextDate, note: updatedNote })
          });
          return data.followUp;
        },
        updatedFollowUp => {
          const reconciledAt = new Date();
          setTodayFollowUps(current => reconcileTodayFollowUps(current, updatedFollowUp, reconciledAt));
          setFollowUps(current => current.map(item => item.id === id ? updatedFollowUp : item));
        },
        () => loadRef.current()
      );
    } catch (error) {
      setError(getApiErrorMessage(error, 'The follow-up could not be rescheduled. Please try again.'));
    }
  };

  const selectedSection = FOLLOW_UP_SECTIONS.find(section => section.key === selectedStatus)
    ?? FOLLOW_UP_SECTIONS[2];
  const selectedItems = groupedFollowUps[selectedStatus];

  const leadOptions = useMemo(
    () =>
      leads.map(lead => ({
        value: lead.id,
        label: lead.name || 'Unnamed lead',
        sublabel: lead.organization ? `(${lead.organization})` : undefined
      })),
    [leads]
  );

  return (
    <div className="page-container followups-clean-page">
      <header className="page-header">
        <div className="followups-heading-copy">
          <p className="eyebrow">Workspace</p>
          <h1>Follow-ups</h1>
          <p className="page-subtitle">Keep track of client conversations and scheduled reminders.</p>
        </div>
        <div className="followups-date-filter">
          <div className="followups-date-controls">
            <div className="leads-filter-col">
              <label className="leads-filter-label">From</label>
              <DatePicker value={inputs.dateFrom} onChange={value => setDate('dateFrom', value)} placeholder="From date" />
            </div>
            <div className="leads-filter-col">
              <label className="leads-filter-label">To</label>
              <DatePicker value={inputs.dateTo} onChange={value => setDate('dateTo', value)} placeholder="To date" align="right" />
            </div>
            {hasOverride && <button type="button" className="leads-reset-btn" onClick={clearOverride}>Use Dashboard date range</button>}
          </div>
          {selectedStatus === 'today' && (
            <p className="followups-date-note">
              Today shortcut uses the Asia/Kolkata calendar day, independent of this date range.
            </p>
          )}
        </div>
      </header>

      {/* Schedule a reminder panel */}
      <section className="schedule-box">
        <div className="schedule-header">
          <h2>Schedule a reminder</h2>
          <p className="schedule-subtext">Set a reminder to follow up with any client on time.</p>
        </div>
        <form onSubmit={createFollowUp} className="schedule-form-grid">
          <div className="form-item">
            <label>Lead / Client</label>
            <CustomSelect
              required
              disabled={formLoading}
              value={leadId}
              onChange={val => setLeadId(val)}
              options={leadOptions}
              placeholder="Select a lead"
            />
          </div>

          <div className="form-item">
            <label>Date & Time</label>
            <DateTimePicker
              required
              value={scheduledAt}
              onChange={val => setScheduledAt(val)}
              placeholder="Select date & time"
            />
          </div>

          <div className="form-item note-grow">
            <label>Follow-up Note</label>
            <input
              required
              value={note}
              onChange={event => setNote(event.target.value)}
              placeholder="e.g. Call to share registration details or quote"
              className="simple-input"
            />
          </div>

          <button
            className="btn-create"
            type="submit"
            disabled={formLoading || !leadId || !scheduledAt || !note.trim()}
          >
            + Add follow-up
          </button>
        </form>
        {formError && <div className="alert error-panel" role="alert">{formError}</div>}
      </section>

      {error && (
        <div className="alert error-panel" role="alert">
          <span>{error}</span>
          <button className="button subtle" onClick={load}>Retry</button>
        </div>
      )}

      {loading ? (
        <div className="panel empty-state">Loading follow-ups...</div>
      ) : (
        <div className="followups-status-content">
          <div className="followups-status-tabs" role="group" aria-label="Follow-up status">
            {FOLLOW_UP_SECTIONS.map(section => (
              <button
                key={section.key}
                type="button"
                className={`followups-status-tab status-${section.key}${selectedStatus === section.key ? ' is-selected' : ''}`}
                aria-pressed={selectedStatus === section.key}
                onClick={() => selectStatus(section.key)}
              >
                <FollowUpStatusIcon status={section.key} />
                <span>{section.label}</span>
                <span className="followups-status-count">{groupedFollowUps[section.key].length}</span>
              </button>
            ))}
          </div>

          <section className="followup-simple-section" aria-labelledby="selected-followups-heading">
            <div className="section-title-bar">
              <h2 id="selected-followups-heading">{selectedSection.label}</h2>
            </div>
            {selectedItems.length === 0 ? (
              <div className="section-empty-box">No {selectedSection.label.toLowerCase()} follow-ups.</div>
            ) : (
              <div className="followup-grid">
                {selectedItems.map(item => (
                  <FollowUpCard
                    key={item.id}
                    followUp={item}
                    navigationHref={navigationHref}
                    onAction={action}
                    onReschedule={reschedule}
                  />
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

export default function FollowUpsPage() {
  return (
    <Suspense fallback={<div className="page-container"><div className="skeleton-grid" /></div>}>
      <FollowUpsPageContent />
    </Suspense>
  );
}
