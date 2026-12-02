import { Types } from 'mongoose';
import { Order } from '../models/order.model';
import { Refund } from '../models/refund.model';
import { OrderReturn } from '../models/orderReturn.model';
import { Expense, EXPENSE_CATEGORIES, EXPENSE_CATEGORY_LABELS, ExpenseCategory } from '../models/expense.model';
import { Product } from '../models/product.model';
import { User } from '../models/user.model';
import { Payment } from '../models/payment.model';
import { CUSTOMER_ROLE } from '../config/permissions.config';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { roundMoney } from '../utils/orderNumbers';
import { Table, toCsv, toXlsx } from '../utils/tabular';
import { getCheckoutSettings } from './settings.service';
import { getOrderAnalytics } from './adminOrder.service';

const TZ = 'Asia/Dhaka';

/** Orders that never became a sale (cancelled / failed) or came back unpaid (returned). */
const EXCLUDED_ORDER_STATUSES = ['cancelled', 'failed', 'returned'];

/** Unit cost of an order item: the cost saved on the order, else the product's current cost price. */
const lookupProductCost = (productField: string) => ({
  $lookup: {
    from: 'products',
    localField: productField,
    foreignField: '_id',
    as: 'p',
    pipeline: [{ $project: { costPrice: 1 } }],
  },
});

export interface Range {
  from: Date;
  to: Date;
}

export const defaultRange = (q: { from?: Date; to?: Date }, days = 30): Range => {
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - days * 86_400_000);
  if (from > to) throw new AppError('"from" must be before "to"', 400);
  return { from, to };
};

const r = roundMoney;

/** { a: 1 } → { 'o.a': 1 } for matching fields of a looked-up document. */
const prefixed = (prefix: string, filter: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(filter).map(([k, v]) => [`${prefix}${k}`, v]));

// ---------------------------------------------------------------------------
// Profit & loss
// ---------------------------------------------------------------------------

interface MonthRow {
  productSales: number;
  discounts: number;
  delivery: number;
  /** VAT inside the prices (owed to the government, not income). */
  vatIncluded: number;
  orders: number;
  cogs: number;
  refunds: number;
  expenses: number;
}

