import PDFDocument from 'pdfkit';
import { QueryFilter, PipelineStage, Types } from 'mongoose';
import { Payment, IPayment } from '../models/payment.model';
import { Order, IOrder } from '../models/order.model';
import {
  PAYMENT_METHODS,
  PAYMENT_PROVIDERS,
  PaymentMethod,
  PaymentProvider,
  PaymentStatus,
  OrderStatus,
  NON_REVENUE_STATUSES,
} from '../config/order.config';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { roundMoney } from '../utils/orderNumbers';
import { isObjectId, pageParams, paginated, Paginated } from '../utils/query';
import { buildInvoice, vatLabel } from './order.service';
import { getSectionInternal } from './settings.service';

// ---------------------------------------------------------------------------
// Payments (GET /admin/payments, /admin/payments/summary)
// ---------------------------------------------------------------------------

const PAID: PaymentStatus[] = ['paid', 'partially_refunded', 'refunded'];

const orderIdsMatching = async (search: string): Promise<Types.ObjectId[]> => {
  const re = new RegExp(escapeRegex(search), 'i');
  const orders = await Order.find({
    $or: [{ orderNumber: re }, { customerName: re }, { customerEmail: re }, { 'shippingAddress.phone': re }],
  })
    .select('_id')
    .limit(1000)
    .lean();
  return orders.map((o) => o._id);
};

export const listPayments = async (q: {
  status?: PaymentStatus[];
  method?: string[];
  search?: string;
  from?: Date;
  to?: Date;
  page?: number;
  limit?: number;
}): Promise<Paginated<Record<string, unknown>>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<IPayment> = {};
  if (q.status?.length) filter.status = { $in: q.status };
  if (q.method?.length) {
    const isMethod = (m: string): m is PaymentMethod => (PAYMENT_METHODS as readonly string[]).includes(m);
    const isProvider = (m: string): m is PaymentProvider => (PAYMENT_PROVIDERS as readonly string[]).includes(m);
    const methods = q.method.filter(isMethod);
    const providers = q.method.filter((m): m is PaymentProvider => isProvider(m) && !isMethod(m));
    const bad = q.method.filter((m) => !isMethod(m) && !isProvider(m));
    if (bad.length) {
      throw new AppError(`Invalid method: ${bad.join(', ')}`, 400, { allowed: [...PAYMENT_METHODS, ...PAYMENT_PROVIDERS] });
    }
    filter.$and = [{ $or: [...(methods.length ? [{ method: { $in: methods } }] : []), ...(providers.length ? [{ provider: { $in: providers } }] : [])] }];
  }
  if (q.from || q.to) filter.createdAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [
      { transactionId: re },
      { gatewayTransactionId: re },
      { order: { $in: await orderIdsMatching(q.search) } },
    ];
  }

  const [items, total] = await Promise.all([
    Payment.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('order', 'orderNumber customerName customerEmail shippingAddress.phone status grandTotal paymentMethod')
      .lean(),
    Payment.countDocuments(filter),
  ]);
  return paginated(
    items.map((p) => {
      const o = p.order as unknown as (Pick<IOrder, '_id' | 'orderNumber' | 'customerName' | 'customerEmail' | 'status' | 'grandTotal'> & {
        shippingAddress?: { phone?: string };
      }) | null;
      return {
        ...p,
        order: o
          ? { _id: o._id, orderNumber: o.orderNumber, status: o.status, grandTotal: o.grandTotal }
          : null,
        customerName: o?.customerName ?? null,
        customerEmail: o?.customerEmail ?? null,
        phone: o?.shippingAddress?.phone ?? null,
        netAmount: roundMoney(p.amount - (p.refundedAmount ?? 0)),
      };
    }),
    total,
    page,
    pageSize
  );
};

