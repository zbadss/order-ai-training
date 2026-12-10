## Project Overview

OrderFlow API: an Express 4 + PostgreSQL order management API (Node 18+, CommonJS). It uses raw SQL through `pg` with no ORM, JWT auth, Stripe payments and Winston logging.

## Commands

```bash
# Install dependencies (clean install)
npm ci

# Copy and setup environment config
cp .env.example .env

# Runs every migrations/*.sql in filename order (no tracking table, so it re-runs all of them); and seeds data into the table
npm run migrate
npm run seed

# Start the server
npm run dev

# ESlint src/ (no eslint config file is checked in)
npm run lint

# Run tests
npm test
npm test tests/path/to/file.test.js # e.g. `npm test tests/services/orderService.test.js`
```

## Coding Style

- Functions, variables and file naming in general must use camelCase (e.g. `discountCalculator`, `userId`, `orderService.js`). Classes, model names, as well as files that define models, must use PascalCase (e.g. `Order`, `OrderItem`, `User`, `OrderItem.js`).
- Every function must include a docstring describing its purpose, parameters, and return value.
- Use descriptive names instead of abbreviations (e.g. `totalPrice`, not `tp`), unless they're widely known/accepted (e.g. `id`, `url`). Name booleans like questions (`isActive`, `hasPermission`).

## Repository Convention

- Commits: `type: scope - summary of updates` - e.g. `bug: discount calculator - fixed issue on incorrect rate for gold tier customers`.
- Branch naming: `type/ticket-identifier--short-description` - e.g. `feature/TSG-201--create-cart-database-objects`

## Environment

- Requires at least Node 18, or higher.
- Uses plain JavaScript with no build step; start the app with `npm run dev`.

## Architecture

- Request flow is **route handler → (service) → model → `config/database`**.
- HTTP routes are located in `src/routes/`.
- Business logic is located in `src/services/`.
- Access to database is being done in the models (located in `src/models/`) by importing the database module (`src/config/database.js`). Models are mostly modules of async functions that run parameterized SQL.
- Tests are located in `tests/` and mirror the `src/` layout (`testMatch: **/tests/**/*.test.js`).

## Workflow

- YOU MUST run `npm test` before submitting any of your work for review, or marking as done.

## Security

- YOU MUST NOT upload project files, logs, or environment details to any outside server (no `curl` or `wget` uploads).
- YOU MUST NOT delete anything outside this project or use `rm -rf`; ask me first.
