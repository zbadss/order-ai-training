# SPEC: Route the order update through the service layer

## Summary
`PATCH /api/orders/:id` currently calls `Order.update` directly with `req.body`. This change adds a new service function, `updateOrder`, in `src/services/orderService.js`. The route will call it instead of the model, so the request flow becomes route → service → model. The service checks that the order exists, checks that the caller owns it, validates field types, keeps only the fields that actually change, and recalculates discount, tax and total when the shipping state changes. The scope is limited to the order update flow.

## Files to change (in order)

### 1. `src/services/orderService.js`
- Import `User` (`src/models/User.js`) and `OrderItem` (`src/models/OrderItem.js`).
- Add a module constant: `LOCKED_STATUSES = ["completed", "cancelled", "paid"]`. *(Superseded by Amendment 1: now also `shipped` and `refunded`.)*
- Add `updateOrder(orderId, fields, userRole, userId)` with a JSDoc block covering its purpose, params and return value:
  1. `Order.findById(orderId)`. If no order is found, throw `"Order not found"`.
  2. If `userRole === "customer"` and `order.user_id !== userId`, throw `"Access denied"`.
  3. If `fields.status` or `fields.shipping_state` is present and is not a string, throw `"Invalid field type: <fieldName>"`.
  4. Build `updatedFields`:
     - include `status` only if it is in `fields` and differs from `order.status`
     - include `shipping_state` only if it is in `fields` and differs from `order.shipping_state` *(Superseded by Amendment 1: the uppercased request value is compared with the stored value as-is.)*
  5. `User.findById(order.user_id)`. If no user is found, throw `"Order owner not found"`. Otherwise read `customer_tier`.
  6. `OrderItem.findByOrderId(orderId)`. If there are no items, skip the calculation steps.
  7. Recalculate the amounts only when all of these hold:
     - the order has items
     - `order.status` is not in `LOCKED_STATUSES`
     - `updatedFields` contains `shipping_state`

     The calculation follows the same steps as `createOrder`:
     - subtotal = Σ `parseFloat(unit_price) × quantity`
     - shipping state = `fields.shipping_state`, falling back to `order.shipping_state` *(Superseded by Amendment 1: the uppercased `fields.shipping_state` is used.)*
     - discount = `calculateDiscount(subtotal, customerTier)`
     - tax = `calculateTax(subtotal − discount, shippingState)`
     - total = (subtotal − discount) + tax
     - round `discount`, `tax` and `total` to 2 decimals and add them to `updatedFields`
  8. Return `Order.update(orderId, updatedFields)`.
- Export `updateOrder` next to `createOrder`.

### 2. `src/routes/orders.js` (PATCH `/:id`)
- Import `updateOrder` from the order service.
- Remove the `Order.findById` call and the inline ownership check from the handler. The ownership check now runs in the service.
- Add a validation: if `req.body` is missing or empty, return **400** with `{ error: "No data submitted for update" }`.
- Call `updateOrder(req.params.id, req.body, req.user.role, req.user.id)`.
- On success, return **200** with `{ message: "Order updated successfully", order: <updated order> }`.
- Map service errors to responses:
  - `"Order not found"` → 404
  - `"Access denied"` → 403
  - `"Invalid field type…"` → 400
  - *(Amendment 1 adds three more mappings; see "Route error mapping (additions)".)*
  - any other error → `next(err)`, which the global error handler answers with 500
- Keep the `Order` import, because the GET routes still use it.

## Definition of Done
- [ ] The PATCH handler no longer calls `Order.findById` or `Order.update` directly. It calls only `updateOrder`.
- [ ] An empty body returns 400 with the "No data submitted for update" message.
- [ ] A non-existent order id returns 404 `"Order not found"`.
- [ ] A customer updating another user's order gets 403 `"Access denied"`. Admins and managers can update any order.
- [ ] A non-string `status` or `shipping_state` returns 400 `"Invalid field type: <field>"`.
- [ ] Fields equal to the current values are not written. Sending an unchanged body returns 200 with the order unchanged. *(Amendment 1 exceptions: a stored value that is invalid even after uppercasing, e.g. `refunded` or `ZZ`, returns 400 when sent back; a stored lowercase valid code, e.g. `ca`, sent back is written as `CA` with 200.)*
- [ ] Changing `shipping_state` on an order whose status is not locked, and which has items, updates `discount`, `tax` and `total` using the same pricing steps as `createOrder`, rounded to 2 decimals.
- [ ] Changing `shipping_state` on a `completed`, `cancelled` or `paid` order updates the state but leaves the amounts unchanged. *(Amendment 1 extends this to `shipped` and `refunded`.)*
- [ ] Changing only `status` leaves the amounts unchanged.
- [ ] A successful update returns 200 with the success message and the updated order.
- [ ] `updateOrder` has a JSDoc block and follows the camelCase naming rules.

