# SPECS Review

| Check              | Result      |
| ------------------ | ----------- |
| **S** — Security   | ✅ Pass (?) |
| **P** — Patterns   | ✅ Pass     |
| **E** — Edge cases | ✅ Pass (?) |
| **C** — Context    | ❌ Fail (?) |
| **S** — Simplicity | ✅ Pass     |

---

## S — Security: Pass (?)

The new validations tighten how data is handled. Totals are now recalculated on the server instead of trusting a passed-in total amount, which could otherwise override the actual amount values.

> **Note:** The **(?)** marks an open issue. A customer can PATCH their `shipping_state` (to lower their tax), or change the `status` without guardrails. This needs further discussion with the team, and fixing it here would break the size scoping of this feature.

## P — Patterns: Pass

- Business logic now lives in the service, which matches the **route → service → model** flow in `CLAUDE.md`.
- Error messages are mapped to `404` / `403` / `400` responses the same way `POST` already handles errors.
- JSDoc and naming follow the project's rules.

## E — Edge cases: Pass (?)

**Addressed:**

- A `null` or empty `status`
- An empty request body
- The order owner's discount silently disappearing

> **Open issue:** A PATCH that happens at the same time as a payment can still leave the total out of step with the charge. As with the Security section, this needs further discussion with the team about which statuses should limit specific actions.

## C — Context: Fail (?)

`createOrder` accepts any state code (for example, an Ohio order gets the 5% default rate), but updates now only accept the 6 states listed in `taxCalculator`.

This is intentional. It enforces strict validation on accepted values: if the state is not in the list, the request is not processed. It's a first step toward tighter guards on `shipping_state` values.

> Setting this inconsistency aside, I believe this is a **Pass**.

## S — Simplicity: Pass

The change is still small and direct, with no new abstractions or settings.
