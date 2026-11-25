import mongoose, { ClientSession } from 'mongoose';

let supported: boolean | null = null;

/** Transactions need a replica set or sharded cluster (Atlas always qualifies). */
export const transactionsSupported = async (): Promise<boolean> => {
  if (supported !== null) return supported;
  try {
    const db = mongoose.connection.db;
    if (!db) return false;
    const hello = await db.admin().command({ hello: 1 });
    supported = Boolean(hello.setName) || hello.msg === 'isdbgrid';
  } catch {
    supported = false;
  }
  return supported;
};

/**
 * Runs `fn` inside a MongoDB transaction (auto-retried on transient errors).
 * On a standalone server it runs without a session; callers that need
 * all-or-nothing behaviour there must compensate themselves (see order.service).
 *
 * `fn` may run more than once — keep side effects (emails, HTTP calls) outside.
 */
export const runInTransaction = async <T>(
  fn: (session: ClientSession | null) => Promise<T>
): Promise<T> => {
  if (!(await transactionsSupported())) return fn(null);
  return mongoose.connection.transaction<T>((session) => fn(session));
};
