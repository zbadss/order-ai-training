'use strict';

const express = require('express');
const request = require('supertest');

// Stub authentication: the test picks the caller via headers.
jest.mock('../../src/middleware/auth', () => ({
  authenticate: () => (req, _res, next) => {
    req.user = {
      id: Number(req.headers['x-test-user-id'] || 1),
      role: req.headers['x-test-role'] || 'admin',
      customerTier: 'gold',
    };
    next();
  },
}));
jest.mock('../../src/services/orderService');
jest.mock('../../src/services/userService');
jest.mock('../../src/models/Order');
jest.mock('../../src/utils/logger', () => ({ info: jest.fn(), error: jest.fn() }));

const ordersRouter = require('../../src/routes/orders');
const errorHandler = require('../../src/middleware/errorHandler');
const Order = require('../../src/models/Order');
const { updateOrder } = require('../../src/services/orderService');

/**
 * Build a minimal Express app mounting the orders router and the global error handler.
 *
 * @returns {import('express').Express} The configured app.
 */
function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/orders', ordersRouter);
  app.use(errorHandler);
  return app;
}

describe('PATCH /api/orders/:id', () => {
  let app;

  beforeEach(() => {
    jest.clearAllMocks();
    app = buildApp();
  });

  // ── Request validation ────────────────────────────────────────────────────

  describe('request validation', () => {
    it('returns 400 when the body is empty', async () => {
      const res = await request(app).patch('/api/orders/42').send({});

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/no data submitted for update/i);
      expect(updateOrder).not.toHaveBeenCalled();
    });

    it('returns 400 when no body is sent at all', async () => {
      const res = await request(app).patch('/api/orders/42');

      expect(res.status).toBe(400);
      expect(updateOrder).not.toHaveBeenCalled();
    });
  });

  // ── Delegation to the service ─────────────────────────────────────────────

  describe('delegation to the service', () => {
    it('passes id, body, role and user id to updateOrder and returns 200 with the order', async () => {
      const updated = { id: 42, status: 'shipped', shipping_state: 'NY' };
      updateOrder.mockResolvedValue(updated);

      const res = await request(app)
        .patch('/api/orders/42')
        .set('x-test-role', 'customer')
        .set('x-test-user-id', '7')
        .send({ status: 'shipped', shipping_state: 'NY' });

      expect(updateOrder).toHaveBeenCalledWith(
        '42',
        { status: 'shipped', shipping_state: 'NY' },
        'customer',
        7
      );
      expect(res.status).toBe(200);
      expect(res.body.message).toMatch(/order updated successfully/i);
      expect(res.body.order).toEqual(updated);
    });

    it('does not call the Order model directly', async () => {
      updateOrder.mockResolvedValue({ id: 42 });

      await request(app).patch('/api/orders/42').send({ status: 'shipped' });

      expect(Order.findById).not.toHaveBeenCalled();
      expect(Order.update).not.toHaveBeenCalled();
    });
  });

  // ── Error mapping ─────────────────────────────────────────────────────────

  describe('error mapping', () => {
    it.each([
      ['Order not found', 404],
      ['Access denied', 403],
      ['Invalid field type: status', 400],
      ['Invalid field type: shipping_state', 400],
      ['Invalid shipping state', 400],
      ['Invalid status', 400],
      ['Status change not allowed', 403],
    ])('maps "%s" to %i', async (message, expectedStatus) => {
      updateOrder.mockRejectedValue(new Error(message));

      const res = await request(app).patch('/api/orders/42').send({ status: 'shipped' });

      expect(res.status).toBe(expectedStatus);
      expect(res.body.error).toBe(message);
    });

    it('passes other errors (e.g. "Order owner not found") to the global error handler → 500', async () => {
      updateOrder.mockRejectedValue(new Error('Order owner not found'));

      const res = await request(app).patch('/api/orders/42').send({ shipping_state: 'NY' });

      expect(res.status).toBe(500);
      expect(res.body.error).toBe('Order owner not found');
    });
  });
});