export const profitAndLoss = async (q: { from?: Date; to?: Date }) => {
  const range = defaultRange(q);
  const orderMatch = { createdAt: { $gte: range.from, $lte: range.to }, status: { $nin: EXCLUDED_ORDER_STATUSES } };
  const month = (field: string) => ({ $dateToString: { format: '%Y-%m', date: field, timezone: TZ } });

  const [orderFacet] = await Order.aggregate([
    { $match: orderMatch },
    {
      $facet: {
        monthly: [
          {
            $group: {
              _id: month('$createdAt'),
              productSales: { $sum: '$subtotal' },
              discounts: { $sum: '$discount' },
              delivery: { $sum: '$shippingCharge' },
              vatIncluded: {
                $sum: { $cond: [{ $eq: ['$vat.included', true] }, { $ifNull: ['$vat.amount', 0] }, 0] },
              },
              orders: { $sum: 1 },
            },
          },
        ],
        cogs: [
          // Goods put back in stock (cancelled / returned undelivered) cost nothing.
          { $match: { stockRestored: { $ne: true } } },
          { $unwind: '$items' },
          lookupProductCost('items.product'),
          { $addFields: { unitCost: { $ifNull: ['$items.unitCost', { $first: '$p.costPrice' }] } } },
          {
            $group: {
              _id: month('$createdAt'),
              cogs: { $sum: { $multiply: [{ $ifNull: ['$unitCost', 0] }, '$items.quantity'] } },
              unitsWithoutCost: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$unitCost', null] }, null] }, '$items.quantity', 0] } },
              units: { $sum: '$items.quantity' },
            },
          },
        ],
      },
    },
  ]);

  const [refunds, expenses, restocked] = await Promise.all([
    Refund.aggregate<{ _id: string; total: number; count: number }>([
      { $match: { status: 'completed', completedAt: { $gte: range.from, $lte: range.to } } },
      {
        $lookup: { from: 'orders', localField: 'order', foreignField: '_id', as: 'o', pipeline: [{ $project: { status: 1 } }] },
      },
      { $match: { 'o.status': { $nin: EXCLUDED_ORDER_STATUSES } } },
      { $group: { _id: month('$completedAt'), total: { $sum: '$amount' }, count: { $sum: 1 } } },
    ]),
    Expense.aggregate<{ _id: { m: string; c: ExpenseCategory }; total: number }>([
      { $match: { date: { $gte: range.from, $lte: range.to } } },
      { $group: { _id: { m: month('$date'), c: '$category' }, total: { $sum: '$amount' } } },
    ]),
    // Returned items put back in stock: their cost comes off cost of goods sold.
    OrderReturn.aggregate<{ _id: string; cost: number; units: number }>([
      { $match: { restocked: true } },
      {
        $lookup: {
          from: 'orders',
          localField: 'order',
          foreignField: '_id',
          as: 'o',
          pipeline: [{ $project: { createdAt: 1, status: 1, stockRestored: 1, items: 1 } }],
        },
      },
      { $unwind: '$o' },
      { $match: { ...prefixed('o.', orderMatch), 'o.stockRestored': { $ne: true } } },
      { $unwind: '$items' },
      lookupProductCost('items.product'),
      {
        $addFields: {
          unitCost: {
            $ifNull: [
              { $first: { $map: { input: { $filter: { input: '$o.items', cond: { $eq: ['$$this._id', '$items.orderItemId'] } } }, in: '$$this.unitCost' } } },
              { $first: '$p.costPrice' },
            ],
          },
        },
      },
      {
        $group: {
          _id: month('$o.createdAt'),
          cost: { $sum: { $multiply: [{ $ifNull: ['$unitCost', 0] }, '$items.quantity'] } },
          units: { $sum: '$items.quantity' },
        },
      },
    ]),
  ]);

  const months = new Map<string, MonthRow>();
  const row = (m: string) => {
    if (!months.has(m)) {
      months.set(m, { productSales: 0, discounts: 0, delivery: 0, vatIncluded: 0, orders: 0, cogs: 0, refunds: 0, expenses: 0 });
    }
    return months.get(m)!;
  };
  let unitsWithoutCost = 0;
  let units = 0;
  for (const o of orderFacet.monthly as Array<{ _id: string } & Omit<MonthRow, 'cogs' | 'refunds' | 'expenses'>>) {
    Object.assign(row(o._id), {
      productSales: o.productSales,
      discounts: o.discounts,
      delivery: o.delivery,
      vatIncluded: o.vatIncluded,
      orders: o.orders,
    });
  }
  for (const c of orderFacet.cogs as Array<{ _id: string; cogs: number; unitsWithoutCost: number; units: number }>) {
    row(c._id).cogs = c.cogs;
    unitsWithoutCost += c.unitsWithoutCost;
    units += c.units;
  }
  let unitsReturnedToStock = 0;
  for (const x of restocked) {
    row(x._id).cogs = Math.max(0, row(x._id).cogs - x.cost);
    unitsReturnedToStock += x.units;
  }
  for (const f of refunds) row(f._id).refunds = f.total;
  const byCategory = new Map<ExpenseCategory, number>();
  let inventoryPurchases = 0;
  for (const e of expenses) {
    if (e._id.c === 'purchase') {
      inventoryPurchases += e.total;
      continue;
    }
    row(e._id.m).expenses += e.total;
    byCategory.set(e._id.c, (byCategory.get(e._id.c) ?? 0) + e.total);
  }

  const sum = (k: keyof MonthRow) => r([...months.values()].reduce((s, m) => s + m[k], 0));
  const productSales = sum('productSales');
  const discounts = sum('discounts');
  const refundTotal = sum('refunds');
  const delivery = sum('delivery');
  const vatIncluded = sum('vatIncluded');
  const totalRevenue = r(productSales - discounts - refundTotal + delivery - vatIncluded);
  const cogs = sum('cogs');
  const grossProfit = r(totalRevenue - cogs);
  const totalExpenses = sum('expenses');
  const netProfit = r(grossProfit - totalExpenses);
  const pct = (a: number) => (totalRevenue > 0 ? r((a / totalRevenue) * 100) : null);

  return {
    range,
    currency: ENV.CURRENCY,
    orders: sum('orders'),
    statement: {
      productSales,
      discounts,
      refunds: refundTotal,
      deliveryCollected: delivery,
      /** VAT that was inside the prices; VAT added on top is not in these figures. */
      vatIncludedInPrices: vatIncluded,
      totalRevenue,
      costOfGoodsSold: cogs,
      grossProfit,
      expenses: EXPENSE_CATEGORIES.filter((c) => c !== 'purchase').map((c) => ({
        category: c,
        label: EXPENSE_CATEGORY_LABELS[c],
        amount: r(byCategory.get(c) ?? 0),
      })),
      totalExpenses,
      netProfit,
    },
    margins: { gross: pct(grossProfit), net: pct(netProfit) },
    /** Stock bought for resale — shown for reference, already counted through cost of goods sold. */
    inventoryPurchases: r(inventoryPurchases),
    costCoverage: {
      unitsSold: units,
      unitsReturnedToStock,
      unitsWithoutCost,
      note: unitsWithoutCost
        ? `${unitsWithoutCost} unit(s) sold have no cost price, so cost of goods sold is understated. Set a cost price on those products.`
        : null,
    },
    monthly: [...months.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([m, v]) => {
        const revenue = r(v.productSales - v.discounts - v.refunds + v.delivery - v.vatIncluded);
        return {
          month: m,
          orders: v.orders,
          revenue,
          cogs: r(v.cogs),
          grossProfit: r(revenue - v.cogs),
          expenses: r(v.expenses),
          netProfit: r(revenue - v.cogs - v.expenses),
        };
      }),
  };
};

