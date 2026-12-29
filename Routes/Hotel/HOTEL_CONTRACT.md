# Hotels section — Backend Contract

**Status:** final, matches the frontend as built (2026-12-01). Backend implemented and deployed to dev 2026-12-01; see section 10 · **Frontend:** `src/Dashboard/Hotels/`, `src/Dashboard/Admin/`
**Auth:** `Authorization: <jwt>` on every call (raw token, as elsewhere). All paths are relative to the API root.
**Date-times** are ISO strings in UTC; the app shows India time (IST). **Date-only** fields are `YYYY-MM-DD` strings.

This is a new, self-contained feature. It does not change bookings, venues, Track Leads or the personal calendar.

---

## 1. Who can do what

Add to the user document: `hotelAccess: boolean` (default `false`).

Derive one value per request, **from the database, not only from the token**, so a change takes effect without a new login:

| `access` | Condition |
|---|---|
| `VIEWER` | role is `OWNER` |
| `MEMBER` | `hotelAccess === true` and role is not `ADMIN` or `OWNER` |
| `NONE` | everyone else, including `ADMIN` |

| Endpoint group | MEMBER | VIEWER | ADMIN | others |
|---|:-:|:-:|:-:|:-:|
| Read hotels, contacts, documents, meetings, calendar | yes | yes | 403 | 403 |
| Write hotels, contacts, documents, meetings, calendar | yes (rules in section 3) | 403 | 403 | 403 |
| Hotel leads, leads spreadsheet (read and write) | yes | 403 | 403 | 403 |
| `hotel/access` (grant and revoke) | 403 | 403 | yes | 403 |
| `hotel/me` | yes | yes | yes | yes |

"Creator" below means `createdBy` equals the caller's user id. Never decide anything from an e-mail address.

## 2. Access endpoints

**Login:** `POST /user/login` also returns `data.hotelAccess` = `"MEMBER" | "VIEWER" | "NONE"`.

`GET /hotel/me` → `{ "access": "MEMBER", "userId": "…" }`

`GET /hotel/access` (ADMIN) → every user:
```json
{ "users": [ { "userId": "…", "name": "Asha Rao", "email": "…", "role": "DEPARTMENT",
              "departments": ["MARKETING"], "hotelAccess": true } ] }
```

`PUT /hotel/access` (ADMIN) — body `{ "userIds": ["…","…"], "access": true }` → `{ "updated": 2 }`.
`400` if any id belongs to an `ADMIN` or `OWNER` user (change nothing in that case).

`GET /hotel/members` (MEMBER, VIEWER) → `{ "members": [ { "userId": "…", "name": "Asha Rao" } ] }` — users with `hotelAccess: true`, A–Z. Used to assign leads.

**Password reset (existing endpoint, please confirm):** the Admin screen sends `PATCH /user/:id` with only `{ "password": "…" }` (minimum 6 characters). Please confirm that a password-only body is accepted, that the password is hashed exactly as on user creation, and that only `ADMIN` may set another user's password. Never return the password or hash in any response.

## 3. Data and rules

Every record also stores `createdBy`, `createdAt`, `updatedBy`, `updatedAt` (set by the server). Responses populate `createdBy` as `{ "userId", "name" }`.

### 3.1 `hotels`
| Field | Type | Rules |
|---|---|---|
| `name` | string | required, 2–120 |
| `nameKey` | string | server only: `name` trimmed, repeated spaces collapsed, lower-cased. **Unique index** |
| `address` | string | required, ≤ 500 |
| `locationUrl` | string | optional; must start with `http://` or `https://` |

Duplicate `nameKey` on create or edit → `409 { "code": "DUPLICATE", "message": "A hotel with this name already exists." }`.
`"Grand Palace"`, `"grand  palace "` and `"GRAND PALACE"` are the same hotel.

Edit: any MEMBER. Delete: creator only, **and** only when no meeting, calendar entry or lead refers to it, else `409 { "code": "IN_USE", "message": "…" }`. Deleting a hotel removes its contacts and own documents.

### 3.2 `hotelcontacts`
`hotelId`, `name` (required), `designation`, `phone`, `email` — at least one of `phone` / `email`. Edit: any MEMBER. Delete: creator.

