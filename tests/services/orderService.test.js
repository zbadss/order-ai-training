'use strict';

const { createOrder, updateOrder } = require('../../src/services/orderService');
const Order = require('../../src/models/Order');
const Product = require('../../src/models/Product');
const User = require('../../src/models/User');
const OrderItem = require('../../src/models/OrderItem');
const { calculateDiscount } = require('../../src/pricing/discountCalculator');
const { calculateTax } = require('../../src/utils/taxCalculator');

jest.mock('../../src/models/Order');
jest.mock('../../src/models/Product');
jest.mock('../../src/models/User');
jest.mock('../../src/models/OrderItem');
jest.mock('../../src/pricing/discountCalculator');
jest.mock('../../src/utils/taxCalculator');
jest.mock('../../src/utils/logger', () => ({ info: jest.fn() }));

const makeProduct = (overrides = {}) => ({
  id: 'prod-1',
  name: 'Widget',
  price: '10.00',
  stock: 5,
  ...overrides,
});

describe('createOrder', () => {
  const userId = 'user-1';
  const shippingState = 'CA';

  beforeEach(() => {
    jest.clearAllMocks();
    Product.findById.mockResolvedValue(makeProduct());
    Product.updateStock.mockResolvedValue(undefined);
    Order.create.mockResolvedValue({ id: 'order-1' });
    Order.update.mockImplementation((_id, fields) =>
      Promise.resolve({ id: 'order-1', userId, shippingState, ...fields })
    );
    calculateDiscount.mockReturnValue(0);
    calculateTax.mockReturnValue(1.0);
  });

  // ── Validation ────────────────────────────────────────────────────────────

  describe('validation', () => {
    it('throws when a productId does not resolve to a product', async () => {
      Product.findById.mockResolvedValue(null);

      await expect(
        createOrder(userId, 'standard', [{ productId: 'ghost-id', quantity: 1 }], shippingState)
      ).rejects.toThrow('Product ghost-id not found');
    });

    it('throws when requested quantity exceeds available stock', async () => {
      Product.findById.mockResolvedValue(makeProduct({ name: 'Widget', stock: 2 }));

      await expect(
        createOrder(userId, 'standard', [{ productId: 'prod-1', quantity: 5 }], shippingState)
      ).rejects.toThrow('Insufficient stock for Widget: requested 5, available 2');
    });
  });

  // ── Pricing calculations ──────────────────────────────────────────────────

  describe('pricing calculations', () => {
    it('computes subtotal as sum of (unitPrice × quantity) across all items', async () => {
      Product.findById.mockImplementation((id) => {
        if (id === 'prod-1')
          return Promise.resolve(makeProduct({ id: 'prod-1', price: '10.00', stock: 10 }));
        if (id === 'prod-2')
          return Promise.resolve(makeProduct({ id: 'prod-2', name: 'Gadget', price: '5.00', stock: 10 }));
        return Promise.resolve(null);
      });

      const items = [
        { productId: 'prod-1', quantity: 2 }, // 20.00
        { productId: 'prod-2', quantity: 3 }, // 15.00
      ];
      await createOrder(userId, 'standard', items, shippingState);

      // subtotal = 35, passed to calculateDiscount
      expect(calculateDiscount).toHaveBeenCalledWith(35, 'standard');
    });

    it('passes (subtotal − discount) as the taxable amount to calculateTax', async () => {
      Product.findById.mockResolvedValue(makeProduct({ price: '100.00', stock: 5 }));
      calculateDiscount.mockReturnValue(20); // subtotal 100, discount 20 → taxable 80

      await createOrder(userId, 'gold', [{ productId: 'prod-1', quantity: 1 }], shippingState);

      expect(calculateTax).toHaveBeenCalledWith(80, shippingState);
    });

    it('returns correct totals when the tier carries no discount', async () => {
      // subtotal = 50, discount = 0, tax = 5, total = 55
      Product.findById.mockResolvedValue(makeProduct({ price: '50.00', stock: 5 }));
      calculateDiscount.mockReturnValue(0);
      calculateTax.mockReturnValue(5.0);

      const result = await createOrder(
        userId,
        'standard',
        [{ productId: 'prod-1', quantity: 1 }],
        shippingState
      );

      expect(result.discount).toBe(0);
      expect(result.tax).toBe(5.0);
      expect(result.total).toBe(55.0);
    });

    it('applies tier discount and returns correct totals', async () => {
      // subtotal = 200 (100 × 2), discount = 20, taxable = 180, tax = 16, total = 196
      Product.findById.mockResolvedValue(makeProduct({ price: '100.00', stock: 5 }));
      calculateDiscount.mockReturnValue(20);
      calculateTax.mockReturnValue(16.0);

      const result = await createOrder(
        userId,
        'vip',
        [{ productId: 'prod-1', quantity: 2 }],
        shippingState
      );

      expect(result.discount).toBe(20);
      expect(result.tax).toBe(16.0);
      expect(result.total).toBe(196.0); // (200 - 20) + 16
    });

    it('rounds discount, tax, and total to 2 decimal places', async () => {
      // discount = 100/3 ≈ 33.3333 → 33.33
      // tax     = 50/9  ≈  5.5555 →  5.56
      // total   = 650/9 ≈ 72.2222 → 72.22
      Product.findById.mockResolvedValue(makeProduct({ price: '100.00', stock: 5 }));
      calculateDiscount.mockReturnValue(100 / 3);
      calculateTax.mockReturnValue(50 / 9);

      const result = await createOrder(
        userId,
        'gold',
        [{ productId: 'prod-1', quantity: 1 }],
        shippingState
      );

      expect(result.discount).toBe(33.33);
      expect(result.tax).toBe(5.56);
      expect(result.total).toBe(72.22);
    });
  });

  // ── Side effects ──────────────────────────────────────────────────────────

  describe('side effects', () => {
    it('decrements stock by the ordered quantity for every item', async () => {
      Product.findById.mockImplementation((id) => {
        if (id === 'prod-1')
          return Promise.resolve(makeProduct({ id: 'prod-1', stock: 10 }));
        if (id === 'prod-2')
          return Promise.resolve(makeProduct({ id: 'prod-2', stock: 10 }));
        return Promise.resolve(null);
      });

      await createOrder(
        userId,
        'standard',
        [
          { productId: 'prod-1', quantity: 3 },
          { productId: 'prod-2', quantity: 1 },
        ],
        shippingState
      );

      expect(Product.updateStock).toHaveBeenCalledTimes(2);
      expect(Product.updateStock).toHaveBeenCalledWith('prod-1', -3);
      expect(Product.updateStock).toHaveBeenCalledWith('prod-2', -1);
    });

    it('returns the persisted order object produced by Order.update', async () => {
      const persistedOrder = { id: 'order-99', userId, shippingState, discount: 0, tax: 1, total: 11 };
      Order.update.mockResolvedValue(persistedOrder);

      const result = await createOrder(
        userId,
        'standard',
        [{ productId: 'prod-1', quantity: 1 }],
        shippingState
      );

      expect(result).toBe(persistedOrder);
    });
  });
});