// ---------------------------------------------------------------------------
// Customers
// ---------------------------------------------------------------------------

export const customerReport = async (q: { from?: Date; to?: Date; top?: number }) => {
  const range = defaultRange(q);
  const match = { createdAt: { $gte: range.from, $lte: range.to }, status: { $nin: ['cancelled', 'failed'] } };

  const buyers = await Order.aggregate<{ _id: Types.ObjectId; orders: number; spent: number; lastOrderAt: Date }>([
    { $match: match },
    { $group: { _id: '$customer', orders: { $sum: 1 }, spent: { $sum: '$grandTotal' }, lastOrderAt: { $max: '$createdAt' } } },
  ]);
  const ids = buyers.map((b) => b._id);
  const [firstOrders, totalCustomers, newSignups, signupsByDay] = await Promise.all([
    Order.aggregate<{ _id: Types.ObjectId; first: Date }>([
      { $match: { customer: { $in: ids }, status: { $nin: ['cancelled', 'failed'] } } },
      { $group: { _id: '$customer', first: { $min: '$createdAt' } } },
    ]),
    User.countDocuments({ role: CUSTOMER_ROLE }),
    User.countDocuments({ role: CUSTOMER_ROLE, createdAt: { $gte: range.from, $lte: range.to } }),
    User.aggregate<{ _id: string; count: number }>([
      { $match: { role: CUSTOMER_ROLE, createdAt: { $gte: range.from, $lte: range.to } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TZ } }, count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ]),
  ]);
  const first = new Map(firstOrders.map((f) => [f._id.toString(), f.first]));
  let newBuyers = 0;
  let newRevenue = 0;
  let returningRevenue = 0;
  for (const b of buyers) {
    const isNew = (first.get(b._id.toString()) ?? range.from) >= range.from;
    if (isNew) {
      newBuyers += 1;
      newRevenue += b.spent;
    } else returningRevenue += b.spent;
  }

  const topN = Math.min(100, Math.max(1, q.top ?? 10));
  const sorted = [...buyers].sort((a, b) => b.spent - a.spent);
  const users = await User.find({ _id: { $in: sorted.slice(0, topN).map((b) => b._id) } })
    .select('fullName email phone createdAt')
    .lean();
  const byId = new Map(users.map((u) => [u._id.toString(), u]));
  const totalRevenue = buyers.reduce((s, b) => s + b.spent, 0);
  const repeat = buyers.filter((b) => b.orders >= 2).length;

  return {
    range,
    currency: ENV.CURRENCY,
    totals: {
      totalCustomers,
      newSignups,
      buyers: buyers.length,
      newBuyers,
      returningBuyers: buyers.length - newBuyers,
      repeatPurchaseRate: buyers.length ? r((repeat / buyers.length) * 100) : 0,
      averageOrdersPerBuyer: buyers.length ? r(buyers.reduce((s, b) => s + b.orders, 0) / buyers.length) : 0,
      averageSpendPerBuyer: buyers.length ? r(totalRevenue / buyers.length) : 0,
      revenueFromNew: r(newRevenue),
      revenueFromReturning: r(returningRevenue),
    },
    topBuyers: sorted.slice(0, topN).map((b) => {
      const u = byId.get(b._id.toString());
      return {
        customerId: b._id,
        name: u?.fullName ?? 'Deleted user',
        email: u?.email ?? null,
        phone: u?.phone ?? null,
        orders: b.orders,
        spent: r(b.spent),
        lastOrderAt: b.lastOrderAt,
        type: (first.get(b._id.toString()) ?? range.from) >= range.from ? 'new' : 'returning',
      };
    }),
    signupsByDay: signupsByDay.map((d) => ({ date: d._id, count: d.count })),
    /** Every buyer in the period (used by exports). */
    _allBuyers: { buyers, first },
  };
};

