import { FollowUpStatus } from '@prisma/client';
import prisma from '../db/prisma';
import { createActivity } from './adminActivityService';
import { lockLeadRetentionGroup } from '../db/repositories/retentionLockRepository';

export const FOLLOW_UP_STATUSES = ['PENDING', 'COMPLETED', 'CANCELLED'] as const;
export type AdminFollowUpStatus = typeof FOLLOW_UP_STATUSES[number];

export class FollowUpStatusConflictError extends Error {
  constructor() {
    super('Follow-up status transition is not allowed');
    this.name = 'FollowUpStatusConflictError';
  }
}

export type FollowUpFilter = 'upcoming' | 'overdue' | 'completed';

export interface FollowUpInput {
  leadId: string;
  scheduledAt: Date;
  note: string;
}

export interface FollowUpDateRange {
  dateFrom?: string;
  dateTo?: string;
}

const followUpSelect = {
  id: true,
  leadId: true,
  scheduledAt: true,
  note: true,
  status: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
  lead: {
    select: {
      id: true,
      name: true,
      organization: true
    }
  }
} as const;

export class AdminFollowUpService {
  async list(filter?: FollowUpFilter, leadId?: string, dateRange: FollowUpDateRange = {}) {
    const now = new Date();
    const where: Record<string, unknown> = {};
    const scheduledAt: { gte?: Date; lt?: Date } = {};

    if (leadId) where.leadId = leadId;
    if (filter === 'completed') {
      where.status = FollowUpStatus.COMPLETED;
    } else if (filter === 'upcoming') {
      where.status = FollowUpStatus.PENDING;
      scheduledAt.gte = now;
    } else if (filter === 'overdue') {
      where.status = FollowUpStatus.PENDING;
      scheduledAt.lt = now;
    }

    if (dateRange.dateFrom) {
      const dateFrom = new Date(dateRange.dateFrom);
      if (!scheduledAt.gte || dateFrom > scheduledAt.gte) scheduledAt.gte = dateFrom;
    }
    if (dateRange.dateTo) {
      const dateTo = new Date(dateRange.dateTo);
      if (!scheduledAt.lt || dateTo < scheduledAt.lt) scheduledAt.lt = dateTo;
    }
    if (Object.keys(scheduledAt).length) where.scheduledAt = scheduledAt;

    return prisma.followUp.findMany({
      where,
      orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'asc' }],
      select: followUpSelect
    });
  }

  async findById(id: string) {
    return prisma.followUp.findUnique({ where: { id }, select: followUpSelect });
  }

  async create(input: FollowUpInput) {
    return prisma.$transaction(async (tx) => {
      if (!await lockLeadRetentionGroup(tx, input.leadId)) return null;
      const followUp = await tx.followUp.create({
        data: {
          leadId: input.leadId,
          scheduledAt: input.scheduledAt,
          note: input.note,
        },
        select: followUpSelect
      });
      await createActivity(tx, input.leadId, 'FOLLOW_UP_CREATED', 'Follow-up scheduled');
      return followUp;
    });
  }

  async update(id: string, data: { scheduledAt?: Date; note?: string }) {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.followUp.findUnique({
          where: { id },
          select: { leadId: true, scheduledAt: true, note: true }
        });
        if (!existing) return null;
        if (!await lockLeadRetentionGroup(tx, existing.leadId)) return null;
        const current = await tx.followUp.findUnique({
          where: { id },
          select: { leadId: true, scheduledAt: true, note: true }
        });
        if (!current) return null;
        const followUp = await tx.followUp.update({ where: { id }, data, select: followUpSelect });
        const scheduledChanged = data.scheduledAt
          && data.scheduledAt.getTime() !== current.scheduledAt.getTime();
        const noteChanged = data.note !== undefined && data.note !== current.note;
        if (scheduledChanged || noteChanged) {
          const changes = [
            scheduledChanged
              ? `from ${current.scheduledAt.toISOString()} to ${data.scheduledAt!.toISOString()}`
              : undefined,
            noteChanged ? 'note changed' : undefined
          ].filter(Boolean).join('; ');
          await createActivity(
            tx,
            current.leadId,
            'FOLLOW_UP_RESCHEDULED',
            `Follow-up rescheduled${changes ? ` (${changes})` : ''}`
          );
        }
        return followUp;
      });
    } catch (error: any) {
      if (error?.code === 'P2025') return null;
      throw error;
    }
  }

  async setStatus(id: string, status: AdminFollowUpStatus) {
    try {
      return await prisma.$transaction(async (tx) => {
        const existing = await tx.followUp.findUnique({ where: { id }, select: { leadId: true, status: true } });
        if (!existing) return null;
        if (!await lockLeadRetentionGroup(tx, existing.leadId)) return null;
        const currentExisting = await tx.followUp.findUnique({
          where: { id },
          select: { leadId: true, status: true }
        });
        if (!currentExisting) return null;
        if (status === FollowUpStatus.PENDING) throw new FollowUpStatusConflictError();
        if (currentExisting.status !== FollowUpStatus.PENDING) throw new FollowUpStatusConflictError();

        const updated = await tx.followUp.updateMany({
          where: { id, status: FollowUpStatus.PENDING },
          data: {
            status: status as FollowUpStatus,
            completedAt: status === 'COMPLETED' ? new Date() : null
          }
        });
        if (updated.count === 0) {
          const current = await tx.followUp.findUnique({ where: { id }, select: { status: true } });
          if (!current) return null;
          throw new FollowUpStatusConflictError();
        }

        const followUp = await tx.followUp.findUnique({ where: { id }, select: followUpSelect });
        if (!followUp) return null;
        const type = status === 'COMPLETED' ? 'FOLLOW_UP_COMPLETED' : 'FOLLOW_UP_CANCELLED';
        const description = status === 'COMPLETED' ? 'Follow-up completed' : 'Follow-up cancelled';
        await createActivity(tx, currentExisting.leadId, type, description);
        return followUp;
      });
    } catch (error: any) {
      if (error?.code === 'P2025') return null;
      throw error;
    }
  }
}

export const adminFollowUpService = new AdminFollowUpService();
