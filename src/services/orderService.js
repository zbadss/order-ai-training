const Order = require("../models/Order");
const Product = require("../models/Product");
const User = require("../models/User");
const OrderItem = require("../models/OrderItem");
const { calculateDiscount } = require("../pricing/discountCalculator");
const { calculateTax } = require("../utils/taxCalculator");
const logger = require("../utils/logger");

// Order statuses whose amounts must not be recalculated on update.
const LOCKED_STATUSES = ["completed", "cancelled", "paid"];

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
 * field types, keeps only fields whose values actually change, and — when
 * the shipping state changes on an order that is not completed, cancelled
 * or paid and has items — recalculates discount, tax and total.
 *
 * @param {number|string} orderId - The id of the order to update.
 * @param {Object} fields - Requested changes; only `status` and `shipping_state` are considered.
 * @param {string} userRole - Role of the requesting user (customers may only update their own orders).
 * @param {number} userId - Id of the requesting user.
 * @returns {Promise<Object>} The updated order as returned by `Order.update`.
 * @throws {Error} "Order not found", "Access denied", "Invalid field type: <field>"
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

  const updatedFields = {};
  if (fields.status !== undefined && fields.status !== order.status) {
    updatedFields.status = fields.status;
  }
  if (
    fields.shipping_state !== undefined &&
    fields.shipping_state !== order.shipping_state
  ) {
    updatedFields.shipping_state = fields.shipping_state;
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
    const shippingState = fields.shipping_state ?? order.shipping_state;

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
