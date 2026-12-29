# AGENTS.md — Dhruva Dashboard Backend

> **Read this file first, before every change.** It is the single source of truth for how this
> codebase is put together. **Keeping it up to date is part of every task** — see
> [§13 Maintenance protocol](#13-maintenance-protocol-mandatory) and log your change in
> [§14 Change log](#14-change-log).

---

## 1. What this project is

The Node.js/Express REST API behind the **Dhruva** event-management back-office dashboard.
It covers:

- **Client bookings** ("events"): weddings and other events, their sub-event types, venues,
  coordinators, agreed and payable amounts, and the advance payment schedule.
- **Requests/requirements**: department spend requests with a multi-role approval workflow
  (Accounts, Owner, Approver, CA).
- **Daybook**: daily cash/account inflow and outflow, profit/loss, and opening/closing balances.
- **Vendors, departments, users, checklists, bills/EMIs, budget reports, client leads,
  marketing targets, personal calendar, spreadsheet workbooks** (Univer Sheets snapshots).

The frontend is a separate React app, not in this repo. Contracts shared with the frontend
live in `Routes/**/*.md` (see §11).

## 2. Tech stack and runtime

| Item | Value |
|---|---|
| Language | JavaScript, **CommonJS** (`require` / `module.exports`). No TypeScript, no build step |
| Framework | **Express 5** (`express@^5.1.0`): route-order rules differ from v4, see §6 |
| DB | MongoDB via **Mongoose 8** |
| Auth | JWT (`jsonwebtoken`), passwords hashed with `bcrypt` (cost 12) |
| Validation | `express-validator` in route files, plus manual checks in controllers |
| Middleware | `cors()` (open), `helmet.crossOriginResourcePolicy`, `morgan('dev')` |
| Deploy | **Serverless Framework v3** → AWS Lambda (`nodejs18.x`, `ap-south-1`, 1024 MB, 29 s timeout) behind **HTTP API** |
| Local | `node app.js` (port `PORT` or **4010**) |
| Tests | **None.** `npm test` just exits 1. No linter or formatter config |

## 3. Commands

```bash
npm install
npm start                 # node app.js (connects to DB, then listens on :4010)
npm run dev               # nodemon app.js. nodemon is NOT in package.json, so it needs a global install
npm run sls:offline       # serverless offline (local Lambda emulation)
npm run sls:deploy        # deploy stage "dev"
npm run sls:deploy:prod   # deploy stage "prod"
```

**Deployed environment:**

| Stage | Stack | Region | API base URL (frontend uses this) |
|---|---|---|---|
| dev | `dashboard-dev` | ap-south-1 | `https://gbgmfpqxbi.execute-api.ap-south-1.amazonaws.com/api/` |

**How to deploy.** Serverless v3 here doesn't read `.env` on its own (`useDotenv` isn't set),
so export the variables first. Otherwise the hard-coded fallbacks in `serverless.yml` are used.
AWS credentials come from the **`dhruva-deploy` profile** in `~/.aws/credentials`
(`provider.profile` in `serverless.yml`), which is the account that owns `dashboard-dev`. The
machine's `[default]` profile is a **different** key and would deploy to a different stack and
URL. Never write keys into the repo. Make sure no `AWS_ACCESS_KEY_ID` env var is set, because
it overrides the profile.

```bash
set -a; . ./.env; set +a
npx serverless deploy --stage dev --region ap-south-1
curl https://gbgmfpqxbi.execute-api.ap-south-1.amazonaws.com/api/health   # expect {"status":"ok"}
```

**Smoke check (no DB, no server):** this loads every route, controller and model, so it catches
broken `require`s and syntax errors:

```bash
AWS_LAMBDA_FUNCTION_NAME=check DB_URL= node -e "require('./app'); console.log('OK')"
```

Expected output today is `OK`, plus one known Mongoose warning about a duplicate `eventId`
index (see §12). Run this after **every** change.

## 4. Environment variables

Loaded with `dotenv` from `.env`, which is git-ignored. **Never commit secrets or paste them
into docs or this file.**

| Var | Used by | Notes |
|---|---|---|
| `DB_URL` | `lib/mongo.js` | Required. The process exits locally, or Lambda returns 503, if it is missing or unreachable |
| `JWT_SECRET` | `authentication/is-auth.js`, `Controlers/User`, `Controlers/counter`, `utils/functions.js` | Signs and verifies tokens. Also used as the "token" for the internal counter endpoint |
| `TOKEN_VALIDITY` | User login | Access-token TTL, default `1d` |
| `TOKEN_MAX_VALIDITY` | User login | Refresh-token TTL, default `7d` |
| `PORT` | `app.js` | Default 4010 |
| `BILLS_BUCKET`, `BILLS_BUCKET_REGION` | `utils/billStorage.js` | Private files bucket (S3): Everyday Expenses bills (`everyday-expenses/`) and Hotels files (`hotels/`). Set by `serverless.yml` from the `BillsBucket` resource. Unset locally, so presign/URL/save-with-files return 503 |
| `API_ROOT` | `utils/functions.js` | Base URL the server uses to call **its own** `/api/counter` over HTTP. **Not in `.env` today**, so department creation fails (§12) |
| `AWS_LAMBDA_FUNCTION_NAME` | `app.js`, `lib/mongo.js` | Set automatically by Lambda and switches Lambda-specific behaviour |
| `NODE_ENV` | serverless.yml | Set to the stage name |
| `TNO_V1_SMTP_*`, `TNO_OWNER_SMS_*` | `utils/sendEmail.js`, `utils/functions.js` | Legacy. Unused, see §10 |

## 5. Directory layout

The folder names **`Controlers`** (one "l") and **`Modals`** (meaning models) are misspelled on
purpose. **Do not rename them**, because every `require` path depends on them.

```
app.js                      Express app: middleware, /api mounts, local cron, local listen
handler.js                  Lambda entry (serverless-http). Warm-up ping handling, DB connect per invoke
lib/mongo.js                ensureConnected(): cached global Mongoose connection (Lambda-safe)
authentication/is-auth.js   JWT middleware → sets req.userId
serverless.yml              AWS deploy config
Routes/<Module>/index.js    express.Router per module (+ frontend contract .md files)
Controlers/<Module>/index.js  Request handlers (business logic lives here)
Modals/<Module>/index.js    Mongoose schemas/models
Modals/Daybook/{DaybookInflow,DaybookOutflow,DaybookOpeningBalance}/index.js
utils/
  dataCutoff.js             GLOBAL data-visibility cutoff (see §8). Very important
  daybook.js                Daybook V2 money rules, account list, validation, balance walk (see §7 /daybook)
  everydayExpenses.js       Everyday Expenses rules engine (calculateExpense), grades, IST lock helpers, seed categories
  billStorage.js            S3 presigned PUT/GET, HeadObject, delete (Everyday Expenses bills + Hotels files)
  hotel.js                  Hotels: THE access rule (hotelAccessOf/loadHotelAccess), nameKey, file kinds/types/limits
  clock.js                  Server clock (clock.now()). Use it for anything time-sensitive so tests can pin time
  reviewerAccess.js         THE reviewer rule + loadUserAccess() (Everyday Expenses + Employee Statistics)
  bookingMoney.js           Booking money rules (payable, complete-wedding dedupe, advance state). Shared by Bookings + Employee Stats
  bookingDates.js           IST day helpers + Bookings-list primary event date / eventDate sort
  employeeStats.js          Employee Statistics definitions (Totals object, months, previous period, monthly top)
  statusCodes.js            STATUS constants (NOTE: NOT_FOUND = 204!)
  messages.js               MESSAGE constants
  validations.js            name/email/phone/password validators (async, return {status})
  functions.js              counter HTTP helpers (+ dead SMS/report code)
  constants.js              legacy constants from another project (unused)
  sendEmail.js              legacy, requires `nodemailer` which is NOT installed (unused)
functions/                  empty (app.js comment mentions functions/cleanupAssets.js, which doesn't exist)
.serverless/                Serverless build output. It IS tracked in git (api.zip etc.)
PAYLOAD_EXAMPLES.md         example booking payloads
Budget report ... .xlsx     sample spreadsheet (excluded from deploy)
```

Each module is one folder name in each of the three layers, e.g. `Routes/request` →
`Controlers/request` → `Modals/Request`. Casing is inconsistent between layers, so check it.

## 6. Request lifecycle and conventions

1. **Lambda only:** `handler.js` strips a bogus `content-encoding: gzip` header and
   defaults `content-type` to JSON. It also short-circuits EventBridge warm-up events
   (`source === 'aws.events'`), then awaits `ensureConnected()`. It returns **503
   `{code:'DB_CONNECTION'}`** if Mongo is down.
2. `app.js` uses a custom JSON body parser on Lambda and `express.json({limit:'2048mb'})`
   locally.
3. All APIs are mounted under **`/api/`**. `GET /api/health` is the health check, and
   `/api/assets` serves static files from `./assets`. That folder doesn't exist in the repo,
   and a local-only cron at 01:01 clears it.
4. Route → optional `isAuth` → optional `express-validator` chain → controller.

### Auth model (read carefully)
- The client sends the **raw JWT in the `Authorization` header with no `Bearer ` prefix**.
  `is-auth.js` verifies it with `jwt.verify(token, JWT_SECRET)`.
- The token payload is `{ uid, role }`. The middleware sets **`req.userId = uid || id`**. It
  does **not** set `req.role`.
- **Controllers read the role themselves** with `jwt.decode(req.get('Authorization'))`, which
  decodes without verifying. That is only safe on routes that also use `isAuth`. On public
  routes, `decodedToken` may be `null`, so guard it with `decodedToken?.role`.
- Role failures return **401** (`STATUS.UNAUTHORISED`) with `MESSAGE.unauthorized` in most
  modules. Bookings delete/edit return **403**.
- There is **no refresh endpoint**. Login returns a `refresh_token`, but nothing consumes it.

### Roles
`ADMIN, DEPARTMENT, OWNER, ACCOUNTS, MARKETING, APPROVER, CA` (enum in `Modals/User`).
The user schema default is `ADMIN`. Each controller keeps its own role arrays, so when you add
a role, grep for every `includes(decodedToken.role)` and every `*_ROLES` constant.

### Response and coding conventions (follow the local style of the module you edit)
- Use `STATUS.*` and `MESSAGE.*` from `utils/`. **`STATUS.NOT_FOUND` is 204** (No Content, so
  the body is dropped). Newer code uses a literal `404` on purpose. For a real not-found error
  in new code, use `404`.
- Errors look like `{ message, error?: error.message, field? }`. Validation failures use 422
  (`STATUS.VALIDATION_FAILED`) or 400.
- Duplicate key (`error.code === 11000`) → **409**. The same applies to optimistic-lock
  conflicts and "still referenced" deletes.
- Most models have a `toJSON` transform: `_id` → `id`, and `__v` is removed. `.lean()` queries
  skip the transform and return `_id`. Frontends often receive both shapes.
- Money totals in booking dashboards are **whole rupees** (`roundRupee`).
- Escape user input before building `$regex`. Use the existing `escapeRegex` and
  `replace(/[.*+?^${}()|[\]\\]/g,'\\$&')` helpers.
- Use `.maxTimeMS(...)` on heavy queries (20–30 s). Lambda's hard limit is 29 s.
- Express 5: **`req.query` is read-only in effect** (a getter that re-parses the URL), so assignments to it
  are silently lost. Copy it, or shadow it with `Object.defineProperty(req, 'query', …)`.
- Express 5 matching: **register static paths (`/minimal`, `/excel`, `/group-by`, `/vendor/:id`
  …) before `/:id`**. Comments in the route files mark where this matters.
- Large commented-out blocks are old versions kept in place (e.g. the top ~1040 lines of
  `Controlers/Vendor`, the top of `Controlers/Bills`, `Routes/Bills`, `Routes/Vendor`,
  `Routes/ClientsBookings`). Ignore them, and don't edit them by mistake when using
  search-and-replace.

## 7. API surface (all prefixed `/api`)

Auth column: **JWT** = `isAuth`, **public** = no middleware. "Roles" means a role check inside
the controller.

### `/user` (Routes/User)
| Method & path | Auth | Roles / notes |
|---|---|---|
| POST `/register-token` | public | Self-registration. **Takes `role` from the body** (security risk, §12). Stores email in `email_data.temp_email_id` |
| POST `/login` | public | `{email_id,password}` → `{access_token, refresh_token, user_id, name, email_id, role, designation, is_active, departments[], dataCutoffDate, hotelAccess}` (`hotelAccess` = `MEMBER`/`VIEWER`/`NONE`, §7 `/hotel`). Looks up `email_data.email_id`, then `temp_email_id` |
| POST `/` | JWT | ADMIN. Body `first_name,last_name,email_data.email_id,password,phone_data.phone_number,role,designation?,department?` (DEPARTMENT role requires `department`) |
| GET `/` | JWT | ADMIN, OWNER. `?status,size,page,sort` |
| GET `/:id` | JWT | ADMIN, OWNER |
| PATCH `/:id` | JWT | ADMIN. Partial update; also accepts a **password-only** body `{password}` (6–128 chars, bcrypt cost 12, 422 otherwise) for the Admin password reset |
| PATCH `/status/:id` | JWT | ADMIN |
| PATCH `/archive/:id` | JWT | ADMIN, toggles `is_archived` |
| DELETE `/:id` | JWT | ADMIN |
| PATCH `/change/password` | JWT | Any role. Changes the caller's own password |

The User model's `toJSON` drops `password`, so no response carries the hash.

### `/department`
All routes use JWT. Only **POST `/` checks for ADMIN**. The other routes have no role check.
Routes: PATCH `/status/:id`, PATCH `/archive/:id`, DELETE `/:id`, PATCH `/:id`, POST `/`,
GET `/similar/:name`, GET `/all`, GET `/active`, GET `/:id`, GET `/`.
Create assigns `department_id` from `/counter` through an HTTP self-call (§12).

### `/counter`
Public. GET `/?entity=DEPARTMENT` returns the count. POST `/` with `{entity, token}` increments
it, and `token` must equal `JWT_SECRET`.

### `/request` (spend requests, the approval workflow)
All routes use JWT.
| Method & path | Roles |
|---|---|
| POST `/` | DEPARTMENT, ADMIN. Body: `purpose, amount, transation_in (CASH/ACCOUNT), priority (HIGH/MEDIUM/LOW), required_date?, vendor?, event_reference?, groupBy?, note?, remarks?`. The department comes from the user's first department |
| GET `/my-requests`, GET `/my-requests/:id` | any (own requests). `page,size,status,required_date*` |
| GET `/` | OWNER, ADMIN, DEPARTMENT, APPROVER, CA → `{items, departmentWiseItems, totalItems, pagination}` |
| GET `/all` | same roles → `{departments:{<name>:[...]}, pagination, totalItems}` |
| GET/POST `/group-by`, DELETE `/group-by/:id` | read: OWNER/ADMIN/DEPARTMENT/APPROVER/CA. write: OWNER/ADMIN/DEPARTMENT. delete: OWNER/ADMIN (409 if referenced) |
| GET `/:id` | OWNER, ADMIN, CA |
| PATCH `/:id` | OWNER, DEPARTMENT, APPROVER, CA (see the workflow below) |
| PATCH `/ca-check/bulk` | **CA only.** `{ids (≤ 200), ca_check: APPROVED/REJECTED}` → `{updated[], failed[{id, message}]}`. Changes only `ca_check: PENDING` requests and writes the same fields as the CA `ca_approved` path of PATCH `/:id`. Atomic per id, not per call |
| PATCH `/:id/archive` | OWNER, ADMIN (toggle) |
| DELETE `/:id` | any authenticated role (hard delete) |
| GET `/department/:id` | any. Returns `STATUS.NOT_FOUND` (204) when empty |

List filters for GET `/` and `/all`: `page`, `size|limit` (max 100), `status`, `priority`,
`department` (id **or** name), `accounts_check`, `ca_check`, `owner_check`, `approver_check`,
`event|eventId`, `vendor|vendorId`, `groupBy`, `startDate`/`endDate` (on createdAt),
`required_date_start`/`_end`, `search`. Note that `search` targets fields that don't exist
(`title`, `description`, populated user fields), so in practice only department-name matches
work.

**Approval workflow (`updateRequest`).** Setting `status` to APPROVED/COMPLETED or REJECTED
stamps a per-role check field:
- DEPARTMENT → `accounts_check` (the "accounts" step is done by DEPARTMENT users)
- OWNER → `owner_check`
- APPROVER → `approver_check`
- CA → `ca_check`, plus `ca_approved`, `ca_approved_by`, `ca_approved_at`

`ca_approved` (boolean) can only be set by CA, and it also sets `status` when status wasn't
sent. Only OWNER, APPROVER and CA can set `approver_amount`.

`amount_paid` stores the **latest payment** and adds to `total_amount_paid`. Every update sets
`handled_by`.

Daybook outflow reads `amount_paid > 0`, keyed on `updatedAt`.

### `/vendor`
All routes use JWT **except GET `/all`**. POST `/` allows all 7 roles. `vendor_code` is
auto-generated with prefix `A-SBE` / `C-SBE` / `AC-SBE` / `SBE` from `specify_cat`
(account / cash / cash_and_account / other), taking the max existing number + 1.
GET `/list` is paginated (limit ≤ 500). GET `/minimal` returns id, name, code (≤ 5000).
GET `/department/:id` and GET `/` return the user's department vendors. DELETE `/:id/safe`
returns 409 when the vendor is referenced by requests or budget reports. DELETE `/:id` is a
hard delete. Also GET/PUT `/:id`.

### `/events` (client bookings, `Modals/ClientsBookings`, model `Event`)
| Method & path | Auth | Notes |
|---|---|---|
| POST `/` | JWT | Body `eventId` (= EventName id), `clientName`, `contactNumber`, `eventTypes[]`, … A string `eventTypes[].eventType` **auto-creates** the EventType |
| GET `/my-events` | JWT | `createdBy = caller` |
| GET `/minimal` | **public** | id, eventName, client info, budgetReport meta |
| GET `/leaderboard` | **public** | `mode=mostBooked|mostAmount`, `month=YYYY-MM`, `page,limit` |
| GET `/balance-sheet` | JWT | Confirmed events only: payable − received |
| GET `/` | **public** | Main list + `summary` + `totalsByStatus` (all/confirmed/pending/inprogress/cancelled) + `totalEstimatedBudget` from leads |
| GET `/:eventId` | JWT | + `budgetReport` meta |
| PUT `/:eventId/edit` | JWT | ADMIN/OWNER or creator. **Keeps received fields** of existing advances (matched by eventType + advanceNumber) |
| PATCH `/:eventId/advances/:advanceNumber` | JWT | DEPARTMENT, OWNER, APPROVER, CA. Records received amount/date/remarks/mode |
| PATCH `/:eventId/event-types/:eventTypeId/advances/:advanceNumber` | JWT | same roles. `eventTypeId` = subdoc `_id` or EventType id |
| DELETE `/:eventId` | JWT | ADMIN/OWNER or creator. Also deletes BudgetReports + the `budget-report` workbook and nulls `request.event_reference` |

List query params: `status|eventConfirmation` (`confirmed|inprogress|cancelled|canceled`),
`eventName` (id or name regex), `startDate`, `endDate`, `venue|venueLocation`,
`subVenue|subVenueLocation`, `page`, `limit` (≤ 500, unpaginated when omitted), `search`
(balance-sheet only).

**Added 2026-11-21 (optional, additive):** `sort=eventDate` (Bookings-list order, stable across
pages), `primaryEventDate` on each row, `advances[].state` (received/partial/pending from the
amounts), `advanceFrom`/`advanceTo` (IST days) and the aliases `venueId`/`subVenueId`. These apply
to GET `/` and `/my-events`; see `Routes/ClientsBookings/EVENTS_LIST_FRONTEND.md`.

**Booking money rules (keep consistent across every rollup; they live in `utils/bookingMoney.js`, never copy them):**
- `advancePaymentType === 'complete'` → payable = `eventTypes[0].totalPayable` only.
  Otherwise, sum every `eventTypes[].totalPayable`.
- **Wedding + `complete`** (event name label === `"Wedding"`) → agreed =
  `eventTypes[0].agreedAmount`. Received/expected advances are **de-duplicated by
  advanceNumber** (max per key). Otherwise the values are summed flat.
- `eventConfirmation` enum: `'Confirmed Event' | 'InProgress' | 'Cancelled'`. Note the space and
  the casing. ClientLead uses `Inprogress` / `Confirmed` / `Cancelled` instead.
- Imported data can have **string `_id`s and string dates**. Use `findEventDocById`,
  `idQueryValues` and the `$convert`-based `applyEventTypesElemFilter`, not plain casts.

### `/event-names` (`Modals/events`, model `EventName`), `/event-types` (`Modals/eventTypes`), `/venue`, `/sub-venue-location`
Simple CRUD with **no auth** (the `isAuth` lines are commented out). express-validator requires
`name`. EventType also requires `event`, and SubVenue requires `venue`. Extra routes: GET
`/event-types/event/:eventId` and GET `/sub-venue-location/venue/:venueId`. Updates use PATCH.

### `/coordinators`
CRUD, public **except GET `/:id`**, which uses JWT. Updates use PATCH.

### `/checklist`
All routes use JWT, with no role checks (they're commented out). Routes: POST `/` (nested
`subHeadings[].checklists[]` validated), GET `/`, GET `/active/all`, GET/PATCH/DELETE `/:id`,
PATCH `/status/:id`, PATCH `/archive/:id`.

### `/bills` (EMIs)
**No auth at all.** CRUD on `/` and `/:id`, plus GET `/emi/status`, PUT `/emi/status/:id`,
PUT `/emi/bulk/:id`. `frequency` is MONTHLY/QUARTERLY/YEARLY. GET fills in missing periods
between `startDate||emiDate` and `emi_end_date`, using `defaultAmount` for them.

### `/budget-report` (legacy JSON budget reports, collection `budgetreports`)
All routes use JWT, with no role checks. Routes: POST `/`, POST `/:id/clone`, GET `/`,
GET `/vendor/:vendorId`, GET `/event/:eventId`, GET `/:id`, PUT `/:id`. `vendorIds` is derived
from `budgetData.groups.*[].vendorId`.
The **newer Excel budget report** lives in spreadsheet-workbooks (`module=budget-report`).

### `/client-leads`
**All public, no JWT**, so `createdBy` is always null. Routes: POST `/`, GET `/` (filters
`status`, `assignedTo`, `startDate`/`endDate` YYYY-MM-DD or `month=YYYY-MM`, and it returns a
budget `summary`), GET/PUT `/excel` (shared Leads Tracker workbook), GET/PUT/DELETE `/:id`.
`convertedByMarketing=true` moves `estimatedBudget` from the "estimated" total to the
"converted" total, and `convertedAt` is managed automatically.

### `/daybook` (Daybook V2: a pure manual ledger)
**Full contract: `Routes/daybook/DAYBOOK_V2_CONTRACT.md`**, including the backend
implementation notes at its end. All routes use JWT, with roles **OWNER, ADMIN, CA, ACCOUNTS,
APPROVER, DEPARTMENT** (not MARKETING).
The daybook is **not** linked to requests or booking advances any more. Every row is typed in
by Accounts.
- GET `/?startDate&endDate` (YYYY-MM-DD, inclusive; `date=` is shorthand), `limit` (default
  200, max 1000) → `{inflow{count,totals{gross,gst,tds,net},data}, outflow{count,totals{amountPaid,tds,gst,actual},data}, surplusDeficit{value,type SURPLUS|DEFICIT}, openingBalanceSet, balances{days[]}}`.
  Totals always cover all matching rows. The range is capped at 3660 days (400).
- POST `/inflows`, PUT/DELETE `/inflows/:id` (PUT is a full replace).
  `netAmountReceived = round2(amountReceived − gst − tds)`. CASH must have gst = tds = 0.
- POST `/outflows`, PUT/DELETE `/outflows/:id`. `vendorId` is required, and a snapshot of
  `vendorName` and `vendorCode` is stored.
  `actualAmountPaid = round2(amountPaid − tds + gst)`.
- GET/PUT `/opening-balance`: a single document `{asOfDate, balances[{source, amount}]}`.
  PUT needs every source exactly once (negative amounts allowed), and returns 409 if any
  entry is dated before `asOfDate`.
- **Balances are never stored.** `balances.days` is computed on read by walking from `asOfDate`
  (`utils/daybook.js` `computeBalanceDays`, which matches the contract's reference algorithm).
  There is one row per calendar day, carried forward, and closing balances can be negative.
- Sources are `Cash` + the fixed account list in `utils/daybook.js` `ACCOUNT_NAMES`, which must
  match the frontend `daybookConfig.js`. If the list changes, change both, and the
  opening-balance document must then be re-saved with every source.
- **Never trust client net/actual amounts.** All money math goes through `utils/daybook.js`.
- Dates are plain `YYYY-MM-DD` strings (no time zones). Entries must be dated on or after
  `asOfDate` once an opening balance exists.

### `/spreadsheet-workbooks` (Univer Sheets snapshots, collection `spreadsheetworkbooks`)
JWT plus roles (all 7), **except `module=client-leads`, which is public**.
Modules: `client-leads` (key `default`), `hotel-leads` (key `default` only; **hotel MEMBERs only**, checked from the DB, Owner/Admin 403), `budget-report` (key = event `_id`; the event must be
Confirmed Event or InProgress), `daybook-inflow`, `daybook-outflow` (key = YYYY-MM-DD).
`daily-expenses` was removed on 2026-11-18 and now returns 400 (replaced by `/everyday-expenses`).
- GET `?module&key` returns one workbook. A missing workbook returns a 200 with
  `workbookData:null, version:0`. GET `?module&list=1[&date|from|to]` returns metadata only.
- PUT `/`: upsert. **Optimistic locking:** when updating, `version` must match, or the API
  returns 409. `workbookData` is replaced **wholesale** (no deep merge), max ~12 MB (413).
- POST `/clone` (budget-report only): `{module, sourceKey, targetKey}`. Returns 409 if the
  target already has one.
- DELETE `?module&key`.

### `/marketing-targets`
JWT. Write and delete: OWNER, ADMIN, DEPARTMENT. Read: any role. `{teamName, month: YYYY-MM,
targetAmount, note}` is unique per (teamName, month), with a 409 on duplicates.

### `/personal-calendar`
JWT, scoped to `req.userId`. `category` is one of TODO_LIST, PROBLEM_RESOLVES,
GENERAL_MEETING_NOTES. GET filters: `category`, `from`, `to` on `startAt`.

### `/settings`
GET `/data-cutoff` (JWT) → `{cutoffDate}`.

### `/hotel` (Hotels section)
**Full contract: `Routes/Hotel/HOTEL_CONTRACT.md`**, including the implementation notes and exact
response shapes at its end. Every route uses JWT plus `loadHotelUser`, which reads the caller's role and
`user.hotelAccess` **from the DB** (`utils/hotel.js`; never re-implement it):
**VIEWER** = role OWNER; **MEMBER** = `hotelAccess: true` and role not ADMIN/OWNER; **NONE** = everyone
else, **including ADMIN**.
- GET `/me` (anyone) → `{access, userId}`. GET/PUT `/access`: **ADMIN only** (grant/revoke; 400 and
  nothing changed if any id is ADMIN/OWNER). GET `/members`: MEMBER, VIEWER.
- Read (MEMBER, VIEWER): `/hotels`, `/hotels/:id`, `/hotels/:id/documents`, `/meetings`, `/meetings/:id`,
  `/calendar`, `/uploads/url`. Write: MEMBER only.
- Leads (`/leads`, `/leads/:id`): MEMBER only (Owner 403). Totals: converted vs not converted, independent of status.
- **Creator-only** (`createdBy` = caller, else 403): delete hotel (also 409 `IN_USE` while meetings,
  calendar entries or leads refer to it), delete contact, delete meeting, edit/delete calendar entry.
  Document delete and removing a meeting file: uploader only. Hotel `nameKey` is unique (409 `DUPLICATE`).
- `GET /hotels` items carry `contactCount`, `meetingCount` and `documentCount` (own documents + meeting files = length of `/hotels/:id/documents`).
- Notes: GET/POST `/hotels/:id/notes` (read MEMBER/VIEWER, add MEMBER), PUT `/notes/:noteId` (any MEMBER),
  DELETE `/notes/:noteId` (creator only). `text` has no length limit; hotel delete removes notes, never blocks on them.
- Meetings and calendar entries have `meetingType` `CLIENT`/`HOTEL` (`null` on older records, never auto-filled;
  a POST without it is still accepted for one release). `GET /meetings?meetingType=` filters before paging.
- Responses: meetings, entries and leads carry `hotel: {_id, name}`; create/update return the saved record
  (top level + wrapper key). Exact shapes: contract §10.
- Files: presigned PUT to the private bucket under `hotels/<userId>/…` (same bucket as Everyday Expenses).
  On save, new keys must use the caller's prefix and match S3 size/type (HeadObject). S3 objects are deleted
  with their record.

### `/employee-stats` (bookings per employee per month)
**Full contract: `Routes/EmployeeStats/EMPLOYEE_STATS_CONTRACT.md`.** It uses JWT plus
`requireStatsReviewer`: the same reviewer rule as Everyday Expenses (`utils/reviewerAccess.js`).
Everyone else, including ADMIN, gets 403.
- GET `/filters`, GET `/?from&to[&dateBasis=booked|event][&department][&userId…]`, and
  GET `/:userId/bookings` (`userId` may be `unassigned`).
- **Credited employee:** `bookedBy`, falling back to `createdBy` (`bookedBy` doesn't exist today).
- **Month:** the IST month of `createdAt` (booked) or of the first ceremony date (event).
- **Money:** `utils/bookingMoney.js` (same as the Bookings screens).
- `months`, `monthly` and each `byMonth` cover every month in the range, zeros included.
  `previous` is the same-length period just before `from`, and is `null` when it would start
  before the floor.
- Answers are cached for 60 s per caller and query (in memory, per Lambda container).

### `/everyday-expenses` (employee expense claims)
**Full contract: `Routes/EverydayExpenses/EVERYDAY_EXPENSES_CONTRACT.md`**, including the
implementation notes at its end. Every route uses JWT plus `loadExpenseUser`, which reads the
caller's role and departments **from the DB**, not the token. **ADMIN gets 403 on everything.**
- **Reviewers** are role CA, APPROVER or OWNER, **or** any active department named
  `HR DEPARTMENT` or `HR` (trim, collapse spaces, case-insensitive). HR staff have role
  `DEPARTMENT`; the live department is `HR DEPARTMENT` (`department_id` 9). The rule lives only in
  `utils/reviewerAccess.js` (`isExpenseReviewer`, `loadUserAccess`; re-exported by
  `utils/everydayExpenses.js`); never re-implement it. `requireReviewer` guards GET `/` (overview), `/people`,
  PUT `/grades`, PUT `/settings`, POST/PUT `/categories`, POST `/reject` and POST `/repay`.
  Reviewers can never reject or repay their own entries.
- Everyone else: GET `/me`, GET `/categories`, GET `/mine?month=`, POST `/`, PUT/DELETE `/:id`
  (own entries, before the lock), POST `/uploads/presign`, GET `/uploads/url?key=`.
- **Money:** only `utils/everydayExpenses.js` `calculateExpense()` computes `reimbursable` and
  `cappedBy`. Each entry stores `categorySnapshot` + `gradeAtSubmit`, so category edits never
  change old entries.
- **Lock:** `editableUntil` = 00:00 IST of the day after creation, using the server clock
  (`utils/clock.js`). After that, PUT/DELETE return `409 {code:'LOCKED'}`, and nobody can
  override it. Entries already REJECTED or REPAID return `409 {code:'CONFLICT'}`. Every
  list/save response includes `serverTime`.
- **Bills:** the browser uploads directly to the private S3 bucket with a presigned PUT
  (Content-Type and Content-Length are signed). Keys are `everyday-expenses/<userId>/<YYYY-MM>/<uuid>-<name>`.
  On save, every key must use the caller's prefix and pass HeadObject with a matching size.
- Seed categories (14) are inserted once, lazily. Reject/repay take at most 200 ids and return
  a result per id.

## 8. Global data-visibility cutoff (`utils/dataCutoff.js`). Know this before touching any list API

The `appsettings` collection holds the key `dataVisibilityCutoffDate` (YYYY-MM-DD, inclusive).
It defaults to **`2026-04-01`**. A legacy value of `2026-03-01` is auto-migrated to the default,
and the value is cached for 60 s per process. Clearing the value turns the filter off, and an
error falls back to the default. **Older data is hidden** by raising the `$gte` floor:

| Where | Field |
|---|---|
| Requests (my, all, `/all`, by department) | `required_date` (docs with no `required_date` are excluded too) |
| Events list, my-events, balance-sheet, minimal, leaderboard | at least one `eventTypes[].startDate ≥ cutoff` (string dates coerced) |
| Client leads list, leads estimated-budget card | `startDate` |
| Personal calendar | `startAt` |
| Bills list | `startDate ?? emiDate` |
| Employee Statistics | `from` is clamped up to the cutoff; `previous` is `null` when it would start before it |
| Everyday Expenses | **exempt on purpose** (a new module with its own `claimWindowDays`) |
| Hotels (`/hotel`, `hotel-leads` sheet) | **exempt on purpose**: a new section, and its lead totals must count leads without a `startDate` |
| Daybook V2 | **exempt on purpose.** The ledger starts at the opening balance's `asOfDate`, and clamping would make totals disagree with balances |
| Spreadsheet date-key modules | keys and list ranges before the cutoff return empty |
| Login response | `dataCutoffDate` |

**When you add a new list or report endpoint, apply the cutoff the same way**, or explicitly
document why it's exempt. Use `applyDateFieldCutoff(query, field, await getDataCutoffDate())`
for simple date fields.

## 9. Data model quick reference (Mongoose model name → collection)

| Model file | `mongoose.model` name | Key fields / notes |
|---|---|---|
| User | `user` | `first_name,last_name,email_data{email_id,temp_email_id,…},phone_data{phone_number,…},role,designation,department{has_department,department:[ObjectId]},password,is_active,is_archived,hotelAccess (bool, default false)`. Text index on name, email, phone. `toJSON` drops `password` |
| Department | `department` | `department_id` (from counter), `name, is_active, is_archived` |
| Counter | `counter` | `entity` enum `['DEPARTMENT']`, `count` |
| Request | `request` | see §7. **`amount_paid` is declared twice** (Boolean, then Number), and the later Number wins. Field name `transation_in` is misspelled on purpose, so keep it. Refs: `requested_by/handled_by/ca_approved_by→user`, `department`, `vendor`, `event_reference→Event`, `groupBy→RequestGroupBy`. 8 compound indexes, each starting with `is_archived` |
| RequestGroupBy | `RequestGroupBy` (coll `request_group_bys`) | unique `name` |
| Vendor | `vendor` | unique `vendor_code`, required `name, person_category, company_name`. `specify_cat` cash/account/cash_and_account. `vendor_status` ACTIVE/INACTIVE. `department`, `vendor_belongs_to→department` |
| ClientsBookings | `Event` (coll `events`) | `eventName→EventName`, `eventTypes[]{eventType→EventType, startDate, endDate, venueLocation→venue, subVenueLocation→subVenueLocation, coordinator→coordinator, agreedAmount, accountAmount, accountGst, accountAmountWithGst, cashAmount, totalPayable, advances[]{advanceNumber, expectedAmount, advanceDate, status, receivedAmount, receivedDate, givenBy, collectedBy, modeOfPayment cash/account, remarks, updatedBy, updatedAt}}`, `clientName, brideName, groomName, lead1/lead2→coordinator, contactNumber, alt*, note, meetingDate, eventConfirmation, advancePaymentType complete/separate, createdBy→user` |
| events | `EventName` (coll `eventnames`) | unique `name` (e.g. "Wedding") |
| eventTypes | `EventType` | `name, event→EventName`, unique (name, event) |
| Venue / SubVenueLocation | `venue` / `subVenueLocation` | venue `name` unique. Sub venue has `venue` ref |
| Coordinators | `coordinator` | `name, contact_number, email, is_active, is_archived` |
| Checklist | `checklist` | `heading, eventReference (string), subHeadings[]{subHeadingName, checklists[]{checklistName, units, length, breadth, depth, quantity, rate}}` |
| Bills | `Bill` | `name, belongs_to, startDate, frequency, emi_end_date, emiType, emiDate, defaultAmount, emiStatus[]{month, year, emiAmount, paid, amountPaid, remarks, paymentMode Cash/Account, paymentDate}`. Virtuals `totalEmiAmount, totalPaid, remainingAmount` |
| BudgetReport | `budgetreport` | `eventId→Event, budgetData (Mixed), exteriorDetails, metadata, vendorIds[]` |
| ClientLead | `clientlead` | `status Inprogress/Confirmed/Cancelled, clientDetails, eventTypeDetails, assignedTo→coordinator, startDate, endDate, notes, estimatedBudget, convertedByMarketing, convertedAt, createdBy` |
| MarketingTarget | `MarketingTarget` (coll `marketing_targets`) | unique (teamName, month) |
| PersonalCalendar | `PersonalCalendar` (coll `personal_calendars`) | `userId, title, category, startAt, endAt, description` |
| Settings | `appsetting` | `key` unique, `value` Mixed |
| SpreadsheetWorkbook | `spreadsheetworkbook` | unique (module, key). `workbookData` Mixed (opaque), `meta`, `version`, `createdBy`, `updatedBy` |
| Daybook/DaybookInflow | `daybookinflows` | V2: `clientName, eventDate, eventReference→Event, receivedDate (STRING YYYY-MM-DD, indexed), receivedIn CASH/ACCOUNT, accountName, amountReceived, gstAmount, tdsAmount, netAmountReceived (server-computed), note, createdBy (string)`. Legacy rows (`name, receivedBy, event_reference`) remain until the owner-approved cleanup |
| Daybook/DaybookOutflow | `daybookoutflows` | `vendorId→vendor, vendorName, vendorCode (snapshot), paidDate (STRING, indexed), paidFrom CASH/ACCOUNT, accountName, amountPaid, tdsAmount, gstAmount, actualAmountPaid (server-computed), note, createdBy` |
| Daybook/DaybookOpeningBalance | `daybookopeningbalances` | single doc (unique `singleton: "default"`): `asOfDate, balances[{source, amount}], updatedBy` |

| EverydayExpenses/Expense | `everydayexpense` | `userId, userName, departments[] (names snapshot), categoryId, categorySnapshot, gradeAtSubmit, expenseDate, addedDay, amount, units, dutyEndTime, companyProvided, priorApproval, note, bills[{key,name,size,contentType}], reimbursable, cappedBy, status SUBMITTED/REJECTED/REPAID, rejection, repayment, editableUntil`. Timestamps use `utils/clock.js` |
| EverydayExpenses/Category | `expensecategory` | rate card. Unique (group, name). No delete (`active:false`) |
| EverydayExpenses/Grade | `expensegrade` | `userId` unique, `grade`. No row = JUNIOR_STAFF |
| EverydayExpenses/Settings | `expensesetting` | single doc (`singleton:"default"`): `claimWindowDays, maxBillFiles, maxBillSizeMB, categoriesSeededAt` |
| EverydayExpenses/Audit | `everydayexpenseaudit` | **insert-only** (update and delete blocked in the model): `action, entity, entityId, actorId, actorName, at, before, after` |

| Hotel | `Hotel` (coll `hotels`) | `name, nameKey` (**unique**; trimmed, spaces collapsed, lower-case), `address, locationUrl, createdBy, updatedBy` |
| Hotel | `HotelContact` (coll `hotelcontacts`) | `hotelId, name, designation, phone, email` (phone or email required) |
| Hotel | `HotelDocument` (coll `hoteldocuments`) | one row per hotel-owned file: `hotelId, key` (unique), `name, size, contentType, kind DOCUMENT/TRANSCRIPT/AUDIO, uploadedBy, uploadedAt` |
| Hotel | `HotelMeeting` (coll `hotelmeetings`) | `hotelId, title, meetingAt, meetingType CLIENT/HOTEL (optional, no default), summary, transcript, files[]` (file `_id` = `fileId`) |
| Hotel | `HotelCalendarEntry` (coll `hotelcalendarentries`) | `hotelId, title, description, startAt, meetingType CLIENT/HOTEL (optional, no default)` |
| Hotel | `HotelNote` (coll `hotelnotes`) | `hotelId, text` (**no maxlength** on purpose). Deleted with the hotel |
| Hotel | `HotelLead` (coll `hotelleads`) | `hotelId, status Inprogress/Confirmed/Cancelled, assignedTo→user, startDate/endDate (STRING YYYY-MM-DD), estimatedBudget, converted, convertedAt, clientDetails, eventTypeDetails, notes` |

All Hotel models live in `Modals/Hotel/index.js` and carry `createdBy`, `updatedBy` (→ `user`) and timestamps.

The old `daybookaccountopenclosebalances` collection has no model any more. It is dropped by
the contract's §5 cleanup.

`ref` strings must match the **model name** exactly, including case (`'user'`, `'Event'`,
`'EventName'`, `'EventType'`, `'vendor'`, `'department'`, `'coordinator'`, `'venue'`,
`'subVenueLocation'`, `'RequestGroupBy'`). Raw `$lookup`s use **collection** names
(`events`, `eventnames`, `vendors`, `departments`, or `Model.collection.name`).

## 10. Dead or legacy code (don't build on it)
- `utils/sendEmail.js` requires `nodemailer`, which isn't installed. Requiring this file
  **crashes**. Nothing requires it.
- `utils/functions.js`: `sendLoginValidationSMS` and `saveTestReport` refer to undefined
  constants and a non-existent `/report` API. These are leftovers from an older "TNO /
  Govt of Karnataka" project, as are `utils/constants.js` and the email template text.
- `/api/assets` static serving and the local cron that clears `assets/*` act on a folder that
  doesn't exist.
- The `updateAdvance` fallback to `event.advances` refers to a field that isn't in the schema.

## 11. Frontend contract docs
`Routes/API_DOCS_INDEX.md` is the index. Per-module docs are `Routes/request/*.md`,
`Routes/daybook/DAYBOOK_V2_CONTRACT.md` (canonical; `Routes/daybook/legacy/` is superseded),
`Routes/EverydayExpenses/EVERYDAY_EXPENSES_CONTRACT.md`, `Routes/Hotel/HOTEL_CONTRACT.md`,
`Routes/ClientsBookings/*.md`, `Routes/ClientLead/FRONTEND_ESTIMATED_BUDGET.md`,
`Routes/MarketingTarget/FRONTEND.md` and `Routes/PersonalCalendar/FRONTEND.md`. There are
also the consolidated files `Routes/FRONTEND_ALL_APIS_FINAL.md` and
`Routes/FRONTEND_HANDOFF_ALL_APIS.md`, plus `PAYLOAD_EXAMPLES.md`.
**If you change a request or response shape, update the matching .md file.** All `*.md` files
are excluded from the Lambda package.

## 12. Known issues and risks (verified by reading the code, 2026-11-17)
Fix these only when asked. Don't "fix" them silently as part of an unrelated task.
1. **Secrets in source control:** `serverless.yml` contains a hard-coded fallback for
   `DB_URL` (MongoDB Atlas credentials) and `JWT_SECRET`. `.env` contains commented-out AWS
   keys. Rotate them, and use only `${env:...}` or SSM.
2. `POST /api/user/register-token` is public and accepts any `role`, including `ADMIN`.
3. Many write endpoints have no auth: bills (all), event-names, event-types, venue,
   sub-venue-location, coordinators, client-leads, counter (secret-protected). `GET /events`,
   `/events/minimal`, `/events/leaderboard` and `/vendor/all` are public.
4. Role checks call `jwt.decode` without verifying the token. This is safe only behind `isAuth`.
5. `STATUS.NOT_FOUND` is 204, so "not found" responses using it have no body.
6. Department create calls `${API_ROOT}counter` over HTTP, and `API_ROOT` isn't set, so
   create returns 500 unless it's configured. The counter is also not atomic.
7. `validations.validateEmailID` returns an object, so the Vendor email check
   (`if (!isEmailValid)`) never fails.
8. Vendor create/get assigns the user's `department.department` **array** to the single
   `vendor_belongs_to` ObjectId.
9. Request `search` targets fields that don't exist on the model.
10. Duplicate index warning: `BudgetReport.eventId` declares both `index:true` and
    `schema.index`.
11. Body limit is `2048mb` locally. HTTP API caps payloads at about 10 MB anyway.
12. `.serverless/` build artifacts (including `api.zip`) are committed.
13. `nodemon` isn't a dependency (`npm run dev`).
14. **The live JWT secret is the public placeholder** `your-temporary-secret-change-this-in-production`
    (verified on the 2026-11-17 deploy by hash). Anyone can forge a token for any role. Fix:
    set a long random `JWT_SECRET` in `.env` and redeploy. This logs out every user.
15. Line 2 of `.env` has a value with an unquoted space or format problem, so `source .env`
    prints `command not found`. Quote the value.
16. ~~Daybook V2 legacy data cleanup~~ **Done 2026-11-18** (see the change log). The backup is outside git at
    `~/Desktop/Projects/Dhruva/backups/daybook-legacy-2026-11-18/`.
17. Everyday Expenses is live (2026-11-18). The bills bucket `dashboard-dev-expense-bills-661296494264`
    has `DeletionPolicy: Retain`, so it survives stack removal. Its CORS allows all origins (`*`);
    narrow it to the app's domains once they're known.
18. ~~Old Daily Expenses removal~~ **Done 2026-11-18** (see the change log). The backup is outside git at
    `~/Desktop/Projects/Dhruva/backups/daily-expenses-legacy-2026-11-18/`.
19. **`Almost Booked`** is used by Employee Statistics, but the booking model's `eventConfirmation`
    enum only allows `Confirmed Event`, `InProgress` and `Cancelled`, so a booking saved with it
    fails validation. The bookings status filters and `totalsByStatus` don't know it either.
    Decide with the frontend before adding it.
20. **`bookedBy`** isn't a booking field. Employee Statistics credits `createdBy` until it exists.

## 13. Maintenance protocol (MANDATORY)

**Every agent or developer who changes this repo must, in the same change:**

1. **Before coding:** read the relevant §7 module entry, §8 (cutoff) and §12 (known issues).
   Open the actual route, controller and model files. Never trust memory or this file over
   the code. If they disagree, the code wins, and you fix this file.
2. **Adding a module:** create `Modals/<Name>/index.js`, `Controlers/<Name>/index.js` and
   `Routes/<Name>/index.js`. `require` and `app.use('/api/<kebab-path>', …)` it in `app.js`
   next to the others. Add `isAuth` unless the route is deliberately public. Add the role
   check in the controller. Apply the data cutoff to lists. Add a §7 entry and a §9 row.
3. **Changing routes, auth, roles, response shape, models, env vars, cutoff behaviour or
   deploy config:** update the matching section here **and** the frontend `.md` contract.
4. **Fixing a §12 item:** remove or strike it here and say so in the change log.
5. **Verify:** run the smoke check from §3. It must print `OK`. If you touched logic that
   can be exercised, run the server against a dev DB and hit the endpoint. There is no test
   suite, so say clearly what you did and didn't verify.
6. **Don't:** rename `Controlers`/`Modals`, rename the `transation_in` field, change enum
   string casing (`'Confirmed Event'`, `'InProgress'`, …), commit `.env` or secrets, or deploy
   (`sls deploy`) without explicit approval.
7. **Git workflow (owner's instruction, 2026-11-18):** commit and push **directly to `main`**.
   Don't create feature branches. Still commit and push only when asked, and scan the diff
   for secrets first.
8. **Log it:** add a dated row at the **top** of §14. Include the date (YYYY-MM-DD), the
   author or agent, the files touched, and what changed and why. One row per logical change.
   Also update the "Last verified" line below.

_Last verified against code: **2026-12-29** (smoke check OK; Hotels worked example + documentCount tested against a local throwaway MongoDB, 40 checks)._

## 14. Change log

Newest first. Use the format: `| date | who | files | summary |`

| Date | Who | Files | Summary |
|---|---|---|---|
| 2026-12-29 | Claude (agent) | `Controlers/Hotel` (`listHotels`), `Routes/Hotel/HOTEL_CONTRACT.md`, `AGENTS.md` | **Hotels contract re-issued with optional §10 `documentCount`**: everything else in it was already built (checked again). `GET /hotel/hotels` now adds `documentCount` per hotel = own `hoteldocuments` + every meeting file (two grouped aggregates, no per-hotel queries), `0` when none. Tests on a local MongoDB (the earlier scratch suites were wiped, so rebuilt): spec example 2 docs + 3 + 0 meeting files → 5, equals the documents endpoint for every hotel, follows file removal and document delete (17 checks); the contract's §6 worked example, lead totals, notes and `hotel-leads` sheet re-run (23 checks). **Deployed 2026-12-29** (a1ec8c3). Live, read-only as Owner: health 200; all 24 hotels carry a numeric `documentCount` and each equals its `GET /hotels/:id/documents` length (17 files in total, 0 mismatches). |
| 2026-12-02 | Claude (agent) | `Modals/Hotel` (`HotelNote`), `Controlers/Hotel`, `Routes/Hotel/index.js`, `Routes/Hotel/HOTEL_CONTRACT.md`, `AGENTS.md` | **Hotel notes** (HOTEL_NOTES_BACKEND.md), purely additive: collection `hotelnotes`; GET/POST `/hotel/hotels/:id/notes`, PUT/DELETE `/hotel/notes/:noteId`. Read MEMBER/VIEWER, add and edit any MEMBER, delete creator only. Text trimmed at the ends, blank → 400 "Write the note.", no length limit (Lambda's ~6 MB request cap is the real ceiling). Server-set `createdAt` = `updatedAt` on create; edit changes only text/updatedAt/updatedBy. Hotel delete removes its notes and is not blocked by them; `GET /hotel/hotels/:id` unchanged. Tests on a local MongoDB: all 12 worked-example rows plus edge cases (34 checks, incl. a 400 000-character and a 5 MB note); the 156 Hotels and 39 meeting-type checks still pass. **Deployed 2026-12-02** (23fe38b). Live, read-only: health 200; Owner reads a hotel's notes 200 `{notes:[]}`, Owner POST 403; Admin and a user without access 403; unknown hotel 404; no token 401; `GET /hotel/hotels/:id` has no notes. No note written live, so the large-body limit is not exercised there. |
| 2026-12-01 | Claude (agent) | `Modals/Hotel`, `utils/hotel.js`, `Controlers/Hotel`, `Routes/Hotel/HOTEL_CONTRACT.md`, `AGENTS.md` | **Hotels meeting type** (MEETING_TYPE_BACKEND.md): optional `meetingType` `CLIENT`/`HOTEL` on `hotelmeetings` and `hotelcalendarentries`, no default and no migration (old records read as `null`). Invalid value on POST/PUT → `400 "Choose client meeting or hotel meeting."`; PUT without it keeps the stored value. Returned by the meetings list, meeting read and calendar list. `GET /hotel/meetings?meetingType=` filters before paging and combines with the other filters. **Transition choice:** a POST with no type is still accepted (saved untyped) so old cached apps keep working while the backend ships first; tighten to required later. Tests on a local MongoDB: the spec's worked example and edge cases (39 checks), and the existing 156 Hotels checks still pass. **Deployed 2026-12-01** (f3bd86e). Live, read-only as Owner: health 200; meetings list 200 (1 existing untyped meeting, so `CLIENT`/`HOTEL` filters return 0, as intended); `meetingType=OTHER` 400; calendar 200; user without access 403. |
| 2026-12-01 | Claude (agent) | `Controlers/Hotel`, `Routes/Hotel/HOTEL_CONTRACT.md`, `AGENTS.md` | **Hotels spec, final version** (HOTEL_BACKEND (1).md, "matches the frontend as built"): meetings, calendar entries and leads now carry `hotel: {_id, id, name}`; files carry `_id` (= `fileId`); create/update return the saved record at the top level **and** under the old wrapper key (`hotel`, `contact`, `meeting`, `entry`, `lead`), so both shapes work. GET shapes unchanged. Already met before: lead list has every field, server-set `convertedAt`, an unchanged assignee who lost access is accepted on edit, kept meeting files keep `uploadedBy`, `GET /department/all` gives every department with `id`/`name`. The optional orphan-upload cleanup job (spec §9) is not built. Tests: 156 checks on a local MongoDB (140 + 16 new). **Deployed 2026-12-01**; see the live check below. |
| 2026-12-01 | Claude (agent) | `Controlers/SpreadsheetWorkbook` (`getClientLeadsExcel`), `AGENTS.md` | **Fixed `GET /client-leads/excel`** (401 without a token, 400 with one since it was added): Express 5's `req.query` is a getter that re-parses the URL, so the handler's `req.query.module = …` was lost. It now shadows `req.query` with an own property. Tested on a local MongoDB (6 checks: empty GET, PUT, query can't override the module, same data as `?module=client-leads`, stale-version 409, other modules still need auth). **Deployed 2026-12-01**; see the live check below. **Pattern to remember:** never assign to `req.query` in Express 5. |
| 2026-12-01 | Claude (agent) | AWS account (Service Quotas), `AGENTS.md` | Live check of every module's read endpoints (all 200 when called one at a time) and of the files bucket (settings, Lambda permissions per prefix, real presign → PUT → signed GET round trip; test object deleted). Found the account's Lambda concurrency limit is **10** (default 1000): more than 10 simultaneous requests get an instant 503. On the owner's go-ahead, requested an increase to 1000 (Service Quotas request `4af50d6a7cf748009c6baa6bf02a3936vLUWZD0M`, PENDING). Also found that `GET /client-leads/excel` is broken (the old Express 5 `req.query` assignment bug; `?module=client-leads` works); not fixed. |
| 2026-12-01 | Claude (agent) | `~/.aws/credentials` (local, not in git), deploy, `.serverless/*`, `AGENTS.md` | AWS quarantined the old deploy key (`AWSCompromisedKeyQuarantineV4` on IAM user `NEED`), so deploys failed with "Could not access the deployment bucket". The owner created a new key; it replaced the old one in the `dhruva-deploy` profile (backup `~/.aws/credentials.bak-2026-12-01`). Redeployed `main` (b6fc88a) to `dashboard-dev`: env unchanged, health 200, the Hotels read-only live checks pass again. The old key still has to be deleted in IAM and the quarantine policy removed. |
| 2026-12-01 | Claude (agent) | `Controlers/Hotel` (new), `Routes/Hotel` (new, + `HOTEL_CONTRACT.md`), `Modals/Hotel` (new: 6 models), `utils/hotel.js` (new), `utils/billStorage.js` (optional `expiresIn`), `Modals/User` (`hotelAccess`, `toJSON` drops `password`), `Controlers/User` (login `hotelAccess`; password-only `PATCH /:id`), `Controlers/SpreadsheetWorkbook` + model comment (`hotel-leads`), `app.js`, `serverless.yml` (IAM `hotels/*`), `Routes/API_DOCS_INDEX.md`, `AGENTS.md` | **Hotels section** (frontend spec HOTEL_BACKEND.md): access MEMBER/VIEWER/NONE from the DB, Admin grant/revoke, hotels (unique `nameKey`), contacts, documents, meetings, calendar, hotel leads with totals, S3 files in the existing private bucket under `hotels/`, `hotel-leads` spreadsheet module (members only). Admin password reset via `PATCH /user/:id {password}` confirmed and implemented (6+ chars, bcrypt 12); the password hash is no longer returned by any user response (previously `GET /user/:id` included it). Data cutoff not applied (documented in §8). Tested in-process on a local MongoDB with S3 stubbed: 140 checks, including all 13 worked-example rows and both lead-total cases. **Deployed 2026-12-01** (env unchanged, checked against the live function). Live, read-only: health 200; no token 401; Owner `/me` VIEWER, hotels/calendar/members 200, leads 403, `hotel-leads` sheet 403; Admin `/me` NONE, hotels 403, `/hotel/access` 200 (66 users, no password data); non-member DEPARTMENT 403; `GET /user/:id` has no hash; `hotels.nameKey_1` unique index exists; IAM has `hotels/*`. No hotel data written live, so presign/upload against the real bucket is not yet exercised. |
| 2026-11-21 | Claude (agent) | `Controlers/EmployeeStats` (new), `Routes/EmployeeStats` (new, + contract), `utils/employeeStats.js`, `utils/reviewerAccess.js`, `utils/bookingMoney.js`, `utils/bookingDates.js` (new), `Controlers/ClientsBookings`, `Modals/ClientsBookings` (3 indexes), `Controlers/EverydayExpenses`, `utils/everydayExpenses.js`, `app.js`, docs | **Employee Statistics** (frontend spec EMPLOYEE_STATS_BACKEND.md): 3 reviewer-only endpoints; the worked example and all edge cases reproduce exactly (68 checks); on a local copy of the live data the totals matched an independent DB calculation (186 bookings, ₹228,096,631.20 booked). **Bookings** (ADVANCE_CALENDAR + BOOKINGS_LIST_EVENT_DATE_SORT specs, optional parts): `sort=eventDate`, `primaryEventDate`, `advances[].state`, `advanceFrom`/`advanceTo`, `venueId`/`subVenueId` aliases (24 checks). Moved the booking money rules to `utils/bookingMoney.js` and the reviewer rule to `utils/reviewerAccess.js`. Old `main` and new code gave identical bookings responses on the live-data copy (15 checks, incl. all 203 single-booking reads) and on fixtures (17); the Everyday Expenses (114) and HR (51) suites still pass. The local data copy was deleted afterwards. CA bulk spec unchanged (already built). **Deployed 2026-11-21** (env unchanged). Live: 7 bookings fingerprints identical to the pre-change baseline (no bookings changed in between); employee-stats totals match an independent DB calculation (186 / 162 / ₹228,096,631.20); HR 200, non-HR DEPARTMENT 403, ADMIN 403, no token 401; `sort=eventDate`, advance states and `advanceFrom`/`advanceTo` respond correctly. |
| 2026-11-21 | Claude (agent) | `utils/everydayExpenses.js`, `Controlers/EverydayExpenses`, contract, `AGENTS.md` | **HR reviewer fix** (frontend spec HR_REVIEWER_ACCESS_BACKEND_FIX.md): the reviewer check only matched a department named exactly `HR`, but the live department is `HR DEPARTMENT`, so its 2 users (role DEPARTMENT) weren't reviewers. Added the shared `isExpenseReviewer()` (names `HR`/`HR DEPARTMENT`, trimmed, spaces collapsed, case-insensitive; ADMIN never) and used it in `loadExpenseUser`, the only place the flag is computed. Tested on a local MongoDB with a copy of the real department record: all 10 spec checks (51 assertions, including inactive-department and name variants), and the full 114-check regression passes. **Deployed 2026-11-21** (env unchanged). Live, read-only: the real HR DEPARTMENT user gets `/me` isReviewer true and 200 on overview/people/categories; a non-HR DEPARTMENT user gets false and 403 on overview/people; CA is unchanged. That first live `/categories` call inserted the 14 seed categories (designed first-use seed). |
| 2026-11-18 | Claude (agent) | live DB, `Controlers/SpreadsheetWorkbook`, `Routes/SpreadsheetWorkbook`, `Modals/SpreadsheetWorkbook`, contract, `AGENTS.md` | Ran Everyday Expenses contract §9 on the owner's go-ahead. Looked first: 6 `daily-expenses` workbooks, and no older Expenses collection (every `/expense/i` collection belongs to the new module). Backed up with mongoexport (6 rows), deleted the 6 rows (abort guard on the count), and verified that budget-report (28), client-leads (1) and the new collections are untouched. Removed `daily-expenses` from `ALLOWED_MODULES`/`DATE_KEY_MODULES` (GET/PUT/DELETE now return 400, checked against the controller). **Deployed 2026-11-18** (env hashes unchanged). Live: `daily-expenses` GET → 400 Unsupported module; budget-report list still 28; health 200. |
| 2026-11-18 | Claude (agent) | `Controlers/EverydayExpenses` (new), `Routes/EverydayExpenses` (new, + contract), `Modals/EverydayExpenses/*` (new), `utils/everydayExpenses.js`, `utils/billStorage.js`, `utils/clock.js` (new), `app.js`, `serverless.yml` (S3 bucket, IAM, env), `package.json` (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`), `Routes/API_DOCS_INDEX.md`, `AGENTS.md` | Implemented the Everyday Expenses contract: reviewer rules (from the DB; ADMIN 403), the rules engine with a snapshot on each entry, the IST lock with `409 LOCKED`, S3 presigned bills with prefix and HeadObject checks, per-id reject/repay, 14 seed categories, the indexes and an insert-only audit log. Tested in-process on a local MongoDB with S3 stubbed and the clock pinned: 114 checks, including all 20 worked examples. Presigned PUT verified offline to sign content-type and content-length. **Deployed 2026-11-18** (same URL, env hashes unchanged); this created bucket `dashboard-dev-expense-bills-661296494264`. Bucket check: public access fully blocked, AES256, TLS-only policy, owner-enforced ACLs. Live check: no token or unknown user → 401; `/me` 200 (this created the default settings doc); presign → PUT with the wrong Content-Type is refused with 403, the correct PUT returns 200; signed GET bytes match; unsigned GET 403; the test object was deleted (bucket empty). Seed categories are inserted on the first `/categories` call. **Contract §9 (old Daily Expenses removal) not run.** |
| 2026-11-18 | Claude (agent) | `Controlers/request` (`bulkUpdateCaCheck`), `Routes/request/index.js`, `Routes/request/REQUESTS_FRONTEND.md`, `AGENTS.md` | Added `PATCH /request/ca-check/bulk` for the CA bulk approve/reject screen (frontend spec CA_BULK_APPROVE_BACKEND.md). It mirrors the per-row CA `ca_approved` update, changes only PENDING requests, caps ids at 200 and returns a per-id result. Tested on a local MongoDB (16 checks, including field-for-field parity with the per-row PATCH). **Deployed 2026-11-18** to `dashboard-dev` with the `dhruva-deploy` profile (same URL; env hashes unchanged). Live: no token → 401, OWNER → 401, CA with empty ids → 400. |
| 2026-11-18 | Claude (agent) | `AGENTS.md`, git | Fast-forwarded `main` to the three feature-branch commits (8182030, 6a1bf99, e4139ad) and pushed. Added the §13 rule: commit and push directly to `main`. |
| 2026-11-18 | Claude (agent) | `serverless.yml`, `~/.aws/credentials` (local, not in git), live DB, `Routes/daybook/DAYBOOK_V2_CONTRACT.md`, `AGENTS.md` | Added the AWS profile `dhruva-deploy` (the key for the `dashboard-dev` account) and set `provider.profile: dhruva-deploy`. The `[default]` profile is unchanged, and a backup of the credentials file is at `~/.aws/credentials.bak-2026-11-18`. Verified with `serverless info` (same stack and URL). **Ran the Daybook §5 cleanup on the owner's go-ahead:** backed up with mongoexport, then deleted 3 legacy `daybookinflows` (filtered on `clientName` missing), dropped `daybookaccountopenclosebalances` (2 rows) and deleted 5 `spreadsheetworkbooks` `daybook-*` rows. Verified afterwards that events, vendors, requests and the other workbook modules were untouched. |
| 2026-11-18 | Claude (agent) | `Controlers/daybook`, `Routes/daybook`, `utils/daybook.js` (new), `Modals/Daybook/DaybookInflow` (reshaped), `Modals/Daybook/DaybookOutflow` (new), `Modals/Daybook/DaybookOpeningBalance` (new), `Modals/Daybook/DaybookAccountsOpenCloseBalance` (deleted), `Routes/daybook/DAYBOOK_V2_CONTRACT.md` (new), `Routes/daybook/legacy/*` (moved + banner), `Routes/API_DOCS_INDEX.md`, `Routes/FRONTEND_*.md`, `AGENTS.md` | Implemented the Daybook V2 contract: a manual inflow/outflow ledger with server-computed net/actual amounts, a single opening balance, and day-wise balances computed on read. Removed the merging of requests and booking advances, `includeEventAdvances`, and the open-close-balance routes. The cutoff is not applied to the daybook. Tested on a local MongoDB with 366 checks (300 randomized cases match the contract reference algorithm, plus HTTP validation, auth, 409, carry-forward, edit, delete and legacy rows) — all pass. **Deployed 2026-11-18** to `dashboard-dev` (same URL; DB_URL/JWT_SECRET hash-checked unchanged). Live check: health 200, `/daybook` without a token 401, opening-balance GET 200 `{asOfDate:null}`, the V2 response shape is returned, and the old open-close route returns 404. **Legacy data cleanup (contract §5) not run.** |
| 2026-11-17 | Claude (agent) | deploy, `AGENTS.md`, `.serverless/*` | Deployed the current working tree to stage `dev` (stack `dashboard-dev`, ap-south-1). Base URL `https://gbgmfpqxbi.execute-api.ap-south-1.amazonaws.com/api/`. DB_URL and JWT_SECRET are unchanged from the previous deploy (hash-checked). Verified `/api/health` returns 200, `/api/events/minimal` returns 200 with 203 events (DB connected), and `/api/settings/data-cutoff` without a token returns 401. Added deploy docs and §12 items 14–15. |
| 2026-11-17 | Claude (agent) | `AGENTS.md`, `CLAUDE.md` | Created AGENTS.md from a full read of routes, controllers, models, utils, auth and deploy config. Added CLAUDE.md, which imports this file so Claude Code loads it automatically. At this point the working tree had uncommitted changes adding MarketingTarget, PersonalCalendar, Settings (data cutoff), SpreadsheetWorkbook and RequestGroupBy, plus `utils/dataCutoff.js`. No code changes. |