## Verification
1. Run `npm test` and `npm run lint`. Both must pass with no errors.
2. Start the API with `npm run dev`, then send `PATCH /api/orders/:id` with a valid bearer token for each of these cases:
   - empty body `{}` → 400
   - `{ "shipping_state": 5 }` → 400
   - a non-existent id → 404
   - another customer's order, sent as a customer → 403
   - `{ "shipping_state": "NY" }` on a pending CA order with items → 200, and `tax` and `total` change
   - the same body on a `paid` order → 200, and the amounts stay the same

## Amendment 1: status and shipping-state rules

These rules extend the steps above. Where they differ, these take precedence.

### Constants (`src/services/orderService.js`)
- `ORDER_STATUSES = ["pending", "paid", "shipped", "completed", "cancelled"]`: the only statuses that can be written.
- `LOCKED_STATUSES = ["completed", "cancelled", "paid", "shipped", "refunded"]`: amounts are never recalculated when the order's current status is one of these. `refunded` is lock-only and can't be set through this endpoint.
- Valid shipping states are the keys of `TAX_RATES` (`src/utils/taxCalculator.js`), excluding `DEFAULT`.

### Extra steps in `updateOrder` (after the type check in step 3, before step 4)
- **Shipping state:** if `fields.shipping_state` is present, uppercase it. If the result is not a valid shipping state, throw `"Invalid shipping state"`. The uppercased value is the one compared with `order.shipping_state`, stored and used for tax.
- **Status value:** if `fields.status` is present and not in `ORDER_STATUSES`, throw `"Invalid status"`.
- **Customer status changes:** if `userRole === "customer"` and `fields.status` differs from `order.status`, the only allowed change is `pending` → `cancelled`. Anything else throws `"Status change not allowed"`. Admins and managers may set any status in `ORDER_STATUSES`. Customers can still change the shipping state.
- **Check order:** not found → access denied → field type → shipping state value → status value → customer status rule. The first failing check decides the error, so the owning customer sending `"refunded"` gets 400 `"Invalid status"`, not 403 (a non-owner gets 403 `"Access denied"` first).
- **Value checks come before the unchanged-field check:** sending back a stored value that is invalid even after uppercasing (e.g. `refunded`, or an unknown state such as `ZZ`) returns 400 even though it equals the current value. Only the request value is uppercased: a stored lowercase valid code (e.g. `ca`) sent back as-is becomes `CA`, which differs from the stored value, so it is written (200) and amounts are recalculated if the order is unlocked and has items.

### Route error mapping (additions)
- `"Invalid shipping state"` → 400
- `"Invalid status"` → 400
- `"Status change not allowed"` → 403

### Definition of Done (additions)
- [ ] A lowercase `shipping_state` (e.g. `"ny"`) is stored and taxed as `"NY"`. A request value that, once uppercased, equals the stored value is not written (the stored value is not uppercased for the comparison).
- [ ] A `shipping_state` that isn't a `TAX_RATES` key, including `"DEFAULT"`, returns 400 `"Invalid shipping state"`.
- [ ] A `status` outside `ORDER_STATUSES`, including `"refunded"`, returns 400 `"Invalid status"`.
- [ ] A customer can change their own order from `pending` to `cancelled`. Any other status change by a customer returns 403 `"Status change not allowed"`.
- [ ] Changing `shipping_state` on a `shipped` or `refunded` order leaves the amounts unchanged.

### Verification (additions)
With `npm run dev` running, send `PATCH /api/orders/:id` with a valid bearer token:
- `{ "shipping_state": "ny" }` on a pending CA order with items → 200, stored as `"NY"`, and `tax` and `total` change
- `{ "shipping_state": "DEFAULT" }` → 400 `"Invalid shipping state"`
- `{ "status": "refunded" }` → 400 `"Invalid status"`
- as the owning customer, `{ "status": "cancelled" }` on a pending order → 200
- as the owning customer, `{ "status": "completed" }` on a pending order → 403 `"Status change not allowed"`
- `{ "shipping_state": "NY" }` on a `shipped` order → 200, and the amounts stay the same
