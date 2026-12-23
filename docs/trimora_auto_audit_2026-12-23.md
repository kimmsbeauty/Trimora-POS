# Trimora Auto audit, 23 December 2026

Based on reading the code and migrations on `main`. The production database and its records were not inspected, and integrations were not exercised live.

Status: **1** working, **2** incomplete, **3** works but needs improvement, **4** not found.

| Directive area | Status | What exists | Gap |
|---|---|---|---|
| 3 Dashboard | 2 | Reports has revenue, services, bays, commission | No owner overview (added in this branch) |
| 4 Vehicle lifecycle | 2 | Check-in, pre-service inspection, damage marks, photos, bays, staff, payment, receipt | Post-service check, collection confirmation |
| 5 Finance | 3 | Cash, Till with STK push, split/wallet, refunds, expenses, draft invoices | Bank/card, daily cash-up, partial payment on jobs; see risks |
| 6 Staff | 2 | Profiles, assignment, commission | Attendance and hours, complaints |
| 7 CRM | 2 | Customers, vehicles, history, feedback ratings, marketing campaigns | Segments, complaints, automatic service messages |
| 8 Memberships and loyalty | 2 | Plans, customer memberships, coupons, referrals, wallet | Expiry reminders; redemption flow needs testing |
| 9 Fleet | 2 | Draft invoices covering several jobs | Company accounts, credit limits, monthly billing |
| 10 Inventory | 3 | Shared stock, per-service consumption, automatic deduction, movement log | Suppliers, purchases, reorder alerts, valuation not found in Carwash; see risks |
| 11 AI assistant | 2 | Ask box and summary on Reports | Coverage of the sample questions untested |
| 12 Briefings | 4 | Manual end-of-day share from Reports | Scheduled briefing with opt-out |
| 13 Online booking | 4 | Booking page exists for the POS and Pet | No Carwash flow with bay capacity found |
| 14 Queue display | 4 | | TV screen |
| 15 Quality control | 2 | Pre-service inspection, ratings | Post-service checklist, supervisor approval |
| 16 Multi-branch | 4 | Each business is a separate tenant | Owner-level branches need a design first |
| 17 UI | 3 | Recently restyled | Customers, Staff, Services, Expenses, Settings layouts |
| 18 Security | 3 | Per-business row security, PIN lockout | See risks |

## Risks to fix before adding more money features

1. **Refund rules are not role-restricted in the database.** The `auto_refunds` policies in the migrations check the business only, not admin against staff. The admin restriction is in the screen.
2. **Refunds are applied from the browser in several steps.** Two devices refunding the same job at once could both pass the limit check. A single database function would prevent it.
3. **Stock deduction also runs in the browser.** No server-side guard against deducting twice for the same job was found.
4. **Invoices, payments and reports need a check against live data** before being called accurate.

## Suggested order
1. Owner dashboard (this branch).
2. Server-side refunds and stock deduction, with role checks.
3. Daily cash-up.
4. TV queue display.
5. Customer "car is ready" messages.
6. Low-stock alerts, attendance, then bookings, fleet and branches.

## Decisions needed
- May staff record refunds, or admins only?
- Cash-up: one per day, or one per shift?
- Should "profit" include VAT and supplies used?