export const paymentSummary = async (q: { from?: Date; to?: Date }) => {
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 30 * 86_400_000);
  const match: PipelineStage.Match = { $match: { createdAt: { $gte: from, $lte: to } } };

  const [facet] = await Payment.aggregate([
    match,
    {
      $facet: {
        byStatus: [{ $group: { _id: '$status', count: { $sum: 1 }, amount: { $sum: '$amount' } } }],
        byMethod: [
          { $match: { status: { $in: PAID } } },
          {
            $group: {
              _id: { method: '$method', provider: '$provider' },
              count: { $sum: 1 },
              amount: { $sum: '$amount' },
              refunded: { $sum: '$refundedAmount' },
            },
          },
          { $sort: { amount: -1 } },
        ],
        refunds: [{ $group: { _id: null, refunded: { $sum: '$refundedAmount' } } }],
        // Gateway attempts only: a COD payment fails when its order is cancelled, not at a gateway.
        online: [{ $match: { method: 'online' } }, { $group: { _id: '$status', count: { $sum: 1 } } }],
      },
    },
  ]);
  const daily = await Payment.aggregate<{ _id: string; amount: number; count: number }>([
    { $match: { status: { $in: PAID }, paidAt: { $gte: from, $lte: to } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$paidAt', timezone: 'Asia/Dhaka' } },
        amount: { $sum: '$amount' },
        count: { $sum: 1 },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  // Cash couriers still have to hand over (any date).
  const [codOutstanding] = await Payment.aggregate<{ amount: number; count: number }>([
    { $match: { method: 'cod', status: { $in: ['unpaid', 'pending'] } } },
    { $lookup: { from: 'orders', localField: 'order', foreignField: '_id', as: 'o', pipeline: [{ $project: { status: 1 } }] } },
    { $match: { 'o.status': 'delivered' } },
    { $group: { _id: null, amount: { $sum: '$amount' }, count: { $sum: 1 } } },
  ]);

  const status = Object.fromEntries(
    (facet.byStatus as { _id: string; count: number; amount: number }[]).map((r) => [
      r._id,
      { count: r.count, amount: roundMoney(r.amount) },
    ])
  ) as Record<string, { count: number; amount: number }>;
  const sum = (keys: string[], f: 'count' | 'amount') => keys.reduce((s, k) => s + (status[k]?.[f] ?? 0), 0);
  const collected = roundMoney(sum(PAID, 'amount'));
  const refunded = roundMoney(facet.refunds[0]?.refunded ?? 0);
  const failedCount = status.failed?.count ?? 0;
  const online = new Map((facet.online as { _id: string; count: number }[]).map((r) => [r._id, r.count]));
  const onlineSuccess = PAID.reduce((s, k) => s + (online.get(k) ?? 0), 0);
  const onlineFailed = online.get('failed') ?? 0;

  return {
    range: { from, to },
    currency: ENV.CURRENCY,
    totals: {
      transactions: Object.values(status).reduce((s, r) => s + r.count, 0),
      collected,
      refunded,
      net: roundMoney(collected - refunded),
      pending: roundMoney(sum(['unpaid', 'pending'], 'amount')),
      pendingCount: sum(['unpaid', 'pending'], 'count'),
      failed: roundMoney(status.failed?.amount ?? 0),
      failedCount,
      successRate:
        onlineSuccess + onlineFailed > 0 ? roundMoney((onlineSuccess / (onlineSuccess + onlineFailed)) * 100) : null,
      codToCollect: roundMoney(codOutstanding?.amount ?? 0),
      codToCollectCount: codOutstanding?.count ?? 0,
    },
    byStatus: status,
    byMethod: (facet.byMethod as { _id: { method: string; provider: string }; count: number; amount: number; refunded: number }[]).map(
      (r) => ({
        method: r._id.method,
        provider: r._id.provider,
        count: r.count,
        amount: roundMoney(r.amount),
        refunded: roundMoney(r.refunded),
      })
    ),
    daily: daily.map((d) => ({ date: d._id, value: roundMoney(d.amount), count: d.count })),
  };
};

// ---------------------------------------------------------------------------
// Invoices (one per order)
// ---------------------------------------------------------------------------

export const INVOICE_STATUSES = ['paid', 'unpaid', 'partial', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

const VOID_ORDER: OrderStatus[] = [...NON_REVENUE_STATUSES];

const invoiceStatusOf = (o: Pick<IOrder, 'status' | 'paymentStatus'>): InvoiceStatus => {
  if (VOID_ORDER.includes(o.status) || o.paymentStatus === 'refunded') return 'void';
  if (o.paymentStatus === 'paid') return 'paid';
  if (o.paymentStatus === 'partially_refunded') return 'partial';
  return 'unpaid';
};

const invoiceStatusFilter = (s: InvoiceStatus): QueryFilter<IOrder> => {
  switch (s) {
    case 'void':
      return { $or: [{ status: { $in: VOID_ORDER } }, { paymentStatus: 'refunded' }] };
    case 'paid':
      return { status: { $nin: VOID_ORDER }, paymentStatus: 'paid' };
    case 'partial':
      return { status: { $nin: VOID_ORDER }, paymentStatus: 'partially_refunded' };
    default:
      return { status: { $nin: VOID_ORDER }, paymentStatus: { $in: ['unpaid', 'pending', 'failed'] } };
  }
};

const addressLine = (a?: IOrder['shippingAddress']): string =>
  a ? [a.addressLine1, a.addressLine2, a.area, a.city, a.district, a.postalCode].filter(Boolean).join(', ') : '';

const invoiceRow = (o: IOrder) => {
  const est = o.shippingMethod?.estimatedDays?.max ?? 0;
  const due = o.paymentMethod === 'cod' ? new Date(o.placedAt.getTime() + est * 86_400_000) : o.placedAt;
  return {
    invoiceNumber: `INV-${o.orderNumber}`,
    orderId: o._id,
    orderNumber: o.orderNumber,
    customerName: o.customerName,
    customerEmail: o.customerEmail,
    phone: o.shippingAddress?.phone,
    address: addressLine(o.shippingAddress),
    date: o.placedAt,
    dueDate: due,
    status: invoiceStatusOf(o),
    orderStatus: o.status,
    paymentStatus: o.paymentStatus,
    paymentMethod: o.paymentMethod,
    lines: o.items.map((i) => ({
      name: i.productName,
      sku: i.sku,
      qty: i.quantity,
      price: i.unitPrice,
      total: i.lineTotal,
      isGift: !!i.isGift,
    })),
    subtotal: o.subtotal,
    discount: o.discount,
    shipping: o.shippingCharge,
    vat: o.vat ?? null,
    grandTotal: o.grandTotal,
    currency: o.currency,
  };
};

export const listInvoices = async (q: {
  status?: InvoiceStatus;
  search?: string;
  from?: Date;
  to?: Date;
  page?: number;
  limit?: number;
}) => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const base: QueryFilter<IOrder> = {};
  if (q.from || q.to) base.placedAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.search) {
    const s = q.search.replace(/^INV-/i, '');
    const re = new RegExp(escapeRegex(s), 'i');
    base.$and = [{ $or: [{ orderNumber: re }, { customerName: re }, { customerEmail: re }, { 'shippingAddress.phone': re }] }];
  }
  const filter: QueryFilter<IOrder> = q.status ? { $and: [base, invoiceStatusFilter(q.status)] } : base;

  const [items, total, counts] = await Promise.all([
    Order.find(filter).sort({ placedAt: -1 }).skip(skip).limit(pageSize),
    Order.countDocuments(filter),
    Promise.all(
      INVOICE_STATUSES.map(async (s) => {
        const [r] = await Order.aggregate<{ count: number; amount: number }>([
          { $match: { $and: [base, invoiceStatusFilter(s)] } },
          { $group: { _id: null, count: { $sum: 1 }, amount: { $sum: '$grandTotal' } } },
        ]);
        return [s, { count: r?.count ?? 0, amount: roundMoney(r?.amount ?? 0) }] as const;
      })
    ),
  ]);
  return { ...paginated(items.map(invoiceRow), total, page, pageSize), summary: Object.fromEntries(counts) };
};

/** Accepts an order id, an order number or an invoice number (INV-...). */
const findInvoiceOrder = async (ref: string): Promise<IOrder> => {
  const order = isObjectId(ref)
    ? await Order.findById(ref)
    : await Order.findOne({ orderNumber: String(ref).replace(/^INV-/i, '').toUpperCase() });
  if (!order) throw new AppError('Invoice not found', 404);
  return order;
};

/** PDF invoice (GET /admin/invoices/:id/pdf). The built-in PDF font is Latin only. */
export const renderInvoicePdf = async (ref: string): Promise<{ filename: string; pdf: Buffer }> => {
  const order = await findInvoiceOrder(ref);
  const inv = (await buildInvoice(order)) as Record<string, unknown>;
  const general = await getSectionInternal<{
    storeName?: string;
    legalName?: string;
    supportEmail?: string;
    supportPhone?: string;
    address?: string;
    binNumber?: string;
  }>('general');

  const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: String(inv.invoiceNumber) } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  // Latin-only built-in font: drop characters it cannot draw (e.g. Bangla, ৳).
  const t = (v: unknown): string => String(v ?? '').replace(/[^\x20-\x7E -ÿ]/g, '').trim();
  const cur = t(inv.currency) || 'BDT';
  const money = (n: unknown) => `${cur} ${Number(n ?? 0).toFixed(2)}`;
  const status = invoiceStatusOf(order).toUpperCase();
  const left = 48;
  const right = doc.page.width - 48;
  const width = right - left;

  doc.fillColor('#0e7c86').font('Helvetica-Bold').fontSize(20).text(t(general.storeName) || ENV.STORE_NAME, left, 48);
  doc.fillColor('#333').font('Helvetica').fontSize(9);
  [general.legalName, general.address, [general.supportPhone, general.supportEmail].filter(Boolean).join('  |  '), general.binNumber ? `BIN: ${general.binNumber}` : '']
    .map(t)
    .filter(Boolean)
    .forEach((line) => doc.text(line));

  doc.font('Helvetica-Bold').fontSize(16).fillColor('#111').text('INVOICE', left, 48, { width, align: 'right' });
  doc.font('Helvetica').fontSize(9).fillColor('#333');
  doc.text(t(inv.invoiceNumber), { width, align: 'right' });
  doc.text(`Order: ${t(inv.orderNumber)}`, { width, align: 'right' });
  doc.text(`Date: ${new Date(inv.issuedAt as Date).toISOString().slice(0, 10)}`, { width, align: 'right' });
  doc.font('Helvetica-Bold').fillColor(status === 'PAID' ? '#15803d' : status === 'VOID' ? '#b91c1c' : '#b45309').text(status, { width, align: 'right' });

  const ship = inv.shippingAddress as IOrder['shippingAddress'];
  let y = 150;
  doc.fillColor('#111').font('Helvetica-Bold').fontSize(10).text('Bill to', left, y);
  doc.font('Helvetica').fontSize(9).fillColor('#333');
  [ship?.fullName, ship?.phone, (inv.customer as { email?: string })?.email, addressLine(ship)]
    .map(t)
    .filter(Boolean)
    .forEach((line) => doc.text(line, { width: width / 2 }));
  doc.font('Helvetica-Bold').fontSize(10).fillColor('#111').text('Payment', left + width / 2, y, { width: width / 2, align: 'right' });
  doc.font('Helvetica').fontSize(9).fillColor('#333')
    .text(`${inv.paymentMethod === 'cod' ? 'Cash on delivery' : 'Online'} (${t(inv.paymentStatus)})`, { width: width / 2, align: 'right' })
    .text(`Shipping: ${t(inv.shippingMethod)}`, { width: width / 2, align: 'right' });

  // Items table
  y = Math.max(doc.y, 230) + 16;
  const cols = { item: left, qty: left + width * 0.58, unit: left + width * 0.68, total: left + width * 0.84 };
  const header = () => {
    doc.rect(left, y - 4, width, 20).fill('#eef6f7');
    doc.fillColor('#111').font('Helvetica-Bold').fontSize(9);
    doc.text('Item', cols.item + 6, y + 2);
    doc.text('Qty', cols.qty, y + 2, { width: 40, align: 'right' });
    doc.text('Unit', cols.unit, y + 2, { width: 70, align: 'right' });
    doc.text('Total', cols.total, y + 2, { width: right - cols.total - 6, align: 'right' });
    y += 24;
  };
  header();
  doc.font('Helvetica').fontSize(9).fillColor('#333');
  for (const i of inv.items as Array<Record<string, unknown>>) {
    if (y > doc.page.height - 160) {
      doc.addPage();
      y = 48;
      header();
      doc.font('Helvetica').fontSize(9).fillColor('#333');
    }
    const name = `${t(i.productName)}${i.sku ? `  (${t(i.sku)})` : ''}`;
    const h = doc.heightOfString(name, { width: cols.qty - cols.item - 16 });
    doc.text(name, cols.item + 6, y, { width: cols.qty - cols.item - 16 });
    doc.text(String(i.quantity), cols.qty, y, { width: 40, align: 'right' });
    doc.text(money(i.unitPrice), cols.unit, y, { width: 70, align: 'right' });
    doc.text(money(i.lineTotal), cols.total, y, { width: right - cols.total - 6, align: 'right' });
    y += Math.max(h, 12) + 8;
    doc.moveTo(left, y - 4).lineTo(right, y - 4).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
  }

  // Totals
  const totals: [string, string, boolean?][] = [
    ['Subtotal', money(inv.subtotal)],
    [`Discount${inv.couponCode ? ` (${t(inv.couponCode)})` : ''}`, `- ${money(inv.discount)}`],
    ['Delivery', money(inv.shippingCharge)],
    ...(vatLabel(inv.vat) ? [[vatLabel(inv.vat)!, money((inv.vat as { amount: number }).amount)] as [string, string]] : []),
    ['Grand total', money(inv.grandTotal), true],
  ];
  y += 6;
  for (const [label, value, strong] of totals) {
    doc.font(strong ? 'Helvetica-Bold' : 'Helvetica').fontSize(strong ? 11 : 9).fillColor('#111');
    doc.text(label, cols.unit - 60, y, { width: 130, align: 'right' });
    doc.text(value, cols.total, y, { width: right - cols.total - 6, align: 'right' });
    y += strong ? 18 : 14;
  }

  doc.font('Helvetica').fontSize(8).fillColor('#6b7280').text(
    `Thank you for shopping with ${t(general.storeName) || ENV.STORE_NAME}.`,
    left,
    doc.page.height - 72,
    { width, align: 'center' }
  );
  doc.end();
  return { filename: `${t(inv.invoiceNumber)}.pdf`, pdf: await done };
};
