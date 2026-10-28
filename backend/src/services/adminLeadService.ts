import prisma from '../db/prisma';
import { LeadStatus } from '@prisma/client';
import { createActivity } from './adminActivityService';
import { getQuestionnaireProgress } from '../engine/questionnaireProgress';
import { lockLeadRetentionGroup } from '../db/repositories/retentionLockRepository';
import { getClosedAtForLeadStatusTransition } from './leadStatusTransition';

export interface LeadFilter {
  page?: number;
  limit?: number;
  flowType?: string;
  search?: string;
  status?: AdminLeadStatus;
  city?: string;
  source?: 'whatsapp' | 'simulator';
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortOrder?: 'asc' | 'desc';
}

export const LEAD_STATUSES = [
  'NEW',
  'CONTACTED',
  'QUALIFIED',
  'IN_PROGRESS',
  'ON_HOLD',
  'CONVERTED',
  'NOT_INTERESTED',
  'CLOSED'
] as const;

export type AdminLeadStatus = typeof LEAD_STATUSES[number];

export const LEAD_FLOW_TYPES = ['patent', 'trademark', 'design', 'copyright', 'notsure'] as const;
export const LEAD_SOURCES = ['whatsapp', 'simulator'] as const;
export const LEAD_SORT_FIELDS = ['createdAt', 'name', 'flowType'] as const;
export const LEAD_SORT_ORDERS = ['asc', 'desc'] as const;

function assertValidLeadFilter(filter: LeadFilter): void {
  const page = filter.page ?? 1;
  const limit = filter.limit ?? 20;
  if (!Number.isSafeInteger(page) || page < 1) throw new TypeError('page must be a positive integer');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new TypeError('limit must be an integer between 1 and 100');
  }
  if (filter.status !== undefined && !LEAD_STATUSES.includes(filter.status)) {
    throw new TypeError('status is unsupported');
  }
  if (filter.source !== undefined && !LEAD_SOURCES.includes(filter.source)) {
    throw new TypeError('source is unsupported');
  }
  if (filter.flowType !== undefined && !LEAD_FLOW_TYPES.includes(filter.flowType as typeof LEAD_FLOW_TYPES[number])) {
    throw new TypeError('flowType is unsupported');
  }
  if (filter.sortBy !== undefined && !LEAD_SORT_FIELDS.includes(filter.sortBy as typeof LEAD_SORT_FIELDS[number])) {
    throw new TypeError('sortBy is unsupported');
  }
  if (filter.sortOrder !== undefined && !LEAD_SORT_ORDERS.includes(filter.sortOrder)) {
    throw new TypeError('sortOrder is unsupported');
  }
  for (const [name, value] of [
    ['city', filter.city],
    ['search', filter.search],
    ['dateFrom', filter.dateFrom],
    ['dateTo', filter.dateTo]
  ] as const) {
    if (value !== undefined && typeof value !== 'string') {
      throw new TypeError(`${name} must be a string`);
    }
  }
  const dateFromValue = filter.dateFrom;
  const dateToValue = filter.dateTo;
  const dateFrom = dateFromValue === undefined ? undefined : new Date(dateFromValue);
  const dateTo = dateToValue === undefined ? undefined : new Date(dateToValue);
  const validDate = (value: string, date: Date) => (
    !Number.isNaN(date.getTime())
    && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || date.toISOString().slice(0, 10) === value)
  );
  if (dateFromValue !== undefined && (!dateFrom || !validDate(dateFromValue, dateFrom))) {
    throw new TypeError('dateFrom must be a valid date');
  }
  if (dateToValue !== undefined && (!dateTo || !validDate(dateToValue, dateTo))) {
    throw new TypeError('dateTo must be a valid date');
  }
  if (dateFrom && dateTo && dateFrom > dateTo) {
    throw new TypeError('dateFrom must be before or equal to dateTo');
  }
}

const readableStatus = (status: AdminLeadStatus) =>
  status.toLowerCase().replace(/(^|_)(\w)/g, (_, separator, character) => `${separator ? ' ' : ''}${character.toUpperCase()}`);

