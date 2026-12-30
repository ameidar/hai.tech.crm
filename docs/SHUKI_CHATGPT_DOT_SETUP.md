# HaiTech CRM — ChatGPT Dot Integration (Shuki)

**API Key:** `שוקי (ChatGPT Dot)`
**Key ID:** `91817633-d76c-4631-9aac-d59d3d74eda6`
**Prefix:** `haitech_072f7de2`
**Rate Limit:** 1,000 req/min
**Expiry:** None (permanent until revoked)

---

## Setup — MCP Bridge

1. In the ChatGPT Dot MCP bridge configuration, set the secret `CRM_API_KEY` to the raw API key value (provided separately to Ami).
2. Set `CRM_API_BASE` to `https://crm.orma-ai.com/api/v1`
3. All requests must include the header: `X-API-Key: <raw key value>`

---

## Granted Scopes (27 total)

### Read Scopes (17)

| Scope | Entity | Description |
|-------|--------|-------------|
| `read:customers` | לקוחות | List/get customers |
| `read:students` | תלמידים | List/get students |
| `read:leads` | לידים | List/get leads |
| `read:courses` | קורסים | List/get courses |
| `read:branches` | סניפים | List/get branches |
| `read:instructors` | מדריכים | List/get instructors |
| `read:cycles` | מחזורים | List/get cycles |
| `read:meetings` | מפגשים | List/get meetings |
| `read:registrations` | רישומים | List/get registrations |
| `read:attendance` | נוכחות | List/get attendance |
| `read:tasks` | משימות | List/get tasks |
| `read:institutional_orders` | הזמנות מוסדיות | List/get orders |
| `read:paying_bodies` | גופים משלמים | List/get paying bodies |
| `read:reports` | דוחות | Revenue, instructor payments, attendance, cycle progress |
| `read:payments` | תשלומים | Payment records |
| `read:instructor_additions` | תוספות מדריכים | Fixed monthly additions |
| `read:salary_reports` | דוחות שכר | Monthly salary report (explicit-only) |

### Write Scopes (10)

| Scope | Entity | Description |
|-------|--------|-------------|
| `write:tasks` | משימות | Create/update tasks |
| `write:cycles` | מחזורים | Create/update/delete cycles, generate meetings, sync progress, duplicate, bulk update |
| `write:meetings` | מפגשים | Update/delete meetings, postpone, complete, cancel, recalculate, bulk operations |
| `write:registrations` | רישומים | Create/update/delete/cancel registrations, update payments |
| `write:attendance` | נוכחות | Create/update/delete attendance, bulk record |
| `write:customers` | לקוחות | Create/update/delete customers |
| `write:students` | תלמידים | Create/update/delete students |
| `write:leads` | לידים | Update leads, add activities |
| `write:institutional_orders` | הזמנות מוסדיות | Create/update orders and lines |
| `write:paying_bodies` | גופים משלמים | Create/update paying bodies |

### NOT Granted

| Scope | Reason |
|-------|--------|
| `read:bot_config` / `write:bot_config` | WhatsApp bot — explicit-only, internal |
| ~~`read:salary_reports`~~ | ~~Salary data~~ — **Now granted (2026-12-30)** |
| `write:instructors` | Instructor creation/deletion — admin only |
| `write:courses` | Course structure — admin only |
| `write:branches` | Branch management — admin only |
| `read:audit_logs` / `write:audit_logs` | Audit trail — admin only |

---

## Entity → Endpoint Matrix

### Customers (לקוחות)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/customers` | `read:customers` | List with pagination/filters |
| GET | `/customers/:id` | `read:customers` | Get by ID |
| GET | `/customers/:id/students` | `read:customers` | Get customer's students |
| POST | `/customers` | `write:customers` | Create customer |
| PUT | `/customers/:id` | `write:customers` | Update customer |
| DELETE | `/customers/:id` | `write:customers` | Soft delete |
| POST | `/customers/:id/students` | `write:students` | Create student under customer |

### Students (תלמידים)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/students` | `read:students` | List with pagination/filters |
| GET | `/students/:id` | `read:students` | Get by ID |
| GET | `/students/:id/registrations` | `read:students` | Get student's registrations |
| POST | `/students` | `write:students` | Create student |
| PUT | `/students/:id` | `write:students` | Update student |
| DELETE | `/students/:id` | `write:students` | Soft delete |

