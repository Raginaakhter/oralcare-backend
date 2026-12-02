import { Schema, model, Document, Types } from 'mongoose';

export interface ICartItem {
  _id: Types.ObjectId;
  product: Types.ObjectId;
  variationId?: Types.ObjectId | null;
  quantity: number;
  addedAt: Date;
}

export interface ICartAbandonment {
  remindersSent: number;
  lastRemindedAt?: Date | null;
}

export interface ICartRecovery {
  at: Date;
  order: Types.ObjectId;
  value: number;
}

export interface ICart extends Document {
  _id: Types.ObjectId;
  user: Types.ObjectId;
  items: Types.DocumentArray<ICartItem>;
  /** Reminder emails sent since the cart was last bought. */
  abandonment?: ICartAbandonment;
  /** Last time a reminded cart turned into an order. */
  recovered?: ICartRecovery | null;
  createdAt: Date;
  updatedAt: Date;
}

export const CART_MAX_ITEMS = 50;
export const CART_MAX_QTY = 100;

const cartItemSchema = new Schema<ICartItem>(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    variationId: { type: Schema.Types.ObjectId, default: null },
    quantity: { type: Number, required: true, min: 1, max: CART_MAX_QTY },
    addedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const cartSchema = new Schema<ICart>(
  {
    user: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
    },
    items: {
      type: [cartItemSchema],
      default: [],
      validate: {
        validator: (v: unknown[]) => v.length <= CART_MAX_ITEMS,
        message: `Cart cannot hold more than ${CART_MAX_ITEMS} items`,
      },
    },
    abandonment: {
      type: new Schema<ICartAbandonment>(
        {
          remindersSent: { type: Number, default: 0, min: 0 },
          lastRemindedAt: { type: Date, default: null },
        },
        { _id: false }
      ),
      default: () => ({ remindersSent: 0, lastRemindedAt: null }),
    },
    recovered: {
      type: new Schema<ICartRecovery>(
        {
          at: Date,
          order: { type: Schema.Types.ObjectId, ref: 'Order' },
          value: Number,
        },
        { _id: false }
      ),
      default: null,
    },
  },
  { timestamps: true, versionKey: false }
);

cartSchema.index({ updatedAt: -1 });

export const Cart = model<ICart>('Cart', cartSchema);