export class AdminLeadService {
  async getIncompleteConversations(filter: Pick<LeadFilter, 'dateFrom' | 'dateTo'> = {}) {
    const where: {
      isCompleted: false;
      updatedAt?: { gte?: Date; lt?: Date };
    } = { isCompleted: false };

    if (filter.dateFrom || filter.dateTo) {
      where.updatedAt = {
        ...(filter.dateFrom ? { gte: new Date(filter.dateFrom) } : {}),
        ...(filter.dateTo ? { lt: new Date(filter.dateTo) } : {})
      };
    }

    const conversations = await prisma.conversation.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        channel: true,
        externalUserId: true,
        currentQuestionId: true,
        isCompleted: true,
        createdAt: true,
        updatedAt: true,
        data: true
      }
    });
    return conversations.map(({ data, ...conversation }) => ({
      ...conversation,
      progress: getQuestionnaireProgress(
        conversation.currentQuestionId,
        data as Record<string, unknown>
      )
    }));
  }

  async getIncompleteConversationById(id: string) {
    const conversation = await prisma.conversation.findFirst({
      where: { id, isCompleted: false },
      select: {
        id: true,
        channel: true,
        externalUserId: true,
        currentQuestionId: true,
        isCompleted: true,
        createdAt: true,
        updatedAt: true,
        data: true
      }
    });
    if (!conversation) return null;
    return {
      ...conversation,
      progress: getQuestionnaireProgress(
        conversation.currentQuestionId,
        conversation.data as Record<string, unknown>
      )
    };
  }

  async getLeads(filter: LeadFilter) {
    assertValidLeadFilter(filter);
    const page = filter.page ?? 1;
    const limit = filter.limit ?? 20;

    const skip = (page - 1) * limit;

    const where: any = {};
    if (filter.flowType) {
      where.flowType = filter.flowType;
    }
    if (filter.status) {
      where.status = filter.status;
    }
    if (filter.city) {
      where.city = { contains: filter.city, mode: 'insensitive' };
    }
    if (filter.source) {
      where.conversation = { channel: filter.source };
    }
    if (filter.dateFrom || filter.dateTo) {
      where.createdAt = {
        ...(filter.dateFrom ? { gte: new Date(filter.dateFrom) } : {}),
        ...(filter.dateTo ? { lt: new Date(filter.dateTo) } : {})
      };
    }
    if (filter.search) {
      where.OR = [
        { name: { contains: filter.search, mode: 'insensitive' } },
        { organization: { contains: filter.search, mode: 'insensitive' } },
        { email: { contains: filter.search, mode: 'insensitive' } },
        { mobile: { contains: filter.search, mode: 'insensitive' } },
      ];
    }

    const sortBy = filter.sortBy ?? 'createdAt';
    const sortOrder = filter.sortOrder ?? 'desc';

    const [leads, total] = await Promise.all([
      prisma.lead.findMany({
        where,
        orderBy: [{ [sortBy]: sortOrder }, { createdAt: 'desc' }],
        skip,
        take: limit,
        select: {
          id: true,
          name: true,
          organization: true,
          email: true,
          mobile: true,
          city: true,
          flowType: true,
          preferredComm: true,
          status: true,
          createdAt: true
        }
      }),
      prisma.lead.count({ where })
    ]);

    const leadIds = leads.map(lead => lead.id);
    const [latestActivities, nextFollowUps] = leadIds.length
      ? await Promise.all([
          prisma.activity.groupBy({
            by: ['leadId'],
            where: { leadId: { in: leadIds } },
            _max: { createdAt: true }
          }),
          prisma.followUp.groupBy({
            by: ['leadId'],
            where: { leadId: { in: leadIds }, status: 'PENDING' },
            _min: { scheduledAt: true }
          })
        ])
      : [[], []];
    const latestActivityByLead = new Map(
      latestActivities.map(activity => [activity.leadId, activity._max.createdAt])
    );
    const nextFollowUpByLead = new Map(
      nextFollowUps.map(followUp => [followUp.leadId, followUp._min.scheduledAt])
    );

    return {
      leads: leads.map(lead => ({
        ...lead,
        lastActivityAt: latestActivityByLead.get(lead.id) ?? null,
        nextFollowUpAt: nextFollowUpByLead.get(lead.id) ?? null
      })),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit)
      }
    };
  }

  async getLeadById(id: string) {
    return prisma.lead.findUnique({
      where: { id },
      select: {
        id: true,
        conversationId: true,
        name: true,
        organization: true,
        email: true,
        mobile: true,
        city: true,
        preferredComm: true,
        phoneCallTime: true,
        flowType: true,
        status: true,
        answers: true,
        createdAt: true,
        conversation: {
          select: {
            leads: {
              where: { id: { not: id } },
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                name: true,
                flowType: true,
                status: true,
                createdAt: true
              }
            }
          }
        }
      }
    });
  }

  async updateLeadStatus(id: string, status: AdminLeadStatus) {
    return prisma.$transaction(async (tx) => {
      const conversationId = await lockLeadRetentionGroup(tx, id);
      if (!conversationId) {
        const error = new Error('Lead not found');
        (error as Error & { code?: string }).code = 'P2025';
        throw error;
      }
      const existing = await tx.lead.findUnique({
        where: { id },
        select: { status: true, closedAt: true }
      });
      if (!existing) {
        const error = new Error('Lead not found');
        (error as Error & { code?: string }).code = 'P2025';
        throw error;
      }
      const changedAt = new Date();
      const closedAt = getClosedAtForLeadStatusTransition(
        existing.status,
        status as LeadStatus,
        existing.closedAt,
        changedAt
      );
      const lead = await tx.lead.update({
        where: { id },
        data: { status: status as LeadStatus, closedAt },
        select: {
          id: true,
          conversationId: true,
          name: true,
          organization: true,
          email: true,
          mobile: true,
          city: true,
          preferredComm: true,
          phoneCallTime: true,
          flowType: true,
          status: true,
          answers: true,
          createdAt: true
        }
      });
      if (existing.status !== status) {
        await createActivity(
          tx,
          id,
          'LEAD_STATUS_CHANGED',
          `Status changed to ${readableStatus(status)}`,
          changedAt
        );
      }
      return lead;
    });
  }

  async getStats(filter: Pick<LeadFilter, 'dateFrom' | 'dateTo'> = {}) {
    const where = filter.dateFrom || filter.dateTo
      ? {
          createdAt: {
            ...(filter.dateFrom ? { gte: new Date(filter.dateFrom) } : {}),
            ...(filter.dateTo ? { lt: new Date(filter.dateTo) } : {})
          }
        }
      : {};

    const [totalLeads, byStatus, byFlowType] = await Promise.all([
      prisma.lead.count({ where }),
      prisma.lead.groupBy({
        by: ['status'],
        where,
        _count: true
      }),
      prisma.lead.groupBy({
        by: ['flowType'],
        where,
        _count: true
      })
    ]);

    return {
      totalLeads,
      byStatus: byStatus.reduce((acc, curr) => {
        acc[curr.status] = curr._count;
        return acc;
      }, {} as Partial<Record<AdminLeadStatus, number>>),
      byFlowType: byFlowType.reduce((acc, curr) => {
        acc[curr.flowType] = curr._count;
        return acc;
      }, {} as Record<string, number>)
    };
  }
}

export const adminLeadService = new AdminLeadService();