### 3.3 Files (used by documents and meetings)
`{ "fileId", "key", "name", "size", "contentType", "kind": "DOCUMENT"|"TRANSCRIPT"|"AUDIO", "uploadedBy": {userId,name}, "uploadedAt" }`.
`uploadedBy` and `uploadedAt` are set by the server.

### 3.4 Documents
`GET /hotel/hotels/:id/documents` returns the hotel's own documents **and** every file of its meetings:
```json
{ "documents": [ { "fileId": "…", "name": "tariff.pdf", "…": "…", "source": "HOTEL" },
                 { "fileId": "…", "name": "call.m4a", "…": "…", "source": "MEETING",
                   "meetingId": "…", "meetingTitle": "Rate discussion" } ] }
```
Delete: only the user who uploaded the file. A meeting file is removed through the meeting.

### 3.5 `hotelmeetings`
| Field | Rules |
|---|---|
| `hotelId` | required |
| `title` | required, ≤ 150 ("what meeting") |
| `meetingAt` | required, ISO date-time |
| `meetingType` | `CLIENT` (Client meeting) or `HOTEL` (Hotel meeting). See "Meeting type" in §10 |
| `summary` | optional text, ≤ 10 000 |
| `transcript` | optional text, ≤ 200 000 |
| `files` | up to 10 |

Edit: any MEMBER. **Delete: creator only** (`403` otherwise, including the Owner).
On edit, a member may add files but may remove only files they uploaded themselves (`403`). No transcription or summarising is done anywhere.

### 3.6 `hotelcalendarentries`
`hotelId` (required), `title` (required, ≤ 150), `description` (optional, ≤ 500), `startAt` (required),
`meetingType` (`CLIENT` / `HOTEL`, see "Meeting type" in §10).
**Edit and delete: creator only** (`403`). Everyone with `MEMBER` or `VIEWER` sees all entries.

### 3.7 `hotelleads` (mirrors `client-leads`)
| Field | Rules |
|---|---|
| `hotelId` | required |
| `status` | required: `Inprogress`, `Confirmed`, `Cancelled` |
| `assignedTo` | optional user id of a hotel member. **On edit, accept the lead's current assignee unchanged even if that person has since lost access**; reject only a *new* non-member |
| `startDate`, `endDate` | optional `YYYY-MM-DD`; if both, `endDate >= startDate` |
| `estimatedBudget` | required number ≥ 0 |
| `converted` | boolean, default `false` |
| `convertedAt` | ISO or `null`; **set by the server** when `converted` becomes true, cleared when false (the app never sends it) |
| `clientDetails`, `eventTypeDetails` | required text |
| `notes` | optional text |

Any MEMBER may add, edit and delete.

**Totals** returned with the list, over the filtered leads:
```
totalConvertedBudget = sum(estimatedBudget) where converted
totalEstimatedBudget = sum(estimatedBudget) where not converted
estimatedLeadsCount / convertedLeadsCount = the matching counts
```
Conversion is independent of `status`. Date filters apply to `startDate`; a date filter excludes leads without a `startDate`.

## 4. Endpoints

| Method and path | Notes |
|---|---|
| `GET /hotel/hotels` | `?search=` on name or address; sorted by name; each with `contactCount`, `meetingCount` |
| `POST /hotel/hotels` · `PUT /hotel/hotels/:id` · `DELETE /hotel/hotels/:id` | |
| `GET /hotel/hotels/:id` | hotel with its `contacts` |
| `POST /hotel/hotels/:id/contacts` · `PUT` / `DELETE /hotel/contacts/:contactId` | |
| `GET /hotel/hotels/:id/documents` | section 3.4 |
| `POST /hotel/hotels/:id/documents` | body `{ "files": [ {key,name,size,contentType,kind} ] }` |
| `DELETE /hotel/documents/:fileId` | uploader only |
| `GET /hotel/meetings` | `?hotelId=&from=&to=&search=&page=&limit=`; newest first; `{ items, totalItems }` |
| `GET /hotel/meetings/:id` · `POST /hotel/meetings` · `PUT` / `DELETE /hotel/meetings/:id` | `PUT` sends the full `files` array to keep |
| `GET /hotel/calendar` | `?from=&to=` (date-only, IST days, inclusive) and optional `hotelId` |
| `POST /hotel/calendar` · `PUT` / `DELETE /hotel/calendar/:id` | |
| `GET /hotel/leads` | `?status=&assignedTo=&hotelId=&month=YYYY-MM&startDate=&endDate=`; `{ data, summary }`. An explicit range wins over `month` |
| `POST /hotel/leads` · `PUT` / `DELETE /hotel/leads/:id` | the app sends `assignedTo` as a user id or `null` |
| `POST /hotel/uploads/presign` · `GET /hotel/uploads/url?key=` | section 5 |