// ---------------------------------------------------------------------------
// VAT & tax
// ---------------------------------------------------------------------------

export const taxReport = async (q: { from?: Date; to?: Date }) => {
  const range = defaultRange(q);
  const { vat } = await getCheckoutSettings();
  const rate = vat.enabled ? vat.rate || 0 : 0;
  const rows = await Order.aggregate<{ _id: string; orders: number; gross: number; storedVat: number; legacyGross: number }>([
    { $match: { createdAt: { $gte: range.from, $lte: range.to }, status: { $nin: EXCLUDED_ORDER_STATUSES } } },
    {
      $group: {
        _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: TZ } },
        orders: { $sum: 1 },
        gross: { $sum: '$grandTotal' },
        // VAT saved on the order when it was placed.
        storedVat: { $sum: { $ifNull: ['$vat.amount', 0] } },
        // Orders from before VAT was saved on orders.
        legacyGross: { $sum: { $cond: [{ $eq: [{ $ifNull: ['$vat', null] }, null] }, '$grandTotal', 0] } },
      },
    },
    { $sort: { _id: 1 } },
  ]);
  // Older orders never had VAT added on top, so at most the included part applies to them.
  const legacyVat = (amount: number) => (rate > 0 && vat.pricesIncludeVat ? (amount * rate) / (100 + rate) : 0);
  const daily = rows.map((d) => {
    const v = d.storedVat + legacyVat(d.legacyGross);
    return {
      date: d._id,
      orders: d.orders,
      taxableSales: r(d.gross),
      vat: r(v),
      netSales: r(d.gross - v),
    };
  });
  const gross = daily.reduce((s, d) => s + d.taxableSales, 0);
  const vatTotal = daily.reduce((s, d) => s + d.vat, 0);
  return {
    range,
    currency: ENV.CURRENCY,
    vatEnabled: vat.enabled,
    vatRate: rate,
    pricesIncludeVat: vat.pricesIncludeVat,
    totals: {
      orders: daily.reduce((s, d) => s + d.orders, 0),
      taxableSales: r(gross),
      vatCollected: r(vatTotal),
      netSales: r(gross - vatTotal),
    },
    daily,
    note:
      rate > 0 || vatTotal > 0
        ? 'VAT is charged on the whole order (goods after discounts + delivery) at the rate in force when each order was placed.'
        : 'VAT is off or the rate is 0. Turn it on in Settings → Checkout & Tax.',
  };
};

