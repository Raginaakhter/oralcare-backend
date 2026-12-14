import { QueryFilter, Types } from 'mongoose';
import { ActivityLog, IActivityLog, ActivityArea } from '../models/activityLog.model';
import { User } from '../models/user.model';
import { CUSTOMER_ROLE } from '../config/permissions.config';
import { escapeRegex } from '../utils/escapeRegex';
import { pageParams, paginated, Paginated } from '../utils/query';

export interface ActivityInput {
  actorId: string;
  action: string;
  area: ActivityArea;
  method?: string;
  path?: string;
  target?: string;
  targetId?: string;
  statusCode?: number;
  ip?: string;
  userAgent?: string;
  meta?: Record<string, unknown>;
}

/** Records one staff action. Never throws. Customers' own actions are not logged. */
export const recordActivity = async (input: ActivityInput): Promise<void> => {
  try {
    const user = await User.findById(input.actorId).select('fullName email role').lean();
    if (!user || user.role === CUSTOMER_ROLE) return;
    await ActivityLog.create({
      actor: user._id,
      actorName: user.fullName,
      actorEmail: user.email,
      actorRole: user.role,
      action: input.action.slice(0, 200),
      area: input.area,
      method: input.method,
      path: input.path?.slice(0, 500),
      target: input.target?.slice(0, 200),
      targetId: input.targetId,
      statusCode: input.statusCode,
      ip: input.ip,
      userAgent: input.userAgent?.slice(0, 300),
      meta: input.meta,
    });
  } catch (err) {
    console.error('[activity] failed to record', input.action, err);
  }
};

export const listActivity = async (q: {
  actor?: string;
  area?: ActivityArea[];
  search?: string;
  from?: Date;
  to?: Date;
  page?: number;
  limit?: number;
}): Promise<Paginated<IActivityLog> & { areas: Record<string, number> }> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 200);
  const filter: QueryFilter<IActivityLog> = {};
  if (q.actor) filter.actor = new Types.ObjectId(q.actor);
  if (q.area?.length) filter.area = { $in: q.area };
  if (q.from || q.to) filter.createdAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ action: re }, { target: re }, { actorName: re }, { actorEmail: re }, { path: re }];
  }
  const { area: _a, ...withoutArea } = filter;
  const [items, total, byArea] = await Promise.all([
    ActivityLog.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    ActivityLog.countDocuments(filter),
    ActivityLog.aggregate<{ _id: string; count: number }>([
      { $match: withoutArea },
      { $group: { _id: '$area', count: { $sum: 1 } } },
    ]),
  ]);
  return {
    ...paginated(items, total, page, pageSize),
    areas: Object.fromEntries(byArea.map((r) => [r._id, r.count])),
  };
};
