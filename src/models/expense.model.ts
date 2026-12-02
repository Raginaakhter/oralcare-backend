import { Schema, model, Document, Types } from 'mongoose';

/**
 * "purchase" is stock bought for resale: profit & loss counts it through cost
 * of goods sold, so it is reported separately instead of as an operating expense.
 */
export const EXPENSE_CATEGORIES = [
  'rent',
  'salary',
  'marketing',
  'packaging',
  'courier',
  'utilities',
  'payment_fees',
  'purchase',
  'other',
] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export const EXPENSE_CATEGORY_LABELS: Record<ExpenseCategory, string> = {
  rent: 'Rent',
  salary: 'Salaries',
  marketing: 'Marketing & ads',
  packaging: 'Packaging',
  courier: 'Courier & delivery',
  utilities: 'Utilities & internet',
  payment_fees: 'Payment gateway fees',
  purchase: 'Inventory purchases',
  other: 'Other',
};

export interface IExpense extends Document {
  _id: Types.ObjectId;
  date: Date;
  title: string;
  category: ExpenseCategory;
  amount: number;
  /** cash, bank, bkash, card ... */
  paymentMethod: string;
  reference?: string;
  note?: string;
  /** Receipt image uploaded through /admin/uploads/content. */
  receipt?: string;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const expenseSchema = new Schema<IExpense>(
  {
    date: { type: Date, required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    category: { type: String, enum: EXPENSE_CATEGORIES, required: true, index: true },
    amount: { type: Number, required: true, min: 0.01 },
    paymentMethod: { type: String, trim: true, maxlength: 40, default: 'cash' },
    reference: { type: String, trim: true, maxlength: 120 },
    note: { type: String, trim: true, maxlength: 1000 },
    receipt: { type: String, trim: true, maxlength: 2048 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);
expenseSchema.index({ date: -1, category: 1 });

export const Expense = model<IExpense>('Expense', expenseSchema);