// ---------------------------------------------------------------------------
// Inventory value
// ---------------------------------------------------------------------------

export const inventoryValueReport = async (q: { top?: number } = {}) => {
  const products = await Product.find({ isDeleted: false })
    .select('productName sku category stockQuantity lowStockThreshold costPrice regularPrice salePrice productType variations thumbnail')
    .populate('category', 'name')
    .lean();

  let costValue = 0;
  let retailValue = 0;
  let units = 0;
  let missingCost = 0;
  let lowStock = 0;
  let outOfStock = 0;
  const byCategory = new Map<string, { category: string; products: number; units: number; costValue: number; retailValue: number }>();
  const rows = products.map((p) => {
    const price = typeof p.salePrice === 'number' && p.salePrice > 0 ? p.salePrice : p.regularPrice;
    let stock = p.stockQuantity ?? 0;
    let retail = stock * price;
    if (p.productType === 'variable' && p.variations?.length) {
      stock = p.variations.reduce((s, v) => s + (v.stockQuantity ?? 0), 0);
      retail = p.variations.reduce((s, v) => s + (v.stockQuantity ?? 0) * (v.price && v.price > 0 ? v.price : price), 0);
    }
    const cost = typeof p.costPrice === 'number' ? p.costPrice : null;
    const value = cost === null ? 0 : stock * cost;
    if (cost === null && stock > 0) missingCost += 1;
    if (stock <= 0) outOfStock += 1;
    else if (stock <= (p.lowStockThreshold ?? 0)) lowStock += 1;
    costValue += value;
    retailValue += retail;
    units += stock;
    const catName = (p.category as unknown as { name?: string } | null)?.name ?? 'Uncategorised';
    const c = byCategory.get(catName) ?? { category: catName, products: 0, units: 0, costValue: 0, retailValue: 0 };
    c.products += 1;
    c.units += stock;
    c.costValue += value;
    c.retailValue += retail;
    byCategory.set(catName, c);
    return {
      productId: p._id,
      productName: p.productName,
      sku: p.sku,
      category: catName,
      thumbnail: p.thumbnail,
      stock,
      costPrice: cost,
      costValue: r(value),
      price,
      retailValue: r(retail),
      status: stock <= 0 ? 'out-of-stock' : stock <= (p.lowStockThreshold ?? 0) ? 'low-stock' : 'in-stock',
    };
  });
  const topN = Math.min(500, Math.max(1, q.top ?? 10));
  return {
    currency: ENV.CURRENCY,
    totals: {
      products: products.length,
      units,
      costValue: r(costValue),
      retailValue: r(retailValue),
      potentialProfit: r(retailValue - costValue),
      productsWithoutCost: missingCost,
      lowStock,
      outOfStock,
    },
    byCategory: [...byCategory.values()]
      .map((c) => ({ ...c, costValue: r(c.costValue), retailValue: r(c.retailValue) }))
      .sort((a, b) => b.costValue - a.costValue),
    topByValue: [...rows].sort((a, b) => b.costValue - a.costValue || b.retailValue - a.retailValue).slice(0, topN),
    _rows: rows,
  };
};

// ---------------------------------------------------------------------------
// Export (CSV / Excel)
// ---------------------------------------------------------------------------

export const EXPORT_TYPES = [
  'sales',
  'products',
  'customers',
  'tax',
  'inventory',
  'profit-loss',
  'expenses',
  'payments',
] as const;
export type ExportType = (typeof EXPORT_TYPES)[number];

const day = (d: Date | string | undefined | null) => (d ? new Date(d).toISOString().slice(0, 10) : '');

