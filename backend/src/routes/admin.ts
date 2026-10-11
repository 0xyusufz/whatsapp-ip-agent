import { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { env } from '../config/env';
import { authService } from '../services/authService';
import { verifyAuthCookie, verifyRequestOrigin } from '../middleware/auth';
import {
  adminLeadService,
  LeadFilter,
  LEAD_STATUSES,
  LEAD_FLOW_TYPES,
  LEAD_SOURCES,
  LEAD_SORT_FIELDS,
  LEAD_SORT_ORDERS,
  AdminLeadStatus
} from '../services/adminLeadService';
import { decodeConversationDisplayAnswers, decodeLeadDisplayAnswers } from '../engine/answerDecoder';
import {
  adminFollowUpService,
  FollowUpFilter,
  FollowUpStatusConflictError
} from '../services/adminFollowUpService';
import { adminNoteService, MAX_NOTE_LENGTH } from '../services/adminNoteService';
import { adminActivityService } from '../services/adminActivityService';

const adminRoutes: FastifyPluginAsync = async (server: FastifyInstance) => {
  server.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store, max-age=0');
    reply.header('Pragma', 'no-cache');
    return payload;
  });

  const failedLoginAttempts = new Map<string, number[]>();
  const loginAttemptLimit = 5;
  const loginAttemptWindowMs = 15 * 60 * 1000;
  const parseDate = (value: unknown): Date | undefined | null => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !value.trim()) return null;

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(value) && date.toISOString().slice(0, 10) !== value) {
      return null;
    }
    return date;
  };
  const parseDateRange = (query: { dateFrom?: unknown; dateTo?: unknown }) => {
    const dateFrom = parseDate(query.dateFrom);
    const dateTo = parseDate(query.dateTo);
    if (dateFrom === null) return { error: 'dateFrom must be a valid date' };
    if (dateTo === null) return { error: 'dateTo must be a valid date' };
    if (dateFrom && dateTo && dateFrom > dateTo) {
      return { error: 'dateFrom must be before or equal to dateTo' };
    }
    return { dateFrom, dateTo };
  };

  const loginKey = (request: FastifyRequest) => {
    const body = request.body as { username?: string } | undefined;
    return `${request.ip}:${body?.username ?? ''}`;
  };

  const rejectExcessiveLoginAttempts = async (request: FastifyRequest, reply: FastifyReply) => {
    const key = loginKey(request);
    const cutoff = Date.now() - loginAttemptWindowMs;
    const attempts = (failedLoginAttempts.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
    if (attempts.length >= loginAttemptLimit) {
      failedLoginAttempts.set(key, attempts);
      return reply
        .status(429)
        .send(Object.assign(new Error('Too many login attempts'), { statusCode: 429 }));
    }
    failedLoginAttempts.set(key, attempts);
  };

  // Public Login Route
  server.post('/admin/login', {
    preHandler: [verifyRequestOrigin, rejectExcessiveLoginAttempts],
    schema: {
      body: {
        type: 'object',
        required: ['username', 'password'],
        properties: {
          username: { type: 'string' },
          password: { type: 'string' }
        }
      }
    }
  }, async (request, reply) => {
    const { username, password } = request.body as any;

    const isValid = await authService.validateLogin(username, password);
    if (!isValid) {
      const key = loginKey(request);
      const cutoff = Date.now() - loginAttemptWindowMs;
      const attempts = (failedLoginAttempts.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
      attempts.push(Date.now());
      failedLoginAttempts.set(key, attempts);
      return reply.status(401).send({ error: 'Invalid credentials' });
    }

    failedLoginAttempts.delete(loginKey(request));
    const token = await authService.createSession();

    reply.setCookie('auth_token', token, {
      path: '/',
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      maxAge: env.ADMIN_SESSION_TTL_SECONDS
    });

    return { success: true };
  });

  // Logout remains idempotent but revokes the server-side session before clearing the cookie.
  server.post('/admin/logout', { preHandler: verifyRequestOrigin }, async (request, reply) => {
    await authService.revokeToken(request.cookies.auth_token);
    reply.clearCookie('auth_token', { path: '/' });
    return { success: true };
  });

  // Protected Admin Routes
  server.register(async (protectedServer) => {
    protectedServer.addHook('preHandler', verifyRequestOrigin);
    protectedServer.addHook('preHandler', verifyAuthCookie);

    protectedServer.get('/admin/session', async () => ({ authenticated: true }));

    protectedServer.get('/admin/leads', async (request, reply) => {
      const query = request.query;
      if (!query || typeof query !== 'object' || Array.isArray(query)) {
        return reply.status(400).send({ error: 'Invalid query parameters' });
      }
      const raw = query as Record<string, unknown>;
      const names = [
        'status', 'city', 'source', 'dateFrom', 'dateTo', 'search',
        'flowType', 'sortBy', 'sortOrder', 'page', 'limit'
      ] as const;
      const values: Partial<Record<typeof names[number], string>> = {};
      for (const name of names) {
        const value = raw[name];
        if (value === undefined) continue;
        if (typeof value !== 'string') {
          return reply.status(400).send({ error: `${name} must be a single value` });
        }
        values[name] = value;
      }

      const parsePositiveInteger = (
        name: 'page' | 'limit',
        maximum?: number
      ): number | undefined | null => {
        const value = values[name];
        if (value === undefined) return undefined;
        if (!/^[0-9]+$/.test(value)) return null;
        const parsed = Number(value);
        if (!Number.isSafeInteger(parsed) || parsed < 1 || (maximum !== undefined && parsed > maximum)) {
          return null;
        }
        return parsed;
      };
      const page = parsePositiveInteger('page');
      if (page === null) {
        return reply.status(400).send({ error: 'page must be a positive integer' });
      }
      const limit = parsePositiveInteger('limit', 100);
      if (limit === null) {
        return reply.status(400).send({ error: 'limit must be an integer between 1 and 100' });
      }

      const statuses: readonly AdminLeadStatus[] = LEAD_STATUSES;
      const enumValue = <T extends string>(
        name: 'status' | 'source' | 'flowType' | 'sortBy' | 'sortOrder',
        allowed: readonly T[]
      ): T | undefined | null => {
        const value = values[name];
        if (value === undefined) return undefined;
        if (value === '' && (name === 'status' || name === 'source' || name === 'flowType')) {
          return undefined;
        }
        return (allowed as readonly string[]).includes(value) ? value as T : null;
      };
      const status = enumValue('status', statuses);
      if (status === null) return reply.status(400).send({ error: 'status is unsupported' });
      const source = enumValue('source', LEAD_SOURCES);
      if (source === null) return reply.status(400).send({ error: 'source is unsupported' });
      const flowType = enumValue('flowType', LEAD_FLOW_TYPES);
      if (flowType === null) return reply.status(400).send({ error: 'flowType is unsupported' });
      const sortBy = enumValue('sortBy', LEAD_SORT_FIELDS);
      if (sortBy === null) return reply.status(400).send({ error: 'sortBy is unsupported' });
      const sortOrder = enumValue('sortOrder', LEAD_SORT_ORDERS);
      if (sortOrder === null) return reply.status(400).send({ error: 'sortOrder is unsupported' });

      const dateFrom = parseDate(values.dateFrom);
      if (dateFrom === null) return reply.status(400).send({ error: 'dateFrom must be a valid date' });
      const dateTo = parseDate(values.dateTo);
      if (dateTo === null) return reply.status(400).send({ error: 'dateTo must be a valid date' });
      if (dateFrom && dateTo && dateFrom > dateTo) {
        return reply.status(400).send({ error: 'dateFrom must be before or equal to dateTo' });
      }

      const filter: LeadFilter = {
        page,
        limit,
        flowType,
        status,
        city: values.city,
        source,
        dateFrom: values.dateFrom,
        dateTo: values.dateTo,
        search: values.search,
        sortBy,
        sortOrder
      };

      const result = await adminLeadService.getLeads(filter);
      return result;
    });

    protectedServer.get('/admin/conversations', async (request, reply) => {
      const dates = parseDateRange(request.query as { dateFrom?: unknown; dateTo?: unknown });
      if ('error' in dates) return reply.status(400).send({ error: dates.error });

      return {
        conversations: await adminLeadService.getIncompleteConversations({
          dateFrom: dates.dateFrom?.toISOString(),
          dateTo: dates.dateTo?.toISOString()
        })
      };
    });

    protectedServer.get('/admin/conversations/:id', async (request, reply) => {
      const { id } = request.params as { id: string };
      const conversation = await adminLeadService.getIncompleteConversationById(id);

      if (!conversation) {
        return reply.status(404).send({ error: 'Incomplete conversation not found' });
      }

      return {
        conversation: {
          ...conversation,
          decodedAnswers: decodeConversationDisplayAnswers(
            conversation.data as Record<string, unknown>,
            conversation.externalUserId
          )
        }
      };
    });

    protectedServer.get('/admin/leads/:id', async (request, reply) => {
      const { id } = request.params as { id: string };
      const lead = await adminLeadService.getLeadById(id);

      if (!lead) {
        return reply.status(404).send({ error: 'Lead not found' });
      }

      // Add decoded answers
      const decodedAnswers = decodeLeadDisplayAnswers(lead.answers as any, lead);
      const { answers, conversation, ...leadWithoutAnswers } = lead;
      return {
        lead: {
          ...leadWithoutAnswers,
          decodedAnswers,
          otherEnquiries: conversation.leads
        }
      };
    });

    protectedServer.get('/admin/leads/:id/notes', async (request, reply) => {
      const { id } = request.params as { id: string };
      const lead = await adminLeadService.getLeadById(id);
      if (!lead) return reply.status(404).send({ error: 'Lead not found' });
      return { notes: await adminNoteService.listForLead(id) };
    });

    protectedServer.post('/admin/leads/:id/notes', {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['content'],
          properties: { content: { type: 'string', minLength: 1, maxLength: MAX_NOTE_LENGTH } }
        }
      }
    }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const content = (request.body as { content: string }).content.trim();
      if (!content) return reply.status(400).send({ error: 'content is required' });
      const note = await adminNoteService.create(id, content);
      if (!note) return reply.status(404).send({ error: 'Lead not found' });
      return reply.status(201).send({ note });
    });

    protectedServer.patch('/admin/notes/:id', {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['content'],
          properties: { content: { type: 'string', minLength: 1, maxLength: MAX_NOTE_LENGTH } }
        }
      }
    }, async (request, reply) => {
      const content = (request.body as { content: string }).content.trim();
      if (!content) return reply.status(400).send({ error: 'content is required' });
      const note = await adminNoteService.update((request.params as { id: string }).id, content);
      if (!note) return reply.status(404).send({ error: 'Note not found' });
      return { note };
    });

    protectedServer.delete('/admin/notes/:id', async (request, reply) => {
      const deleted = await adminNoteService.delete((request.params as { id: string }).id);
      if (!deleted) return reply.status(404).send({ error: 'Note not found' });
      return { success: true };
    });

    protectedServer.get('/admin/leads/:id/activity', async (request, reply) => {
      const { id } = request.params as { id: string };
      const lead = await adminLeadService.getLeadById(id);
      if (!lead) return reply.status(404).send({ error: 'Lead not found' });
      return { activities: await adminActivityService.listForLead(id) };
    });

    protectedServer.patch('/admin/leads/:id/status', {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['status'],
          properties: {
            status: { type: 'string', enum: [...LEAD_STATUSES] }
          }
        }
      }
    }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const body = request.body as Record<string, unknown>;
      if (Object.keys(body).length !== 1 || !Object.prototype.hasOwnProperty.call(body, 'status')) {
        return reply.status(400).send({ error: 'Request body must contain only status' });
      }
      const { status } = body as { status: AdminLeadStatus };

      try {
        const lead = await adminLeadService.updateLeadStatus(id, status);
        const { answers, ...leadWithoutAnswers } = lead;
        return {
          lead: {
            ...leadWithoutAnswers,
            decodedAnswers: decodeLeadDisplayAnswers(answers as any, lead)
          }
        };
      } catch (error: any) {
        if (error?.code === 'P2025') {
          return reply.status(404).send({ error: 'Lead not found' });
        }
        throw error;
      }
    });

    protectedServer.get('/admin/follow-ups', {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            filter: { type: 'string', enum: ['upcoming', 'overdue', 'completed'] },
            leadId: { type: 'string' },
            dateFrom: { type: 'string' },
            dateTo: { type: 'string' }
          }
        }
      }
    }, async (request, reply) => {
      const query = request.query as {
        filter?: FollowUpFilter;
        leadId?: string;
        dateFrom?: unknown;
        dateTo?: unknown;
      };
      const dates = parseDateRange(query);
      if ('error' in dates) return reply.status(400).send({ error: dates.error });
      return {
        followUps: await adminFollowUpService.list(query.filter, query.leadId, {
          dateFrom: dates.dateFrom?.toISOString(),
          dateTo: dates.dateTo?.toISOString()
        })
      };
    });

    protectedServer.post('/admin/follow-ups', {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['leadId', 'scheduledAt', 'note'],
          properties: {
            leadId: { type: 'string', minLength: 1 },
            scheduledAt: { type: 'string', minLength: 1 },
            note: { type: 'string', minLength: 1 }
          }
        }
      }
    }, async (request, reply) => {
      const body = request.body as { leadId: string; scheduledAt: string; note: string };
      const scheduledAt = new Date(body.scheduledAt);
      if (Number.isNaN(scheduledAt.getTime())) {
        return reply.status(400).send({ error: 'scheduledAt must be a valid date' });
      }
      if (!body.note.trim()) {
        return reply.status(400).send({ error: 'note is required' });
      }

      const followUp = await adminFollowUpService.create({
        leadId: body.leadId,
        scheduledAt,
        note: body.note.trim()
      });
      if (!followUp) return reply.status(404).send({ error: 'Lead not found' });
      return reply.status(201).send({ followUp });
    });

    protectedServer.patch('/admin/follow-ups/:id', {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          minProperties: 1,
          properties: {
            scheduledAt: { type: 'string', minLength: 1 },
            note: { type: 'string', minLength: 1 }
          }
        }
      }
    }, async (request, reply) => {
      const body = request.body as { scheduledAt?: string; note?: string };
      const data: { scheduledAt?: Date; note?: string } = {};
      if (body.scheduledAt !== undefined) {
        const scheduledAt = new Date(body.scheduledAt);
        if (Number.isNaN(scheduledAt.getTime())) {
          return reply.status(400).send({ error: 'scheduledAt must be a valid date' });
        }
        data.scheduledAt = scheduledAt;
      }
      if (body.note !== undefined) {
        if (!body.note.trim()) return reply.status(400).send({ error: 'note is required' });
        data.note = body.note.trim();
      }

      const followUp = await adminFollowUpService.update(
        (request.params as { id: string }).id,
        data
      );
      if (!followUp) return reply.status(404).send({ error: 'Follow-up not found' });
      return { followUp };
    });

    protectedServer.post('/admin/follow-ups/:id/complete', async (request, reply) => {
      try {
        const followUp = await adminFollowUpService.setStatus(
          (request.params as { id: string }).id,
          'COMPLETED'
        );
        if (!followUp) return reply.status(404).send({ error: 'Follow-up not found' });
        return { followUp };
      } catch (error) {
        if (error instanceof FollowUpStatusConflictError) {
          return reply.status(409).send({ error: error.message });
        }
        throw error;
      }
    });

    protectedServer.post('/admin/follow-ups/:id/cancel', async (request, reply) => {
      try {
        const followUp = await adminFollowUpService.setStatus(
          (request.params as { id: string }).id,
          'CANCELLED'
        );
        if (!followUp) return reply.status(404).send({ error: 'Follow-up not found' });
        return { followUp };
      } catch (error) {
        if (error instanceof FollowUpStatusConflictError) {
          return reply.status(409).send({ error: error.message });
        }
        throw error;
      }
    });

    protectedServer.get('/admin/stats', async (request, reply) => {
      const dates = parseDateRange(request.query as { dateFrom?: unknown; dateTo?: unknown });
      if ('error' in dates) return reply.status(400).send({ error: dates.error });

      const stats = await adminLeadService.getStats({
        dateFrom: dates.dateFrom?.toISOString(),
        dateTo: dates.dateTo?.toISOString()
      });
      return stats;
    });
  });
};

export default adminRoutes;