**Response shapes.** Every record has `_id`. Meetings, calendar entries and leads also carry `hotel: { "_id", "name" }`.

| Request | Response |
|---|---|
| `GET /hotel/hotels` | `{ "hotels": [] }` |
| `GET /hotel/hotels/:id` | `{ "hotel": { …, "contacts": [] } }` |
| `GET …/documents` | `{ "documents": [] }` |
| `GET /hotel/meetings` | `{ "items": [], "totalItems": 0 }` |
| `GET /hotel/meetings/:id` | `{ "meeting": {} }` |
| `GET /hotel/calendar` | `{ "entries": [] }` |
| `GET /hotel/leads` | `{ "data": [], "summary": {} }` — every field of each lead, plus `hotelId`, `hotel` and `assignedTo` as `{ "userId", "name" }` |
| create / update | `200` or `201` with the saved record |

Errors: `400 { message }`, `401`, `403 { message }`, `404`, `409 { code, message }`. The app shows `message` to the user.

**Spreadsheet page:** reuse `GET/PUT /spreadsheet-workbooks` and add module `hotel-leads` (key `default`) to the allow-list. For that module only `MEMBER` may read or write. Same version/`409` behaviour as `client-leads`.

## 5. Files (private S3 bucket, direct upload)

`POST /hotel/uploads/presign` (MEMBER) — body `{ "fileName", "contentType", "size", "kind" }` →
`{ "uploadUrl", "key": "hotels/<userId>/<yyyy-mm>/<uuid>-<fileName>", "expiresIn": 900 }`.
The browser then `PUT`s the file to `uploadUrl` with the same `Content-Type` and **no Authorization header**.

| kind | Types | Max size |
|---|---|---|
| `DOCUMENT` | pdf, doc, docx, xls, xlsx, ppt, pptx, csv, txt, jpg, jpeg, png, webp | 20 MB |
| `TRANSCRIPT` | txt, pdf, doc, docx, vtt, srt | 20 MB |
| `AUDIO` | mp3, m4a, wav, aac, ogg | 200 MB |

When saving a record, every new `key` must start with the caller's own prefix `hotels/<userId>/` and exist in S3 with the stated size, else `400`.
`GET /hotel/uploads/url?key=` → `{ "url", "expiresIn": 300 }` for `MEMBER` or `VIEWER`, only for a key that belongs to a hotel record.
Delete the S3 object when its record is deleted.
**Bucket:** block all public access, default encryption, CORS allowing `PUT` and `GET` with `Content-Type` from the dashboard's origins.

**Existing files on edit.** `PUT /hotel/meetings/:id` sends kept files with their `fileId` and new files without one. Keep the stored `uploadedBy` / `uploadedAt` for kept files.

## 6. Worked example (use as the acceptance test)

Users: **Asha** (DEPARTMENT, `hotelAccess` true), **Ravi** (DEPARTMENT, true), **Owner** (OWNER), **Admin** (ADMIN), **Neha** (DEPARTMENT, false).

| # | Action | Result |
|---|---|---|
| 1 | Admin `PUT /hotel/access` with Asha and Ravi, `true` | `{ "updated": 2 }` |
| 2 | Admin `PUT /hotel/access` including the Owner | `400`, nothing changes |
| 3 | Neha `GET /hotel/hotels` | `403` |
| 4 | Asha adds hotel "Grand Palace" | `201` |
| 5 | Ravi adds "grand  palace " | `409 DUPLICATE` |
| 6 | Owner adds any hotel | `403` |
| 7 | Asha logs a meeting for Grand Palace; Ravi edits its summary | `200` |
| 8 | Ravi deletes that meeting | `403` |
| 9 | Ravi removes the audio file Asha attached | `403` |
| 10 | Ravi edits or deletes Asha's calendar entry | `403` |
| 11 | Asha deletes Grand Palace while the meeting exists | `409 IN_USE` |
| 12 | Owner `GET /hotel/calendar` | `200`, sees all entries |
| 13 | Owner `GET /hotel/leads` | `403` |