describe('updateOrder', () => {
  const orderId = 42;
  const ownerId = 7;

  const makeOrder = (overrides = {}) => ({
    id: orderId,
    user_id: ownerId,
    status: 'pending',
    shipping_state: 'CA',
    ...overrides,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    Order.findById.mockResolvedValue(makeOrder());
    Order.update.mockImplementation((id, fields) =>
      Promise.resolve({ ...makeOrder(), ...fields, id })
    );
    User.findById.mockResolvedValue({ id: ownerId, customer_tier: 'gold' });
    OrderItem.findByOrderId.mockResolvedValue([
      { product_id: 1, quantity: 2, unit_price: '50.00' }, // 100.00
      { product_id: 2, quantity: 1, unit_price: '25.50' }, //  25.50
    ]);
    calculateDiscount.mockReturnValue(0);
    calculateTax.mockReturnValue(0);
  });

  // ── Existence & ownership ─────────────────────────────────────────────────

  describe('existence and ownership', () => {
    it('throws "Order not found" when the order does not exist', async () => {
      Order.findById.mockResolvedValue(null);

      await expect(
        updateOrder(orderId, { status: 'shipped' }, 'admin', 1)
      ).rejects.toThrow('Order not found');
      expect(Order.update).not.toHaveBeenCalled();
    });

    it('throws "Access denied" when a customer updates another user\'s order', async () => {
      await expect(
        updateOrder(orderId, { status: 'shipped' }, 'customer', ownerId + 1)
      ).rejects.toThrow('Access denied');
      expect(Order.update).not.toHaveBeenCalled();
    });

    it('allows a customer to update their own order', async () => {
      await updateOrder(orderId, { status: 'shipped' }, 'customer', ownerId);

      expect(Order.update).toHaveBeenCalledWith(orderId, { status: 'shipped' });
    });

    it.each(['admin', 'manager'])('allows a %s to update any order', async (role) => {
      await updateOrder(orderId, { status: 'shipped' }, role, ownerId + 99);

      expect(Order.update).toHaveBeenCalledWith(orderId, { status: 'shipped' });
    });

    it('throws "Order owner not found" when the order\'s user does not exist', async () => {
      User.findById.mockResolvedValue(null);

      await expect(
        updateOrder(orderId, { shipping_state: 'NY' }, 'admin', 1)
      ).rejects.toThrow('Order owner not found');
      expect(User.findById).toHaveBeenCalledWith(ownerId);
      expect(Order.update).not.toHaveBeenCalled();
    });
  });

  // ── Field type validation ─────────────────────────────────────────────────

  describe('field type validation', () => {
    it.each([
      ['status', 123],
      ['status', null],
      ['shipping_state', 5],
      ['shipping_state', { code: 'NY' }],
    ])('throws "Invalid field type" naming %s when given %p', async (field, value) => {
      await expect(
        updateOrder(orderId, { [field]: value }, 'admin', 1)
      ).rejects.toThrow(`Invalid field type: ${field}`);
      expect(Order.update).not.toHaveBeenCalled();
    });
  });

  // ── Changed-field detection ───────────────────────────────────────────────

  describe('changed-field detection', () => {
    it('writes nothing when submitted values equal the current values', async () => {
      await updateOrder(orderId, { status: 'pending', shipping_state: 'CA' }, 'admin', 1);

      expect(Order.update).toHaveBeenCalledWith(orderId, {});
      expect(calculateDiscount).not.toHaveBeenCalled();
      expect(calculateTax).not.toHaveBeenCalled();
    });

    it('ignores fields other than status and shipping_state', async () => {
      await updateOrder(orderId, { status: 'shipped', total: 0, user_id: 999 }, 'admin', 1);

      expect(Order.update).toHaveBeenCalledWith(orderId, { status: 'shipped' });
    });

    it('returns the order produced by Order.update', async () => {
      const persisted = { id: orderId, status: 'shipped' };
      Order.update.mockResolvedValue(persisted);

      const result = await updateOrder(orderId, { status: 'shipped' }, 'admin', 1);

      expect(result).toBe(persisted);
    });
  });

  // ── Amount recalculation ──────────────────────────────────────────────────

  describe('amount recalculation', () => {
    it('recalculates discount, tax and total when shipping_state changes', async () => {
      // subtotal = 2 × 50.00 + 1 × 25.50 = 125.50
      calculateDiscount.mockReturnValue(12.55);
      calculateTax.mockReturnValue(9.04);

      await updateOrder(orderId, { shipping_state: 'NY' }, 'admin', 1);

      expect(calculateDiscount).toHaveBeenCalledWith(125.5, 'gold');
      expect(calculateTax).toHaveBeenCalledWith(125.5 - 12.55, 'NY');
      expect(Order.update).toHaveBeenCalledWith(orderId, {
        shipping_state: 'NY',
        discount: 12.55,
        tax: 9.04,
        total: 121.99, // (125.50 - 12.55) + 9.04
      });
    });

    it('rounds discount, tax and total to 2 decimal places', async () => {
      OrderItem.findByOrderId.mockResolvedValue([
        { product_id: 1, quantity: 1, unit_price: '100.00' },
      ]);
      calculateDiscount.mockReturnValue(100 / 3); // 33.333… → 33.33
      calculateTax.mockReturnValue(50 / 9); //       5.555… →  5.56

      await updateOrder(orderId, { shipping_state: 'NY' }, 'admin', 1);

      const [, fields] = Order.update.mock.calls[0];
      expect(fields.discount).toBe(33.33);
      expect(fields.tax).toBe(5.56);
      expect(fields.total).toBe(72.22); // 650/9 ≈ 72.222…
    });

    it('recalculates using the new shipping_state when status also changes', async () => {
      await updateOrder(orderId, { status: 'shipped', shipping_state: 'TX' }, 'admin', 1);

      expect(calculateTax).toHaveBeenCalledWith(expect.any(Number), 'TX');
      expect(Order.update).toHaveBeenCalledWith(
        orderId,
        expect.objectContaining({ status: 'shipped', shipping_state: 'TX', total: expect.any(Number) })
      );
    });

    it.each(['completed', 'cancelled', 'paid'])(
      'does not recalculate amounts when the current status is %s',
      async (lockedStatus) => {
        Order.findById.mockResolvedValue(makeOrder({ status: lockedStatus }));

        await updateOrder(orderId, { shipping_state: 'NY' }, 'admin', 1);

        expect(calculateDiscount).not.toHaveBeenCalled();
        expect(calculateTax).not.toHaveBeenCalled();
        expect(Order.update).toHaveBeenCalledWith(orderId, { shipping_state: 'NY' });
      }
    );

    it('still recalculates when the order is moved INTO a locked status (only the current status locks)', async () => {
      await updateOrder(orderId, { status: 'paid', shipping_state: 'NY' }, 'admin', 1);

      expect(calculateDiscount).toHaveBeenCalled();
      expect(Order.update).toHaveBeenCalledWith(
        orderId,
        expect.objectContaining({ status: 'paid', shipping_state: 'NY', total: expect.any(Number) })
      );
    });

    it('does not recalculate amounts when the order has no items', async () => {
      OrderItem.findByOrderId.mockResolvedValue([]);

      await updateOrder(orderId, { shipping_state: 'NY' }, 'admin', 1);

      expect(OrderItem.findByOrderId).toHaveBeenCalledWith(orderId);
      expect(calculateDiscount).not.toHaveBeenCalled();
      expect(Order.update).toHaveBeenCalledWith(orderId, { shipping_state: 'NY' });
    });

    it('does not recalculate amounts when only status changes', async () => {
      await updateOrder(orderId, { status: 'shipped' }, 'admin', 1);

      expect(calculateDiscount).not.toHaveBeenCalled();
      expect(calculateTax).not.toHaveBeenCalled();
      expect(Order.update).toHaveBeenCalledWith(orderId, { status: 'shipped' });
    });
  });
});
