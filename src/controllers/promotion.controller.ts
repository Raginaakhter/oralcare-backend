import { Request } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { asString, asPositiveInt, asBool, asEnumList, isObjectId, requireObjectIdParam } from '../utils/query';
import { OFFER_TYPES, ScheduleState } from '../models/promotion.models';
import { PRE_ORDER_STATUSES } from '../models/preOrder.models';
import * as promos from '../services/promotion.service';
import * as preOrders from '../services/preOrder.service';

const paging = (req: Request) => ({
  page: asPositiveInt(req.query.page, 1),
  limit: asPositiveInt(req.query.limit, 20),
});
const id = (req: Request, name: string) => requireObjectIdParam(req.params.id, name);

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], name: string): T | undefined => {
  const s = asString(v);
  if (!s) return undefined;
  if (!allowed.includes(s as T)) throw new AppError(`Invalid ${name}`, 400, { allowed });
  return s as T;
};
const SCHEDULE: readonly ScheduleState[] = ['draft', 'scheduled', 'running', 'expired'];

// ---- Offers ----
export const listOffers = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await promos.listOffers({
      state: oneOf(req.query.state, SCHEDULE, 'state'),
      type: oneOf(req.query.type, OFFER_TYPES, 'type'),
      search: asString(req.query.search),
      ...paging(req),
    }),
  });
});
export const getOffer = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await promos.getOffer(id(req, 'offer id')) });
});
export const createOffer = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Offer created', data: await promos.createOffer(req.body, req.user!.id) });
});
export const updateOffer = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Offer updated', data: await promos.updateOffer(id(req, 'offer id'), req.body, req.user!.id) });
});
export const deleteOffer = asyncHandler(async (req, res) => {
  await promos.deleteOffer(id(req, 'offer id'));
  res.json({ success: true, message: 'Offer deleted' });
});
export const activeOffers = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await promos.activeOffers() });
});

// ---- Combos ----
export const listCombos = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await promos.listCombos({
      state: oneOf(req.query.state, SCHEDULE, 'state'),
      search: asString(req.query.search),
      ...paging(req),
    }),
  });
});
export const getCombo = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await promos.getCombo(id(req, 'combo id')) });
});
export const createCombo = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Combo created', data: await promos.createCombo(req.body, req.user!.id) });
});
export const updateCombo = asyncHandler(async (req, res) => {
  res.json({ success: true, message: 'Combo updated', data: await promos.updateCombo(id(req, 'combo id'), req.body, req.user!.id) });
});
export const deleteCombo = asyncHandler(async (req, res) => {
  await promos.deleteCombo(id(req, 'combo id'));
  res.json({ success: true, message: 'Combo deleted' });
});
export const publicCombos = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await promos.publicCombos() });
});

// ---- Flash sales ----
export const listFlashSales = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await promos.listFlashSales({
      state: oneOf(req.query.state, ['live', 'scheduled', 'ended', 'draft'] as const, 'state'),
      search: asString(req.query.search),
      ...paging(req),
    }),
  });
});
export const getFlashSale = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await promos.getFlashSale(id(req, 'flash sale id')) });
});
export const createFlashSale = asyncHandler(async (req, res) => {
  res.status(201).json({ success: true, message: 'Flash sale created', data: await promos.createFlashSale(req.body, req.user!.id) });
});
export const updateFlashSale = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    message: 'Flash sale updated',
    data: await promos.updateFlashSale(id(req, 'flash sale id'), req.body, req.user!.id),
  });
});
export const deleteFlashSale = asyncHandler(async (req, res) => {
  await promos.deleteFlashSale(id(req, 'flash sale id'));
  res.json({ success: true, message: 'Flash sale deleted' });
});
export const activeFlashSales = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await promos.activeFlashSales() });
});

// ---- Pre-orders ----
export const listPreOrderProducts = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await preOrders.listPreOrderProducts({
      isOpen: asBool(req.query.isOpen),
      search: asString(req.query.search),
      ...paging(req),
    }),
  });
});
export const createPreOrderProduct = asyncHandler(async (req, res) => {
  res.status(201).json({
    success: true,
    message: 'Pre-order product added',
    data: await preOrders.createPreOrderProduct(req.body, req.user!.id),
  });
});
export const updatePreOrderProduct = asyncHandler(async (req, res) => {
  res.json({
    success: true,
    message: 'Pre-order product updated',
    data: await preOrders.updatePreOrderProduct(id(req, 'pre-order product id'), req.body, req.user!.id),
  });
});
export const openPreOrderProducts = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await preOrders.openPreOrderProducts() });
});

export const listPreOrders = asyncHandler(async (req, res) => {
  const product = asString(req.query.preOrderProduct);
  if (product && !isObjectId(product)) throw new AppError('Invalid preOrderProduct', 400);
  res.json({
    success: true,
    data: await preOrders.listPreOrders({
      status: asEnumList(req.query.status, PRE_ORDER_STATUSES, 'status'),
      preOrderProduct: product,
      search: asString(req.query.search),
      ...paging(req),
    }),
  });
});
export const updatePreOrderStatus = asyncHandler(async (req, res) => {
  const p = await preOrders.updatePreOrderStatus(id(req, 'pre-order id'), req.body, req.user!.id);
  res.json({ success: true, message: `Pre-order marked ${p.status.replace('_', ' ')}`, data: p });
});
export const convertPreOrder = asyncHandler(async (req, res) => {
  const data = await preOrders.convertPreOrder(id(req, 'pre-order id'), req.body ?? {}, req.user!.id);
  res.status(201).json({ success: true, message: 'Pre-order converted to an order', data });
});

export const createPreOrder = asyncHandler(async (req, res) => {
  res.status(201).json({
    success: true,
    message: 'Pre-order placed',
    data: await preOrders.createPreOrder(req.user!.id, req.body),
  });
});
export const myPreOrders = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await preOrders.listMyPreOrders(req.user!.id, paging(req)) });
});
