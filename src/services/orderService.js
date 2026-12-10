const Order = require("../models/Order");
const Product = require("../models/Product");
const User = require("../models/User");
const OrderItem = require("../models/OrderItem");
const { calculateDiscount } = require("../pricing/discountCalculator");
const { calculateTax, TAX_RATES } = require("../utils/taxCalculator");
const logger = require("../utils/logger");

// Statuses that can be set on an order through an update.
const ORDER_STATUSES = ["pending", "paid", "shipped", "completed", "cancelled"];

// Order statuses whose amounts must not be recalculated on update.
// "refunded" is lock-only: it can't be set through an update.
const LOCKED_STATUSES = ["completed", "cancelled", "paid", "shipped", "refunded"];

// Shipping states accepted on update: every TAX_RATES code except the fallback.
const VALID_SHIPPING_STATES = Object.keys(TAX_RATES).filter(
  (stateCode) => stateCode !== "DEFAULT"
);

// The only status changes a customer may make on their own order (from → to).
const CUSTOMER_STATUS_CHANGES = { pending: ["cancelled"] };

// Fields that must be strings when present in an update request.
const STRING_FIELDS = ["status", "shipping_state"];

/**
 * Create a new order from a list of items.
 *
 * Validates stock, calculates pricing (subtotal, discount, tax, total),
 * and persists the order.
 */
async function createOrder(userId, customerTier, items, shippingState) {
  // Validate all products exist and have enough stock
  const enrichedItems = [];
  for (const item of items) {
    const product = await Product.findById(item.productId);
    if (!product) {
      throw new Error(`Product ${item.productId} not found`);
    }
    if (product.stock < item.quantity) {
      throw new Error(
        `Insufficient stock for ${product.name}: requested ${item.quantity}, available ${product.stock}`
      );
    }
    enrichedItems.push({
      productId: product.id,
      unitPrice: parseFloat(product.price),
      quantity: item.quantity,
    });
  }

  // Calculate subtotal
  const subtotal = enrichedItems.reduce(
    (sum, i) => sum + i.unitPrice * i.quantity,
    0
  );

  const discount = calculateDiscount(subtotal, customerTier);
  const taxableAmount = subtotal - discount;
  const tax = calculateTax(taxableAmount, shippingState);
  const total = taxableAmount + tax;

  // Create the order
  const order = await Order.create({
    userId,
    items: enrichedItems,
    shippingState,
  });

  // Update the order with computed pricing
  const updatedOrder = await Order.update(order.id, {
    discount: Math.round(discount * 100) / 100,
    tax: Math.round(tax * 100) / 100,
    total: Math.round(total * 100) / 100,
  });

  // Decrease stock for each item
  for (const item of enrichedItems) {
    await Product.updateStock(item.productId, -item.quantity);
  }

  logger.info("Order created", {
    orderId: updatedOrder.id,
    userId,
    subtotal,
    discount,
    tax,
    total,
  });

  return updatedOrder;
}

/**
 * Update an order's status and/or shipping state.
 *
 * Verifies the order exists and that the caller may modify it, validates
 * field types and values (shipping state is uppercased and must be a known
 * tax-rate code; status must be a known order status; customers may only
 * cancel a pending order), keeps only fields whose values actually change,
 * and — when the shipping state changes on an order whose current status is
 * not locked (completed, cancelled, paid, shipped, refunded) and that has
 * items — recalculates discount, tax and total.
 *
 * @param {number|string} orderId - The id of the order to update.
 * @param {Object} fields - Requested changes; only `status` and `shipping_state` are considered.
 * @param {string} userRole - Role of the requesting user (customers may only update their own orders).
 * @param {number} userId - Id of the requesting user.
 * @returns {Promise<Object>} The updated order as returned by `Order.update`.
 * @throws {Error} "Order not found", "Access denied", "Invalid field type: <field>",
 *   "Invalid shipping state", "Invalid status", "Status change not allowed"
 *   or "Order owner not found".
 */
async function updateOrder(orderId, fields, userRole, userId) {
  const order = await Order.findById(orderId);
  if (!order) {
    throw new Error("Order not found");
  }

  if (userRole === "customer" && order.user_id !== userId) {
    throw new Error("Access denied");
  }

  for (const fieldName of STRING_FIELDS) {
    if (fields[fieldName] !== undefined && typeof fields[fieldName] !== "string") {
      throw new Error(`Invalid field type: ${fieldName}`);
    }
  }

  const requestedShippingState =
    fields.shipping_state !== undefined ? fields.shipping_state.toUpperCase() : undefined;
  if (
    requestedShippingState !== undefined &&
    !VALID_SHIPPING_STATES.includes(requestedShippingState)
  ) {
    throw new Error("Invalid shipping state");
  }

  if (fields.status !== undefined && !ORDER_STATUSES.includes(fields.status)) {
    throw new Error("Invalid status");
  }

  const isStatusChanging = fields.status !== undefined && fields.status !== order.status;
  if (isStatusChanging && userRole === "customer") {
    const allowedNextStatuses = CUSTOMER_STATUS_CHANGES[order.status] || [];
    if (!allowedNextStatuses.includes(fields.status)) {
      throw new Error("Status change not allowed");
    }
  }

  const updatedFields = {};
  if (isStatusChanging) {
    updatedFields.status = fields.status;
  }
  if (
    requestedShippingState !== undefined &&
    requestedShippingState !== order.shipping_state
  ) {
    updatedFields.shipping_state = requestedShippingState;
  }

  const owner = await User.findById(order.user_id);
  if (!owner) {
    throw new Error("Order owner not found");
  }
  const customerTier = owner.customer_tier;

  const orderItems = await OrderItem.findByOrderId(orderId);

  const shouldRecalculate =
    orderItems.length > 0 &&
    !LOCKED_STATUSES.includes(order.status) &&
    updatedFields.shipping_state !== undefined;

  if (shouldRecalculate) {
    const subtotal = orderItems.reduce(
      (sum, item) => sum + parseFloat(item.unit_price) * item.quantity,
      0
    );
    const shippingState = requestedShippingState ?? order.shipping_state;

    const discount = calculateDiscount(subtotal, customerTier);
    const taxableAmount = subtotal - discount;
    const tax = calculateTax(taxableAmount, shippingState);
    const total = taxableAmount + tax;

    updatedFields.discount = Math.round(discount * 100) / 100;
    updatedFields.tax = Math.round(tax * 100) / 100;
    updatedFields.total = Math.round(total * 100) / 100;
  }

  const updatedOrder = await Order.update(orderId, updatedFields);

  logger.info("Order updated", { orderId, updatedFields });

  return updatedOrder;
}

module.exports = { createOrder, updateOrder };
