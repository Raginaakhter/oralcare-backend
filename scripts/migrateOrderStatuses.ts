/**
 * One-off: the "packed", "shipped" and "out_for_delivery" order statuses were
 * removed. Orders still in one of them are moved back to "processing" (the order
 * now stays there until it is delivered). Status history is left as it was.
 *
 *   npm run migrate:order-statuses            # dry run, prints what would change
 *   npm run migrate:order-statuses -- --apply # writes the change
 */
import { connectDB, disconnectDB } from '../src/config/db';
import { Order } from '../src/models/order.model';
import { OrderStatusHistory } from '../src/models/orderStatusHistory.model';
import { LEGACY_ORDER_STATUSES } from '../src/config/order.config';

const APPLY = process.argv.includes('--apply');

async function main(): Promise<void> {
  await connectDB();

  // Bypass the model's enum: these values are no longer valid OrderStatus values.
  const filter = { status: { $in: [...LEGACY_ORDER_STATUSES] } };
  const orders = await Order.collection
    .find(filter, { projection: { _id: 1, orderNumber: 1, status: 1 } })
    .toArray();

  if (!orders.length) {
    console.log('No orders in packed / shipped / out_for_delivery. Nothing to do.');
    await disconnectDB();
    return;
  }

  for (const o of orders) console.log(`${o.orderNumber}: ${o.status} → processing`);

  if (!APPLY) {
    console.log(`\nDry run: ${orders.length} order(s) would change. Re-run with --apply to write.`);
    await disconnectDB();
    return;
  }

  const now = new Date();
  await OrderStatusHistory.insertMany(
    orders.map((o) => ({
      order: o._id,
      fromStatus: o.status,
      toStatus: 'processing',
      note: `Status "${o.status}" was removed from the order flow; moved to processing.`,
      changedBy: null,
      changedByRole: 'system',
      createdAt: now,
    }))
  );
  const res = await Order.collection.updateMany(filter, { $set: { status: 'processing' } });
  console.log(`\nUpdated ${res.modifiedCount} order(s).`);

  await disconnectDB();
}

main().catch((err) => {
  console.error('❌ Migration failed:', err);
  process.exit(1);
});
