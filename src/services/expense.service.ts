import { QueryFilter, Types } from 'mongoose';
import {
  Expense,
  IExpense,
  ExpenseCategory,
  EXPENSE_CATEGORIES,
  EXPENSE_CATEGORY_LABELS,
} from '../models/expense.model';
import { ENV } from '../config/env';
import type { CreateExpenseInput } from '../schemas/admin.schemas';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { roundMoney } from '../utils/orderNumbers';
import { pageParams, paginated, Paginated } from '../utils/query';
import { deleteUploadByUrl } from './mediaAsset.service';

export interface ExpenseQuery {
  from?: Date;
  to?: Date;
  category?: ExpenseCategory[];
  search?: string;
  page?: number;
  limit?: number;
}

const buildFilter = (q: ExpenseQuery): QueryFilter<IExpense> => {
  const filter: QueryFilter<IExpense> = {};
  if (q.from || q.to) filter.date = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.category?.length) filter.category = { $in: q.category };
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ title: re }, { note: re }, { reference: re }, { paymentMethod: re }];
  }
  return filter;
};

export const listExpenses = async (
  q: ExpenseQuery
): Promise<Paginated<IExpense> & { totalAmount: number }> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter = buildFilter(q);
  const [items, total, sum] = await Promise.all([
    Expense.find(filter)
      .sort({ date: -1, createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('createdBy', 'fullName'),
    Expense.countDocuments(filter),
    Expense.aggregate<{ total: number }>([{ $match: filter }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
  ]);
  return { ...paginated(items, total, page, pageSize), totalAmount: roundMoney(sum[0]?.total ?? 0) };
};

export const getExpense = async (id: string): Promise<IExpense> => {
  const e = await Expense.findById(id).populate('createdBy', 'fullName').populate('updatedBy', 'fullName');
  if (!e) throw new AppError('Expense not found', 404);
  return e;
};

export const createExpense = async (input: CreateExpenseInput, actorId: string): Promise<IExpense> => {
  const actor = new Types.ObjectId(actorId);
  const e = await Expense.create({ ...input, receipt: input.receipt || undefined, createdBy: actor, updatedBy: actor });
  return getExpense(e._id.toString());
};

export const updateExpense = async (id: string, input: Record<string, unknown>, actorId: string): Promise<IExpense> => {
  const e = await Expense.findById(id);
  if (!e) throw new AppError('Expense not found', 404);
  const oldReceipt = e.receipt;
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) (e as unknown as Record<string, unknown>)[k] = v === null || v === '' ? undefined : v;
  }
  e.updatedBy = new Types.ObjectId(actorId);
  await e.save();
  if (oldReceipt && oldReceipt !== e.receipt) await deleteUploadByUrl(oldReceipt).catch(() => false);
  return getExpense(id);
};

export const deleteExpense = async (id: string): Promise<void> => {
  const e = await Expense.findByIdAndDelete(id);
  if (!e) throw new AppError('Expense not found', 404);
  if (e.receipt) await deleteUploadByUrl(e.receipt).catch(() => false);
};

/** Totals for a period, by category and by month (GET /admin/expenses/summary). */
export const expenseSummary = async (q: { from?: Date; to?: Date }) => {
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getFullYear(), to.getMonth(), 1);
  const match = { date: { $gte: from, $lte: to } };
  const span = to.getTime() - from.getTime();
  const prevMatch = { date: { $gte: new Date(from.getTime() - span), $lt: from } };

  const [byCategory, byMonth, byMethod, prev] = await Promise.all([
    Expense.aggregate<{ _id: ExpenseCategory; total: number; count: number }>([
      { $match: match },
      { $group: { _id: '$category', total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]),
    Expense.aggregate<{ _id: string; total: number }>([
      { $match: match },
      { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$date', timezone: 'Asia/Dhaka' } }, total: { $sum: '$amount' } } },
      { $sort: { _id: 1 } },
    ]),
    Expense.aggregate<{ _id: string; total: number; count: number }>([
      { $match: match },
      { $group: { _id: '$paymentMethod', total: { $sum: '$amount' }, count: { $sum: 1 } } },
      { $sort: { total: -1 } },
    ]),
    Expense.aggregate<{ total: number }>([{ $match: prevMatch }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
  ]);

  const cat = new Map(byCategory.map((r) => [r._id, r]));
  const total = roundMoney(byCategory.reduce((s, r) => s + r.total, 0));
  const purchases = roundMoney(cat.get('purchase')?.total ?? 0);
  const previousTotal = roundMoney(prev[0]?.total ?? 0);
  return {
    range: { from, to },
    currency: ENV.CURRENCY,
    total,
    count: byCategory.reduce((s, r) => s + r.count, 0),
    /** Everything except inventory purchases. */
    operatingTotal: roundMoney(total - purchases),
    inventoryPurchases: purchases,
    previousPeriodTotal: previousTotal,
    changePercent: previousTotal > 0 ? roundMoney(((total - previousTotal) / previousTotal) * 100) : null,
    byCategory: EXPENSE_CATEGORIES.map((c) => ({
      category: c,
      label: EXPENSE_CATEGORY_LABELS[c],
      total: roundMoney(cat.get(c)?.total ?? 0),
      count: cat.get(c)?.count ?? 0,
    })),
    byMonth: byMonth.map((m) => ({ month: m._id, total: roundMoney(m.total) })),
    byPaymentMethod: byMethod.map((m) => ({ method: m._id, total: roundMoney(m.total), count: m.count })),
  };
};
