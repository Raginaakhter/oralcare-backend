import { Schema, model, Document, Types } from 'mongoose';
import {
  COURIER_PROVIDERS,
  CourierProvider,
  SHIPMENT_STATUSES,
  ShipmentStatus,
} from '../config/order.config';

export interface IShipmentEvent {
  _id: Types.ObjectId;
  status: ShipmentStatus;
  description?: string;
  location?: string;
  source: 'admin' | 'courier' | 'system';
  createdBy?: Types.ObjectId | null;
  createdAt: Date;
}

export interface IShipment extends Document {
  _id: Types.ObjectId;
  order: Types.ObjectId;
  provider: CourierProvider;
  courierName?: string;
  consignmentId?: string;
  trackingNumber?: string;
  trackingUrl?: string;
  status: ShipmentStatus;
  codAmount: number;
  /** Tracking history; bounded by the life of one parcel. */
  events: Types.DocumentArray<IShipmentEvent>;
  providerResponse?: unknown;
  assignedBy?: Types.ObjectId;
  assignedAt: Date;
  lastSyncedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const shipmentEventSchema = new Schema<IShipmentEvent>(
  {
    status: { type: String, enum: SHIPMENT_STATUSES, required: true },
    description: { type: String, trim: true, maxlength: 500 },
    location: { type: String, trim: true, maxlength: 200 },
    source: { type: String, enum: ['admin', 'courier', 'system'], required: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    createdAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const shipmentSchema = new Schema<IShipment>(
  {
    order: { type: Schema.Types.ObjectId, ref: 'Order', required: true, unique: true },
    provider: { type: String, enum: COURIER_PROVIDERS, required: true },
    courierName: { type: String, trim: true, maxlength: 120 },
    consignmentId: { type: String, trim: true },
    trackingNumber: { type: String, trim: true, index: true },
    trackingUrl: { type: String, trim: true, maxlength: 2048 },
    status: { type: String, enum: SHIPMENT_STATUSES, default: 'pending' },
    codAmount: { type: Number, default: 0, min: 0 },
    events: { type: [shipmentEventSchema], default: [] },
    providerResponse: { type: Schema.Types.Mixed, select: false },
    assignedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    assignedAt: { type: Date, default: Date.now },
    lastSyncedAt: Date,
  },
  { timestamps: true, versionKey: false }
);

export const Shipment = model<IShipment>('Shipment', shipmentSchema);