const buildExport = async (type: ExportType, q: { from?: Date; to?: Date }): Promise<{ name: string; sheets: { name: string; rows: Table }[] }> => {
  const range = defaultRange(q);
  switch (type) {
    case 'sales': {
      const a = await getOrderAnalytics(range);
      return {
        name: 'Sales',
        sheets: [
          {
            name: 'Sales by day',
            rows: [
              ['Date', 'Orders', 'Revenue', 'Avg. order value'],
              ...a.daily.map((d: { date: string; orders: number; revenue: number }) => [
                d.date,
                d.orders,
                d.revenue,
                d.orders ? r(d.revenue / d.orders) : 0,
              ]),
              ['Total', a.totals.orders, a.totals.grossRevenue, a.totals.averageOrderValue],
            ],
          },
        ],
      };
    }
    case 'products': {
      const rows = await Order.aggregate<{ _id: Types.ObjectId; name: string; sku: string; qty: number; revenue: number; orders: number }>([
        { $match: { createdAt: { $gte: range.from, $lte: range.to }, status: { $nin: ['cancelled', 'failed'] } } },
        { $unwind: '$items' },
        {
          $group: {
            _id: '$items.product',
            name: { $last: '$items.productName' },
            sku: { $last: '$items.sku' },
            qty: { $sum: '$items.quantity' },
            revenue: { $sum: '$items.lineTotal' },
            orders: { $sum: 1 },
          },
        },
        { $sort: { revenue: -1 } },
      ]);
      return {
        name: 'Products',
        sheets: [
          {
            name: 'Products sold',
            rows: [['Product', 'SKU', 'Units sold', 'Orders', 'Revenue'], ...rows.map((p) => [p.name, p.sku, p.qty, p.orders, r(p.revenue)])],
          },
        ],
      };
    }
    case 'customers': {
      const rep = await customerReport({ ...range, top: 100 });
      const { buyers, first } = rep._allBuyers;
      const users = await User.find({ _id: { $in: buyers.map((b) => b._id) } }).select('fullName email phone').lean();
      const byId = new Map(users.map((u) => [u._id.toString(), u]));
      return {
        name: 'Customers',
        sheets: [
          {
            name: 'Buyers',
            rows: [
              ['Customer', 'Email', 'Phone', 'Orders', 'Spent', 'Last order', 'First order ever', 'Type'],
              ...[...buyers]
                .sort((a, b) => b.spent - a.spent)
                .map((b) => {
                  const u = byId.get(b._id.toString());
                  const f = first.get(b._id.toString());
                  return [u?.fullName ?? '', u?.email ?? '', u?.phone ?? '', b.orders, r(b.spent), day(b.lastOrderAt), day(f), f && f < range.from ? 'returning' : 'new'];
                }),
            ],
          },
        ],
      };
    }
    case 'tax': {
      const t = await taxReport(range);
      return {
        name: 'VAT',
        sheets: [
          {
            name: `VAT ${t.vatRate}%`,
            rows: [
              ['Date', 'Orders', 'Taxable sales', 'VAT', 'Net sales'],
              ...t.daily.map((d) => [d.date, d.orders, d.taxableSales, d.vat, d.netSales]),
              ['Total', t.totals.orders, t.totals.taxableSales, t.totals.vatCollected, t.totals.netSales],
            ],
          },
        ],
      };
    }
    case 'inventory': {
      const inv = await inventoryValueReport();
      return {
        name: 'Inventory',
        sheets: [
          {
            name: 'Stock value',
            rows: [
              ['Product', 'SKU', 'Category', 'Stock', 'Cost price', 'Stock value (cost)', 'Price', 'Stock value (retail)', 'Status'],
              ...inv._rows.map((p) => [p.productName, p.sku, p.category, p.stock, p.costPrice, p.costValue, p.price, p.retailValue, p.status]),
              ['Total', '', '', inv.totals.units, '', inv.totals.costValue, '', inv.totals.retailValue, ''],
            ],
          },
        ],
      };
    }
    case 'profit-loss': {
      const p = await profitAndLoss(range);
      const s = p.statement;
      return {
        name: 'Profit and loss',
        sheets: [
          {
            name: 'Statement',
            rows: [
              ['Line', 'Amount'],
              ['Product sales', s.productSales],
              ['Discounts & coupons', -s.discounts],
              ['Returns & refunds', -s.refunds],
              ['Delivery charges collected', s.deliveryCollected],
              ...(s.vatIncludedInPrices ? [['VAT included in prices', -s.vatIncludedInPrices]] : []),
              ['Total revenue', s.totalRevenue],
              ['Cost of goods sold', -s.costOfGoodsSold],
              ['Gross profit', s.grossProfit],
              ...s.expenses.map((e) => [e.label, -e.amount]),
              ['Total expenses', -s.totalExpenses],
              ['Net profit', s.netProfit],
            ],
          },
          {
            name: 'By month',
            rows: [
              ['Month', 'Orders', 'Revenue', 'Cost of goods', 'Gross profit', 'Expenses', 'Net profit'],
              ...p.monthly.map((m) => [m.month, m.orders, m.revenue, m.cogs, m.grossProfit, m.expenses, m.netProfit]),
            ],
          },
        ],
      };
    }
    case 'expenses': {
      const rows = await Expense.find({ date: { $gte: range.from, $lte: range.to } }).sort({ date: 1 }).lean();
      return {
        name: 'Expenses',
        sheets: [
          {
            name: 'Expenses',
            rows: [
              ['Date', 'Title', 'Category', 'Amount', 'Paid by', 'Reference', 'Note'],
              ...rows.map((e) => [day(e.date), e.title, EXPENSE_CATEGORY_LABELS[e.category], e.amount, e.paymentMethod, e.reference, e.note]),
            ],
          },
        ],
      };
    }
    case 'payments': {
      const rows = await Payment.find({ createdAt: { $gte: range.from, $lte: range.to } })
        .sort({ createdAt: 1 })
        .populate('order', 'orderNumber customerName')
        .lean();
      return {
        name: 'Payments',
        sheets: [
          {
            name: 'Payments',
            rows: [
              ['Date', 'Transaction', 'Gateway ref', 'Order', 'Customer', 'Method', 'Provider', 'Amount', 'Refunded', 'Status', 'Paid at'],
              ...rows.map((p) => {
                const o = p.order as unknown as { orderNumber?: string; customerName?: string } | null;
                return [day(p.createdAt), p.transactionId, p.gatewayTransactionId, o?.orderNumber, o?.customerName, p.method, p.provider, p.amount, p.refundedAmount, p.status, day(p.paidAt)];
              }),
            ],
          },
        ],
      };
    }
  }
};

export const exportReport = async (
  typeRaw: string,
  format: 'csv' | 'xlsx',
  q: { from?: Date; to?: Date }
): Promise<{ filename: string; contentType: string; body: Buffer | string }> => {
  if (!EXPORT_TYPES.includes(typeRaw as ExportType)) {
    throw new AppError(`Unknown report "${typeRaw}"`, 404, { allowed: EXPORT_TYPES });
  }
  const type = typeRaw as ExportType;
  const range = defaultRange(q);
  const { sheets } = await buildExport(type, range);
  const stamp = `${day(range.from)}_to_${day(range.to)}`;
  if (format === 'xlsx') {
    return {
      filename: `${type}-report_${stamp}.xlsx`,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      body: toXlsx(sheets),
    };
  }
  // CSV holds one table; multi-sheet reports are separated by a blank line.
  const csv = sheets.map((s) => (sheets.length > 1 ? toCsv([[s.name], ...s.rows]) : toCsv(s.rows))).join('\r\n\r\n');
  return { filename: `${type}-report_${stamp}.csv`, contentType: 'text/csv; charset=utf-8', body: csv.replace(/﻿/g, (m, i) => (i === 0 ? m : '')) };
};