### Leads (לידים)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/leads` | `read:leads` | List with filters |
| GET | `/leads/:id` | `read:leads` | Get by ID |
| PATCH | `/leads/:id` | `write:leads` | Update lead |
| POST | `/leads/:id/activities` | `write:leads` | Add activity to lead |

### Courses (קורסים)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/courses` | `read:courses` | List courses |
| GET | `/courses/:id` | `read:courses` | Get by ID |
| GET | `/courses/:id/cycles` | `read:courses` | Get course's cycles |

### Branches (סניפים)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/branches` | `read:branches` | List branches |
| GET | `/branches/:id` | `read:branches` | Get by ID |
| GET | `/branches/:id/cycles` | `read:branches` | Get branch's cycles |

### Instructors (מדריכים)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/instructors` | `read:instructors` | List instructors |
| GET | `/instructors/:id` | `read:instructors` | Get by ID |
| GET | `/instructors/:id/cycles` | `read:instructors` | Get instructor's cycles |
| GET | `/instructors/:id/meetings` | `read:instructors` | Get instructor's meetings |
| GET | `/instructors/:id/fixed-additions` | `read:instructor_additions` | List fixed monthly additions |

### Cycles (מחזורים)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/cycles` | `read:cycles` | List with filters |
| GET | `/cycles/:id` | `read:cycles` | Get by ID |
| GET | `/cycles/:id/meetings` | `read:cycles` | Get cycle's meetings |
| GET | `/cycles/:id/registrations` | `read:cycles` | Get cycle's registrations |
| POST | `/cycles` | `write:cycles` | Create cycle (auto-generates meetings) |
| PUT | `/cycles/:id` | `write:cycles` | Update cycle |
| DELETE | `/cycles/:id` | `write:cycles` | Soft delete |
| POST | `/cycles/:id/registrations` | `write:registrations` | Add registration to cycle |
| POST | `/cycles/:id/generate-meetings` | `write:cycles` | Regenerate meetings |
| POST | `/cycles/:id/sync-progress` | `write:cycles` | Sync counters from meetings |
| POST | `/cycles/:id/duplicate` | `write:cycles` | Duplicate cycle with new start date |
| POST | `/cycles/bulk-update` | `write:cycles` | Bulk update multiple cycles |

### Meetings (מפגשים)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/meetings` | `read:meetings` | List with filters |
| GET | `/meetings/:id` | `read:meetings` | Get by ID |
| GET | `/meetings/:id/attendance` | `read:meetings` | Get meeting attendance |
| POST | `/meetings` | `write:meetings` | Create meeting |
| PUT | `/meetings/:id` | `write:meetings` | Update meeting |
| DELETE | `/meetings/:id` | `write:meetings` | Soft delete |
| POST | `/meetings/:id/postpone` | `write:meetings` | Postpone to new date |
| POST | `/meetings/:id/complete` | `write:meetings` | Mark completed |
| POST | `/meetings/:id/cancel` | `write:meetings` | Cancel meeting |
| POST | `/meetings/:id/recalculate` | `write:meetings` | Recalculate financials |
| POST | `/meetings/:id/attendance/bulk` | `write:attendance` | Bulk record attendance |
| POST | `/meetings/bulk-update` | `write:meetings` | Bulk update |
| POST | `/meetings/bulk-recalculate` | `write:meetings` | Bulk recalculate |
| POST | `/meetings/bulk-update-status` | `write:meetings` | Bulk status change |
| POST | `/meetings/bulk-delete` | `write:meetings` | Bulk delete |

### Registrations (רישומים)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/registrations` | `read:registrations` | List with filters |
| GET | `/registrations/:id` | `read:registrations` | Get by ID |
| GET | `/registrations/:id/attendance` | `read:registrations` | Get attendance |
| POST | `/registrations` | `write:registrations` | Create registration |
| PUT | `/registrations/:id` | `write:registrations` | Update registration |
| DELETE | `/registrations/:id` | `write:registrations` | Soft delete |
| POST | `/registrations/:id/cancel` | `write:registrations` | Cancel registration |
| POST | `/registrations/:id/payment` | `write:registrations` | Update payment |

