import { Request, Response } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { asString, asPositiveInt, asDate, asEnumList, requireObjectIdParam } from '../utils/query';
import { PAYMENT_STATUSES } from '../config/order.config';
import { EXPENSE_CATEGORIES } from '../models/expense.model';
import * as finance from '../services/finance.service';
import * as expenses from '../services/expense.service';
import * as reports from '../services/report.service';

const range = (req: Request) => ({ from: asDate(req.query.from, 'from'), to: asDate(req.query.to, 'to') });
const paging = (req: Request, limit = 20) => ({
  page: asPositiveInt(req.query.page, 1),
  limit: asPositiveInt(req.query.limit, limit),
});

// ---- Payments ----
export const listPayments = asyncHandler(async (req, res) => {
  const method = asString(req.query.method);
  res.json({
    success: true,
    data: await finance.listPayments({
      status: asEnumList(req.query.status, PAYMENT_STATUSES, 'status'),
      method: method ? method.split(',').map((m) => m.trim()).filter(Boolean) : undefined,
      search: asString(req.query.search),
      ...range(req),
      ...paging(req),
    }),
  });
});

export const paymentSummary = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await finance.paymentSummary(range(req)) });
});

// ---- Invoices ----
export const listInvoices = asyncHandler(async (req, res) => {
  const status = asString(req.query.status);
  if (status && !finance.INVOICE_STATUSES.includes(status as finance.InvoiceStatus)) {
    throw new AppError('Invalid status', 400, { allowed: finance.INVOICE_STATUSES });
  }
  res.json({
    success: true,
    data: await finance.listInvoices({
      status: status as finance.InvoiceStatus | undefined,
      search: asString(req.query.search),
      ...range(req),
      ...paging(req),
    }),
  });
});

export const invoicePdf = asyncHandler(async (req: Request, res: Response) => {
  const ref = asString(req.params.id);
  if (!ref || ref.length > 60) throw new AppError('Invoice id required', 400);
  const { filename, pdf } = await finance.renderInvoicePdf(ref);
  const inline = req.query.download === 'false';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${filename}"`);
  res.setHeader('Content-Length', String(pdf.length));
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(pdf);
});

// ---- Expenses ----
const expenseId = (req: Request) => requireObjectIdParam(req.params.id, 'expense id');

export const listExpenses = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await expenses.listExpenses({
      category: asEnumList(req.query.category, EXPENSE_CATEGORIES, 'category'),
      search: asString(req.query.search),
      ...range(req),
      ...paging(req),
    }),
  });
});
export const expenseSummary = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await expenses.expenseSummary(range(req)) });
});
export const getExpense = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await expenses.getExpense(expenseId(req)) });
});
export const createExpense = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Expense added', data: await expenses.createExpense(req.body, req.user!.id) });
});
export const updateExpense = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Expense updated', data: await expenses.updateExpense(expenseId(req), req.body, req.user!.id) });
});
export const deleteExpense = asyncHandler(async (req, res) => {
  await expenses.deleteExpense(expenseId(req));
  res.json({ success: true, message: 'Expense deleted' });
});

// ---- Reports ----
export const profitLoss = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await reports.profitAndLoss(range(req)) });
});

export const customerReport = asyncHandler(async (req, res) => {
  const { _allBuyers: _internal, ...data } = await reports.customerReport({
    ...range(req),
    top: asPositiveInt(req.query.top, 10),
  });
  res.json({ success: true, data });
});

export const taxReport = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await reports.taxReport(range(req)) });
});

export const inventoryValue = asyncHandler(async (req, res) => {
  const { _rows: _internal, ...data } = await reports.inventoryValueReport({ top: asPositiveInt(req.query.top, 10) });
  res.json({ success: true, data });
});

export const exportReport = asyncHandler(async (req: Request, res: Response) => {
  const format = asString(req.query.format) ?? 'csv';
  if (format !== 'csv' && format !== 'xlsx') throw new AppError('format must be csv or xlsx', 400);
  const file = await reports.exportReport(String(req.params.type), format, range(req));
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(file.body);
});
