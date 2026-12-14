import { Schema, model } from 'mongoose';

interface ICounter {
  _id: string;
  seq: number;
}

const counterSchema = new Schema<ICounter>(
  {
    _id: { type: String, required: true },
    seq: { type: Number, default: 0 },
  },
  { versionKey: false }
);

export const Counter = model<ICounter>('Counter', counterSchema);

/** Atomically returns the next value of a named sequence (gaps are acceptable). */
export const nextSequence = async (key: string): Promise<number> => {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const doc = await Counter.findOneAndUpdate(
        { _id: key },
        { $inc: { seq: 1 } },
        { returnDocument: 'after', upsert: true }
      );
      if (doc) return doc.seq;
    } catch (err) {
      // Two concurrent upserts on a brand-new key may collide; retry.
      if ((err as { code?: number }).code !== 11000) throw err;
    }
  }
  throw new Error(`Could not allocate sequence for ${key}`);
};