**Lead totals.** Four leads:

| Lead | budget | converted | startDate |
|---|---:|---|---|
| L1 | 500000 | false | 2027-01-10 |
| L2 | 250000 | true | 2027-01-22 |
| L3 | 100000 | false | 2027-02-05 |
| L4 | 75000 | false | (none) |

- No filter: estimated **675000** (3 leads), converted **250000** (1 lead).
- `month=2027-01`: estimated **500000** (1), converted **250000** (1).

## 7. Checklist
- [x] `hotelAccess` on users; `hotel/me`, `hotel/access`, `hotel/members`; login returns `hotelAccess`
- [x] Unique index on `hotels.nameKey`
- [x] Creator-only rules enforced on the server (sections 3.1–3.6)
- [x] S3 bucket, presign, key and size checks, CORS
- [x] `hotel-leads` spreadsheet module, members only
- [x] Password-only `PATCH /user/:id` confirmed
- [x] `GET /department/all` returns every department with its `id` and `name` (the Admin Departments page now uses it)
- [x] The worked example passes

## 8. If you built from an earlier copy, re-check these
1. **Response shapes** (table in section 4): the exact wrapper keys, `_id` on every record, `hotel: { _id, name }` next to `hotelId`, and `createdBy` / `uploadedBy` as `{ userId, name }`. The app shows empty lists or hides buttons if these differ.
2. `convertedAt` is set by the server; the app never sends it.
3. There is no `GET /hotel/leads/:id` call; the list must carry every field of each lead.
4. Lead `assignedTo` on edit (section 3.7).
5. Existing files keep their `uploadedBy` on meeting edit (section 5).

## 9. Optional: unused uploads (not built)
If someone uploads a file and then cancels the form, the object stays in S3 with no record pointing at it. A scheduled job that deletes `hotels/` objects older than 24 hours and referenced by no record would clean these up. The app works without it.

---

## 10. Backend implementation notes (what the API actually returns)

Code: `Routes/Hotel/index.js` → `Controlers/Hotel/index.js`, models `Modals/Hotel/index.js`, rules `utils/hotel.js`.
Base path: **`/api/hotel`**.

### Access
- Every `/hotel/*` route needs the JWT. The caller's `role` and `hotelAccess` are read from the DB on
  every request (`utils/hotel.js` `hotelAccessOf`), so a grant or revoke takes effect on the next call.
  Inactive or archived users get `401`.
- `GET /hotel/access` lists every non-archived user and also returns `isActive`.
- `PUT /hotel/access` → `{ updated }` = number of users set (also counts users who already had that value).
  `400` (nothing changed) for: an ADMIN/OWNER id (the response also has `userIds` of those users), an unknown
  id, an empty list, more than 500 ids, or `access` that isn't a boolean.