### Attendance (נוכחות)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/attendance` | `read:attendance` | List with filters |
| GET | `/attendance/:id` | `read:attendance` | Get by ID |
| POST | `/attendance` | `write:attendance` | Record attendance |
| PUT | `/attendance/:id` | `write:attendance` | Update record |
| DELETE | `/attendance/:id` | `write:attendance` | Delete record |
| POST | `/attendance/bulk` | `write:attendance` | Bulk create |

### Tasks (משימות)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/tasks` | `read:tasks` | List with filters |
| GET | `/tasks/users` | `read:tasks` | List assignable users |
| GET | `/tasks/:id` | `read:tasks` | Get by ID |
| POST | `/tasks` | `write:tasks` | Create task |
| PATCH | `/tasks/:id` | `write:tasks` | Update task |

### Institutional Orders (הזמנות מוסדיות)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/institutional-orders` | `read:institutional_orders` | List orders |
| GET | `/institutional-orders/:id` | `read:institutional_orders` | Get by ID |
| GET | `/institutional-orders/:id/lines` | `read:institutional_orders` | Get order lines |
| GET | `/institutional-orders/:id/usage` | `read:institutional_orders` | Get usage data |
| POST | `/institutional-orders` | `write:institutional_orders` | Create order |
| PUT | `/institutional-orders/:id` | `write:institutional_orders` | Update order |
| POST | `/institutional-orders/:id/lines` | `write:institutional_orders` | Add line |
| PUT | `/institutional-orders/:id/lines/:lineId` | `write:institutional_orders` | Update line |
| DELETE | `/institutional-orders/:id/lines/:lineId` | `write:institutional_orders` | Delete line |

### Paying Bodies (גופים משלמים)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/paying-bodies` | `read:paying_bodies` | List paying bodies |
| GET | `/paying-bodies/:id` | `read:paying_bodies` | Get by ID |
| POST | `/paying-bodies` | `write:paying_bodies` | Create |
| PUT | `/paying-bodies/:id` | `write:paying_bodies` | Update |

### Reports (דוחות)

| Method | Path | Scope | Description |
|--------|------|-------|-------------|
| GET | `/reports/revenue` | `read:reports` | Revenue report |
| GET | `/reports/revenue/export` | `read:reports` | Revenue export (CSV) |
| GET | `/reports/instructor-payments` | `read:reports` | Instructor payments |
| GET | `/reports/instructor-payments/export` | `read:reports` | Payments export |
| GET | `/reports/attendance` | `read:reports` | Attendance report |
| GET | `/reports/cycle-progress` | `read:reports` | Cycle progress |
| GET | `/reports/cycle-progress/export` | `read:reports` | Progress export |
| GET | `/reports/instructor-salaries` | `read:salary_reports` | Monthly salary report |

#### Salary Report Parameters

`GET /reports/instructor-salaries?month=YYYY-MM&to=YYYY-MM-DD`

| Param | Required | Description |
|-------|----------|-------------|
| `month` | No | Month to report (default: previous month). Format: `YYYY-MM` |
| `to` | No | End date override (inclusive). When provided, the report covers from the 1st of `month` through `to`. Format: `YYYY-MM-DD`. Example: `?month=2026-12&to=2026-12-29` returns Dec 1–29 only. |

Returns per instructor: meetings (date, cycle, hours, payment, activity type), travel, meeting expenses, cycle expenses (approved/pending), fixed monthly additions, activity-type breakdown, grand total. Also: operations staff hours, fixed management salaries, unresolved meetings, and system-wide totals.

---

## Common Query Parameters

All list endpoints support:
- `limit` (default 50, max 100-200 depending on entity)
- `offset` (default 0)

Response format:
```json
{
  "data": [...],
  "pagination": { "total": 1234, "limit": 50, "offset": 0, "hasMore": true },
  "meta": { "requestId": "...", "timestamp": "..." }
}
```

## Error Codes

| Code | Meaning |
|------|---------|
| 400 | Bad request / validation error |
| 401 | Missing or invalid API key |
| 403 | Scope not granted for this operation |
| 404 | Resource not found |
| 429 | Rate limit exceeded |
| 500 | Server error |

---

## Notes

- API key is passed via `X-API-Key` header (not Bearer token)
- All dates are ISO 8601 UTC
- IDs are UUIDs (some legacy imported records use CUID format)
- Soft-deleted records are excluded from list results by default
- Write operations trigger audit logs automatically