- `GET /hotel/members` — active, non-archived users whose access is `MEMBER`, sorted by name.
- **Password reset confirmed:** `PATCH /user/:id` accepts a body with only `{ "password" }`. 6–128 characters
  (else `422 { message, field: "password" }`), hashed with bcrypt cost 12 exactly like user creation, ADMIN only
  (others get `401`, the user module's existing role-failure code). The password hash is no longer returned by
  any user response (removed in the User model's `toJSON`).

### Response shapes
Every record has `id` and `_id` (same string), `createdBy` / `updatedBy` as `{ userId, name }`, `createdAt`, `updatedAt`.
Meetings, calendar entries and leads also have `hotel: { _id, id, name }` next to `hotelId` (and `hotelName`).

**Create / update** (hotels, contacts, meetings, calendar entries, leads) answer `201`/`200` with **the saved record
itself**, and the same record again under its wrapper key, e.g. `{ _id, name, …, hotel: { _id, name, … } }` for a
hotel or `{ _id, title, hotel: {…}, …, meeting: { … } }` for a meeting. Read either `res.data` or `res.data.meeting`.
GET responses use only the wrapper (table below).

| Call | Response |
|---|---|
| `GET /hotel/hotels` | `{ hotels: [ { id, name, address, locationUrl, contactCount, meetingCount, documentCount, … } ] }`. `documentCount` (built 2026-12-29) = own documents + every meeting file, always equal to the length of `GET /hotel/hotels/:id/documents`; `0` when none |
| `GET /hotel/hotels/:id` | `{ hotel: { …, contacts: [contact] } }` |
| `POST` / `PUT /hotel/hotels[/:id]` | saved hotel + `hotel` (`201` on create) |
| contacts `POST` / `PUT` | saved contact `{ id, hotelId, name, designation, phone, email, … }` + `contact` |
| `GET /hotel/hotels/:id/documents` | `{ documents: [file + source (+ meetingId, meetingTitle, meetingAt)] }` |
| `POST /hotel/hotels/:id/documents` | `201 { documents: [file + source:"HOTEL"] }` |
| `GET /hotel/meetings` | `{ items, totalItems, page, limit }` — items **without `transcript`** (it can be 200 000 characters); each has `hasTranscript` |
| `GET /hotel/meetings/:id` | `{ meeting: { id, hotelId, hotel, title, meetingAt, meetingType, summary, transcript, hasTranscript, files[] } }` |
| `POST` / `PUT /hotel/meetings[/:id]` | saved meeting + `meeting` |
| `GET /hotel/calendar` | `{ entries: [ { id, hotelId, hotel, title, description, startAt, meetingType, … } ] }` sorted by `startAt` |
| calendar `POST` / `PUT` | saved entry + `entry` |
| `GET /hotel/leads` | `{ data: [lead], summary: { totalEstimatedBudget, totalConvertedBudget, estimatedLeadsCount, convertedLeadsCount } }`, newest first. Each lead has every field: `{ id, _id, hotelId, hotel, status, assignedTo: {userId,name}|null, startDate, endDate, estimatedBudget, converted, convertedAt, clientDetails, eventTypeDetails, notes, createdBy, updatedBy, createdAt, updatedAt }` |
| leads `POST`, `PUT` | saved lead + `lead` |
| `GET /hotel/leads/:id` | `{ lead }` (exists, the app doesn't use it) |
| any `DELETE` | `{ message, id }` (documents: `{ message, fileId }`) |

A file is `{ _id, fileId, key, name, size, contentType, kind, uploadedBy: {userId,name}, uploadedAt }` (`_id` = `fileId`).

### Rules worth knowing
- **PUT is a partial update** for hotels, contacts, meetings, calendar entries and leads: fields left out keep
  their value; the merged record is validated as on create.
- Meetings `PUT`: `files`, when sent, is the full list to keep. Existing files are matched by `fileId` (or `key`),
  and their stored metadata is kept (client values are ignored). Removing someone else's file → `403`. If the
  meeting changed between read and write → `409 { code: "CONFLICT" }`. Omit `files` to leave them alone.
- `DELETE /hotel/documents/:fileId` on a meeting file → `400` ("remove it by editing the meeting").
- Hotel delete `409 IN_USE` message names what is still attached, e.g. "…because it has 2 meetings, 1 lead."
- Hotel names are stored trimmed with repeated spaces collapsed ("The  Taj" → "The Taj").
- Lengths: contact name/designation ≤ 120, phone ≤ 30, e-mail ≤ 200 (format checked, stored lower-case);
  location link ≤ 2000; lead `clientDetails`/`eventTypeDetails` ≤ 5000, `notes` ≤ 10 000.
- Lead `assignedTo` must be a current hotel member when it is set or **changed** (`400` otherwise). Sending the
  lead's current assignee unchanged is accepted even if they have since lost access. `null` or `""` clears it.
  A `convertedAt` sent by the client is ignored. `estimatedBudget` may be a number or a numeric string. `convertedAt` keeps its first value while the
  lead stays converted.
- `GET /hotel/meetings` `from`/`to`: `YYYY-MM-DD` (IST days, inclusive) or an ISO date-time. `limit` default 20, max 100.
  `search` matches title and summary. `meetingType=CLIENT|HOTEL` filters before paging (`totalItems` counts only
  matches); any other value → `400`. All filters combine.
- `GET /hotel/calendar`: `from`/`to` are optional; without them every entry is returned (max 5000).
- `GET /hotel/leads` `month` / `startDate` / `endDate` compare against the lead's `startDate`; `startDate` alone or
  `endDate` alone is an open range.
- `GET /department/all` (Admin Departments page): already returns every active, non-archived department as
  `{ success, departments: [{ id, department_id, name, is_active, is_archived, … }] }`, sorted by name (on
  2026-12-01 that is all 42; none are inactive or archived).
- **Data cutoff (`utils/dataCutoff.js`) does not apply** to Hotels: it is a new section, and the worked example
  requires leads without a `startDate` to count.

### Notes (HOTEL_NOTES_BACKEND.md, 2026-12-02)
- Collection `hotelnotes`: `hotelId`, `text`, `createdBy`, `updatedBy`, `createdAt`, `updatedAt`. Not part of
  `GET /hotel/hotels/:id` (unchanged).
- `GET /hotel/hotels/:id/notes` (MEMBER, VIEWER) → `{ notes: [ … ] }`, oldest first.
- `POST /hotel/hotels/:id/notes { text }` (MEMBER) → `201 { note }`. `PUT /hotel/notes/:noteId { text }` (**any** MEMBER)
  → `200 { note }`. `DELETE /hotel/notes/:noteId` (**creator only**, also against the Owner:
  `403 "Only the person who wrote this note can delete it."`) → `200 { message, id }`. Unknown hotel/note → `404`.
- Note: `{ _id, id, hotelId, text, createdAt, createdBy: { userId, name }, updatedAt, updatedBy: { userId, name } }`.
  `createdAt` and `updatedAt` are the same instant on create; `createdAt`, `createdBy` and `hotelId` in a body are ignored.
- `text`: trimmed at both ends only (line breaks and inner spaces kept), stored as plain text; blank, missing or not a
  string → `400 { "message": "Write the note." }`. **No length limit** in the schema or validation. The request
  limit is what AWS allows: about 6 MB per request on Lambda (10 MB on HTTP API), so notes up to roughly 5–6 MB.
- Hotel delete also deletes its notes; notes never cause `409 IN_USE`.

### Meeting type (MEETING_TYPE_BACKEND.md, 2026-12-01)
- `meetingType` on meetings and calendar entries: `"CLIENT"` or `"HOTEL"`. Every read returns it; it is `null`
  for records saved before the field existed. Those are never auto-filled (no schema default, no migration) and
  read, edit, delete and file handling work as before.
- `POST`: `meetingType` must be `CLIENT` or `HOTEL` → else `400 { "message": "Choose client meeting or hotel meeting." }`.
  **Transition:** a `POST` with no `meetingType` (missing or `null`) is still accepted and saved with no type, so
  an old cached copy of the app keeps working for this release. Make it required on `POST` once the new app is out.
- `PUT`: if `meetingType` is sent it must be `CLIENT` or `HOTEL` (same `400`); not sent (or `null`) keeps the stored
  value. It cannot be cleared back to "no type".
- Permissions unchanged: any member edits a meeting; only the creator edits a calendar entry.
- `GET /hotel/meetings?meetingType=` without a value (or omitted) returns all meetings, including untyped ones.

### Files
- Stored in the existing private bucket (`BILLS_BUCKET`, public access blocked, AES256, TLS-only, CORS `PUT`/`GET`
  with `Content-Type`) under `hotels/<userId>/<yyyy-mm IST>/<uuid>-<safe file name>`.
- Presign checks the extension against `kind` (section 5 table), the size limit, and the Content-Type against
  the extension (e.g. `.m4a` → `audio/mp4`, `audio/x-m4a`, `audio/m4a`, `audio/aac`; full list in
  `utils/hotel.js`). `application/octet-stream` is accepted for any allowed extension. The upload URL signs
  `Content-Type` and `Content-Length`, so the browser must send the same type and the exact file.
- On save each new file must: use the caller's prefix, keep the same extension as the uploaded key, not already
  be attached to any hotel record, and exist in S3 with the same size and Content-Type. Else `400`
  (`503` if storage isn't configured).
- `GET /hotel/uploads/url` → `404` for a key not attached to any hotel document or meeting.
- S3 objects are deleted when their document, meeting file, meeting or hotel is deleted.
- Up to 20 files per `POST /hotel/hotels/:id/documents` call; up to 10 files per meeting.

### Spreadsheet
`module=hotel-leads` on `/spreadsheet-workbooks`: GET/PUT/DELETE (and `list=1`) for hotel `MEMBER`s only (`403` for
Owner, Admin and users without access; `401` without a token). Key is always `default`; any other key → `400`.
Versioning and `409` are the same as `client-leads`.
