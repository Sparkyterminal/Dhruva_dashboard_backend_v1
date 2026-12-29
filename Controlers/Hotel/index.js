/**
 * Hotels section. Contract: Routes/Hotel/HOTEL_CONTRACT.md
 *
 * Access (contract §1) is enforced here, never in the frontend. loadHotelUser reads the caller's
 * role and hotelAccess FROM THE DB (utils/hotel.js), so a grant/revoke works without a new login:
 *   - MEMBER: read + write (creator-only rules below)
 *   - VIEWER (OWNER): read hotels, contacts, documents, meetings, calendar; no leads
 *   - NONE (incl. ADMIN): 403, except /me, and /access for ADMIN
 * "Creator" = createdBy equals the caller's user id. Files: utils/billStorage.js, prefix hotels/.
 */
const crypto = require('crypto');
const mongoose = require('mongoose');
const STATUS = require('../../utils/statusCodes');
const MESSAGE = require('../../utils/messages');
const clock = require('../../utils/clock');
const billStorage = require('../../utils/billStorage');
const H = require('../../utils/hotel');
const { istYmd, isValidYmd, istDayRange } = require('../../utils/bookingDates');
const { displayName } = require('../../utils/reviewerAccess');
const User = require('../../Modals/User');
const Department = require('../../Modals/Department');
const {
  Hotel,
  HotelContact,
  HotelDocument,
  HotelMeeting,
  HotelCalendarEntry,
  HotelLead,
  HotelNote,
} = require('../../Modals/Hotel');

const QUERY_MAX_MS = 20000;
const MAX_MEETING_FILES = 10;
const MAX_DOCUMENTS_PER_CALL = 20;
const MAX_ACCESS_IDS = 500;
const LEAD_STATUSES = ['Inprogress', 'Confirmed', 'Cancelled'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const isObjectId = (id) =>
  typeof id === 'string' && mongoose.Types.ObjectId.isValid(id) && String(new mongoose.Types.ObjectId(id)) === id;

function serverError(res, where, error) {
  console.error(`hotel.${where}:`, error);
  return res.status(STATUS.INTERNAL_SERVER_ERROR).json({ message: MESSAGE.internalServerError, error: error.message });
}

const bad = (res, message, extra = {}) => res.status(STATUS.BAD_REQUEST).json({ message, ...extra });
const forbidden = (res, message) => res.status(STATUS.FORBIDDEN).json({ message });
const notFound = (res, message) => res.status(404).json({ message });

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Reads an optional/required string field. Returns { value } or { error }.
 * Non-string values (other than null/undefined) are an error.
 */
function readText(body, field, { required = false, min = 0, max = Infinity, label = field } = {}) {
  const raw = body[field];
  if (raw !== undefined && raw !== null && typeof raw !== 'string') return { error: `${label} must be text` };
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (required && !value) return { error: `${label} is required` };
  if (value && value.length < min) return { error: `${label} must be at least ${min} characters` };
  if (value.length > max) return { error: `${label} can be at most ${max} characters` };
  return { value };
}

function parseDateTime(v) {
  if (typeof v !== 'string' && !(v instanceof Date)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isCreator(doc, user) {
  return String(doc.createdBy) === user.id;
}

// ---------------------------------------------------------------------------
// People (createdBy / uploadedBy / assignedTo → { userId, name })
// ---------------------------------------------------------------------------

async function nameMap(ids) {
  const unique = [...new Set(ids.filter(Boolean).map(String))].filter(isObjectId);
  if (!unique.length) return new Map();
  const users = await User.find({ _id: { $in: unique } }).select('first_name last_name').lean();
  return new Map(users.map((u) => [String(u._id), displayName(u)]));
}

function person(map, id) {
  if (!id) return null;
  const userId = String(id);
  return { userId, name: map.get(userId) || '' };
}

function idsOf(docs, fields) {
  const out = [];
  for (const d of docs) for (const f of fields) if (d && d[f]) out.push(d[f]);
  return out;
}

async function hotelNameMap(ids) {
  const unique = [...new Set(ids.filter(Boolean).map(String))].filter(isObjectId);
  if (!unique.length) return new Map();
  const hotels = await Hotel.find({ _id: { $in: unique } }).select('name').lean();
  return new Map(hotels.map((h) => [String(h._id), h.name]));
}

// ---------------------------------------------------------------------------
// Formatters (every record: id + _id, createdBy {userId,name}, updatedBy, timestamps)
// ---------------------------------------------------------------------------

function base(doc, names) {
  const id = String(doc._id);
  return {
    id,
    _id: id,
    createdBy: person(names, doc.createdBy),
    updatedBy: person(names, doc.updatedBy),
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
}

/** { _id, id, name } of the record's hotel (contract §4: next to hotelId on meetings, entries, leads). */
function hotelRef(hotelId, hotelNames) {
  const id = String(hotelId);
  return { _id: id, id, name: hotelNames.get(id) || '' };
}

function formatHotel(h, names, extra = {}) {
  return {
    ...base(h, names),
    name: h.name,
    address: h.address,
    locationUrl: h.locationUrl || '',
    ...extra,
  };
}

function formatContact(c, names) {
  return {
    ...base(c, names),
    hotelId: String(c.hotelId),
    name: c.name,
    designation: c.designation || '',
    phone: c.phone || '',
    email: c.email || '',
  };
}

function formatFile(f, names) {
  const fileId = String(f._id);
  return {
    _id: fileId,
    fileId,
    key: f.key,
    name: f.name,
    size: f.size,
    contentType: f.contentType,
    kind: f.kind,
    uploadedBy: person(names, f.uploadedBy),
    uploadedAt: f.uploadedAt,
  };
}

function formatMeeting(m, names, hotelNames, { withTranscript = true } = {}) {
  const out = {
    ...base(m, names),
    hotelId: String(m.hotelId),
    hotel: hotelRef(m.hotelId, hotelNames),
    hotelName: hotelNames.get(String(m.hotelId)) || '',
    title: m.title,
    meetingAt: m.meetingAt,
    meetingType: m.meetingType || null,
    summary: m.summary || '',
    hasTranscript: !!m.transcript,
    files: (m.files || []).map((f) => formatFile(f, names)),
  };
  if (withTranscript) out.transcript = m.transcript || '';
  return out;
}

function formatEntry(e, names, hotelNames) {
  return {
    ...base(e, names),
    hotelId: String(e.hotelId),
    hotel: hotelRef(e.hotelId, hotelNames),
    hotelName: hotelNames.get(String(e.hotelId)) || '',
    title: e.title,
    description: e.description || '',
    startAt: e.startAt,
    meetingType: e.meetingType || null,
  };
}

function formatLead(l, names, hotelNames) {
  return {
    ...base(l, names),
    hotelId: String(l.hotelId),
    hotel: hotelRef(l.hotelId, hotelNames),
    hotelName: hotelNames.get(String(l.hotelId)) || '',
    status: l.status,
    assignedTo: person(names, l.assignedTo),
    startDate: l.startDate || null,
    endDate: l.endDate || null,
    estimatedBudget: l.estimatedBudget,
    converted: !!l.converted,
    convertedAt: l.convertedAt || null,
    clientDetails: l.clientDetails,
    eventTypeDetails: l.eventTypeDetails,
    notes: l.notes || '',
  };
}

/** Formats a list of records of one kind, loading every name in two queries. */
async function formatMany(docs, formatter, { userFields = ['createdBy', 'updatedBy'], fileOwners = false, hotels = false, opts } = {}) {
  const ids = idsOf(docs, userFields);
  if (fileOwners) for (const d of docs) for (const f of d.files || []) ids.push(f.uploadedBy);
  const [names, hotelNames] = await Promise.all([
    nameMap(ids),
    hotels ? hotelNameMap(docs.map((d) => d.hotelId)) : Promise.resolve(new Map()),
  ]);
  return docs.map((d) => formatter(d, names, hotelNames, opts));
}

/**
 * Create/update response: the saved record itself (contract §4 "200 or 201 with the saved record"),
 * plus the same record under its wrapper key (`hotel`, `contact`, `meeting`, `entry`, `lead`), matching
 * the GET shapes. Both `res.data.<field>` and `res.data.<wrapper>.<field>` work.
 */
function sendSaved(res, status, wrapper, record) {
  return res.status(status).json({ ...record, [wrapper]: record });
}

// ---------------------------------------------------------------------------
// Access middleware
// ---------------------------------------------------------------------------

exports.loadHotelUser = async (req, res, next) => {
  try {
    if (!req.userId || !isObjectId(String(req.userId))) {
      return res.status(STATUS.UNAUTHORISED).json({ message: MESSAGE.unauthorized });
    }
    const user = await H.loadHotelAccess(String(req.userId));
    if (!user) return res.status(STATUS.UNAUTHORISED).json({ message: MESSAGE.unauthorized });
    req.hotelUser = user;
    return next();
  } catch (error) {
    return serverError(res, 'loadHotelUser', error);
  }
};

/** MEMBER or VIEWER. */
exports.requireRead = (req, res, next) => {
  const a = req.hotelUser?.access;
  if (a === H.ACCESS.MEMBER || a === H.ACCESS.VIEWER) return next();
  return forbidden(res, 'You do not have access to Hotels');
};

/** MEMBER only. */
exports.requireMember = (req, res, next) => {
  const a = req.hotelUser?.access;
  if (a === H.ACCESS.MEMBER) return next();
  if (a === H.ACCESS.VIEWER) return forbidden(res, 'The Owner can view hotels but cannot change them');
  return forbidden(res, 'You do not have access to Hotels');
};

exports.requireAdmin = (req, res, next) => {
  if (req.hotelUser?.role === 'ADMIN') return next();
  return forbidden(res, 'Only an Admin can manage hotel access');
};

// ---------------------------------------------------------------------------
// §2 Access endpoints
// ---------------------------------------------------------------------------

/** GET /hotel/me (any signed-in user) */
exports.getMe = (req, res) =>
  res.status(STATUS.SUCCESS).json({ access: req.hotelUser.access, userId: req.hotelUser.id });

/** GET /hotel/access (ADMIN): every user that is not archived */
exports.getAccessList = async (req, res) => {
  try {
    const users = await User.find({ is_archived: { $ne: true } })
      .select('first_name last_name email_data.email_id role department hotelAccess is_active')
      .lean()
      .maxTimeMS(QUERY_MAX_MS);
    const deptIds = [...new Set(users.flatMap((u) => (u.department?.department || []).map(String)))];
    const depts = deptIds.length ? await Department.find({ _id: { $in: deptIds } }).select('name').lean() : [];
    const deptNames = new Map(depts.map((d) => [String(d._id), d.name]));
    const out = users
      .map((u) => ({
        userId: String(u._id),
        name: displayName(u),
        email: u.email_data?.email_id || '',
        role: u.role,
        departments: (u.department?.department || []).map((id) => deptNames.get(String(id))).filter(Boolean),
        hotelAccess: u.hotelAccess === true,
        isActive: u.is_active !== false,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return res.status(STATUS.SUCCESS).json({ users: out });
  } catch (error) {
    return serverError(res, 'getAccessList', error);
  }
};

/** PUT /hotel/access (ADMIN) { userIds[], access: boolean } → { updated } */
exports.putAccess = async (req, res) => {
  try {
    const { userIds, access } = req.body || {};
    if (typeof access !== 'boolean') return bad(res, 'access must be true or false');
    if (!Array.isArray(userIds) || userIds.length === 0) return bad(res, 'userIds must be a non-empty list');
    if (userIds.length > MAX_ACCESS_IDS) return bad(res, `At most ${MAX_ACCESS_IDS} users at a time`);
    if (!userIds.every(isObjectId)) return bad(res, 'Every userId must be a valid id');
    const ids = [...new Set(userIds)];
    const users = await User.find({ _id: { $in: ids } }).select('first_name last_name role').lean();
    if (users.length !== ids.length) return bad(res, 'One or more users were not found. Nothing was changed.');
    const blocked = users.filter((u) => u.role === 'ADMIN' || u.role === 'OWNER');
    if (blocked.length) {
      return bad(res, `Hotel access cannot be set for Admin or Owner users (${blocked.map(displayName).join(', ')}). Nothing was changed.`, {
        userIds: blocked.map((u) => String(u._id)),
      });
    }
    // Re-check the role in the filter so a role changed in between can't slip through.
    const r = await User.updateMany(
      { _id: { $in: ids }, role: { $nin: ['ADMIN', 'OWNER'] } },
      { $set: { hotelAccess: access } }
    );
    return res.status(STATUS.SUCCESS).json({ updated: r.matchedCount });
  } catch (error) {
    return serverError(res, 'putAccess', error);
  }
};

/** Active, non-archived users whose access is MEMBER, A–Z. */
async function loadMembers() {
  const users = await User.find({
    hotelAccess: true,
    role: { $nin: ['ADMIN', 'OWNER'] },
    is_active: { $ne: false },
    is_archived: { $ne: true },
  })
    .select('first_name last_name')
    .lean();
  return users.map((u) => ({ userId: String(u._id), name: displayName(u) })).sort((a, b) => a.name.localeCompare(b.name));
}

/** GET /hotel/members (MEMBER, VIEWER) */
exports.getMembers = async (req, res) => {
  try {
    return res.status(STATUS.SUCCESS).json({ members: await loadMembers() });
  } catch (error) {
    return serverError(res, 'getMembers', error);
  }
};

// ---------------------------------------------------------------------------
// Files (§3.3, §5)
// ---------------------------------------------------------------------------

/** Is this key already attached to any hotel record? */
async function keyInUse(key) {
  const [doc, meeting] = await Promise.all([
    HotelDocument.exists({ key }),
    HotelMeeting.exists({ 'files.key': key }),
  ]);
  return !!(doc || meeting);
}

/**
 * Validates NEW files for a save. Every key must use the caller's prefix, follow the kind rules,
 * not be attached anywhere yet, and exist in S3 with the stated size and Content-Type.
 * Returns { value: files[] } or { error, status }.
 */
async function validateNewFiles(rawFiles, user) {
  const prefix = H.userPrefix(user.id);
  const seen = new Set();
  const files = [];
  for (const f of rawFiles) {
    const key = typeof f?.key === 'string' ? f.key : '';
    if (!key.startsWith(prefix) || key.includes('..') || key.length > 512) {
      return { error: `File key does not belong to you: ${key || '(empty)'}` };
    }
    if (seen.has(key)) return { error: `The same file was sent twice: ${f.name || key}` };
    seen.add(key);
    const name = typeof f.name === 'string' ? f.name.trim().slice(0, 255) : '';
    if (!name) return { error: 'Every file needs a name' };
    const size = Number(f.size);
    const contentType = typeof f.contentType === 'string' ? f.contentType.trim() : '';
    const ruleError = H.checkFileRules({ name, contentType, size, kind: f.kind });
    if (ruleError) return { error: `${name}: ${ruleError}` };
    if (H.fileExt(key) !== H.fileExt(name)) return { error: `${name}: the file name does not match the uploaded file` };
    files.push({ key, name, size, contentType, kind: f.kind });
  }
  if (!files.length) return { value: [] };
  if (!billStorage.isConfigured()) return { error: 'File storage is not configured on the server', status: 503 };
  const used = await Promise.all(files.map((f) => keyInUse(f.key)));
  const usedAt = used.findIndex(Boolean);
  if (usedAt >= 0) return { error: `${files[usedAt].name} is already attached to another record` };
  const heads = await Promise.all(files.map((f) => billStorage.headBill(f.key)));
  for (let i = 0; i < files.length; i++) {
    if (!heads[i].exists) return { error: `${files[i].name} has not been uploaded` };
    if (heads[i].size !== files[i].size) return { error: `${files[i].name}: size does not match the uploaded file` };
    if (heads[i].contentType && heads[i].contentType.toLowerCase() !== files[i].contentType.toLowerCase()) {
      return { error: `${files[i].name}: type does not match the uploaded file` };
    }
  }
  const now = clock.now();
  return { value: files.map((f) => ({ ...f, uploadedBy: user.objectId, uploadedAt: now })) };
}

/** POST /hotel/uploads/presign (MEMBER) { fileName, contentType, size, kind } */
exports.presignUpload = async (req, res) => {
  try {
    if (!billStorage.isConfigured()) return res.status(503).json({ message: 'File storage is not configured on the server' });
    const { fileName, contentType, kind } = req.body || {};
    const size = Number(req.body?.size);
    const name = typeof fileName === 'string' ? fileName.trim() : '';
    if (!name) return bad(res, 'fileName is required');
    const ruleError = H.checkFileRules({ name, contentType, size, kind });
    if (ruleError) return bad(res, ruleError);
    const month = istYmd(clock.now()).slice(0, 7);
    const key = `${H.userPrefix(req.hotelUser.id)}${month}/${crypto.randomUUID()}-${H.safeFileName(name)}`;
    const uploadUrl = await billStorage.presignPut({
      key,
      contentType: contentType.trim(),
      size,
      expiresIn: H.UPLOAD_URL_EXPIRES_IN,
    });
    return res.status(STATUS.SUCCESS).json({ uploadUrl, key, expiresIn: H.UPLOAD_URL_EXPIRES_IN });
  } catch (error) {
    return serverError(res, 'presignUpload', error);
  }
};

/** GET /hotel/uploads/url?key= (MEMBER, VIEWER), only for a key on a hotel record */
exports.getFileUrl = async (req, res) => {
  try {
    if (!billStorage.isConfigured()) return res.status(503).json({ message: 'File storage is not configured on the server' });
    const key = typeof req.query.key === 'string' ? req.query.key : '';
    if (!key.startsWith(H.KEY_ROOT) || key.includes('..') || key.length > 512) return bad(res, 'Invalid key');
    if (!(await keyInUse(key))) return notFound(res, 'File not found');
    const url = await billStorage.presignGet({ key, expiresIn: H.DOWNLOAD_URL_EXPIRES_IN });
    return res.status(STATUS.SUCCESS).json({ url, expiresIn: H.DOWNLOAD_URL_EXPIRES_IN });
  } catch (error) {
    return serverError(res, 'getFileUrl', error);
  }
};

// ---------------------------------------------------------------------------
// §3.1 Hotels
// ---------------------------------------------------------------------------

function readHotel(body, existing) {
  const merged = {
    name: body.name !== undefined ? body.name : existing?.name,
    address: body.address !== undefined ? body.address : existing?.address,
    locationUrl: body.locationUrl !== undefined ? body.locationUrl : existing?.locationUrl,
  };
  const name = readText(merged, 'name', { required: true, min: 2, max: 120, label: 'Hotel name' });
  if (name.error) return name;
  const address = readText(merged, 'address', { required: true, max: 500, label: 'Address' });
  if (address.error) return address;
  const locationUrl = readText(merged, 'locationUrl', { max: 2000, label: 'Location link' });
  if (locationUrl.error) return locationUrl;
  if (locationUrl.value && !/^https?:\/\/\S+$/i.test(locationUrl.value)) {
    return { error: 'Location link must start with http:// or https://' };
  }
  return {
    value: {
      name: name.value.replace(/\s+/g, ' '),
      nameKey: H.hotelNameKey(name.value),
      address: address.value,
      locationUrl: locationUrl.value,
    },
  };
}

const duplicateHotel = (res) =>
  res.status(409).json({ code: 'DUPLICATE', message: 'A hotel with this name already exists.' });

async function findHotel(req, res, id) {
  if (!isObjectId(id)) {
    notFound(res, 'Hotel not found');
    return null;
  }
  const hotel = await Hotel.findById(id).lean();
  if (!hotel) notFound(res, 'Hotel not found');
  return hotel;
}

/** GET /hotel/hotels?search= */
exports.listHotels = async (req, res) => {
  try {
    const query = {};
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      query.$or = [{ name: rx }, { address: rx }];
    }
    const hotels = await Hotel.find(query).sort({ nameKey: 1 }).lean().maxTimeMS(QUERY_MAX_MS);
    const ids = hotels.map((h) => h._id);
    const countBy = (Model) =>
      ids.length
        ? Model.aggregate([{ $match: { hotelId: { $in: ids } } }, { $group: { _id: '$hotelId', n: { $sum: 1 } } }])
        : [];
    // documentCount = own documents + every meeting file, i.e. the length of GET /hotels/:id/documents
    const meetingFiles = ids.length
      ? HotelMeeting.aggregate([
          { $match: { hotelId: { $in: ids } } },
          { $group: { _id: '$hotelId', n: { $sum: { $size: { $ifNull: ['$files', []] } } } } },
        ])
      : [];
    const [contacts, meetings, docs, mFiles] = await Promise.all([
      countBy(HotelContact),
      countBy(HotelMeeting),
      countBy(HotelDocument),
      meetingFiles,
    ]);
    const cMap = new Map(contacts.map((c) => [String(c._id), c.n]));
    const mMap = new Map(meetings.map((m) => [String(m._id), m.n]));
    const dMap = new Map(docs.map((d) => [String(d._id), d.n]));
    for (const f of mFiles) dMap.set(String(f._id), (dMap.get(String(f._id)) || 0) + f.n);
    const names = await nameMap(idsOf(hotels, ['createdBy', 'updatedBy']));
    return res.status(STATUS.SUCCESS).json({
      hotels: hotels.map((h) =>
        formatHotel(h, names, {
          contactCount: cMap.get(String(h._id)) || 0,
          meetingCount: mMap.get(String(h._id)) || 0,
          documentCount: dMap.get(String(h._id)) || 0,
        })
      ),
    });
  } catch (error) {
    return serverError(res, 'listHotels', error);
  }
};

/** GET /hotel/hotels/:id → { hotel: { ..., contacts[] } } */
exports.getHotel = async (req, res) => {
  try {
    const hotel = await findHotel(req, res, req.params.id);
    if (!hotel) return;
    const contacts = await HotelContact.find({ hotelId: hotel._id }).sort({ name: 1 }).lean();
    const names = await nameMap(idsOf([hotel, ...contacts], ['createdBy', 'updatedBy']));
    return res.status(STATUS.SUCCESS).json({
      hotel: formatHotel(hotel, names, { contacts: contacts.map((c) => formatContact(c, names)) }),
    });
  } catch (error) {
    return serverError(res, 'getHotel', error);
  }
};

/** POST /hotel/hotels */
exports.createHotel = async (req, res) => {
  try {
    const built = readHotel(req.body || {});
    if (built.error) return bad(res, built.error);
    if (await Hotel.exists({ nameKey: built.value.nameKey })) return duplicateHotel(res);
    const me = req.hotelUser.objectId;
    const hotel = await Hotel.create({ ...built.value, createdBy: me, updatedBy: me });
    const names = await nameMap([me]);
    return sendSaved(res, STATUS.CREATED, 'hotel', formatHotel(hotel.toObject(), names, { contacts: [] }));
  } catch (error) {
    if (error?.code === 11000) return duplicateHotel(res);
    return serverError(res, 'createHotel', error);
  }
};

/** PUT /hotel/hotels/:id (any MEMBER). Fields left out keep their value. */
exports.updateHotel = async (req, res) => {
  try {
    const hotel = await findHotel(req, res, req.params.id);
    if (!hotel) return;
    const built = readHotel(req.body || {}, hotel);
    if (built.error) return bad(res, built.error);
    if (await Hotel.exists({ nameKey: built.value.nameKey, _id: { $ne: hotel._id } })) return duplicateHotel(res);
    const updated = await Hotel.findByIdAndUpdate(
      hotel._id,
      { $set: { ...built.value, updatedBy: req.hotelUser.objectId } },
      { new: true, runValidators: true }
    ).lean();
    if (!updated) return notFound(res, 'Hotel not found');
    const names = await nameMap([updated.createdBy, updated.updatedBy]);
    return sendSaved(res, STATUS.SUCCESS, 'hotel', formatHotel(updated, names));
  } catch (error) {
    if (error?.code === 11000) return duplicateHotel(res);
    return serverError(res, 'updateHotel', error);
  }
};

/** DELETE /hotel/hotels/:id (creator only, and only when nothing refers to it) */
exports.deleteHotel = async (req, res) => {
  try {
    const hotel = await findHotel(req, res, req.params.id);
    if (!hotel) return;
    if (!isCreator(hotel, req.hotelUser)) return forbidden(res, 'Only the person who added this hotel can delete it');
    const [meetings, entries, leads] = await Promise.all([
      HotelMeeting.countDocuments({ hotelId: hotel._id }),
      HotelCalendarEntry.countDocuments({ hotelId: hotel._id }),
      HotelLead.countDocuments({ hotelId: hotel._id }),
    ]);
    if (meetings || entries || leads) {
      const parts = [];
      if (meetings) parts.push(`${meetings} meeting${meetings === 1 ? '' : 's'}`);
      if (entries) parts.push(`${entries} calendar entr${entries === 1 ? 'y' : 'ies'}`);
      if (leads) parts.push(`${leads} lead${leads === 1 ? '' : 's'}`);
      return res.status(409).json({
        code: 'IN_USE',
        message: `This hotel cannot be deleted because it has ${parts.join(', ')}.`,
      });
    }
    const docs = await HotelDocument.find({ hotelId: hotel._id }).select('key').lean();
    await Hotel.deleteOne({ _id: hotel._id });
    await Promise.all([
      HotelContact.deleteMany({ hotelId: hotel._id }),
      HotelDocument.deleteMany({ hotelId: hotel._id }),
      HotelNote.deleteMany({ hotelId: hotel._id }), // notes never block a delete
    ]);
    await billStorage.deleteBills(docs.map((d) => d.key));
    return res.status(STATUS.SUCCESS).json({ message: 'Hotel deleted', id: String(hotel._id) });
  } catch (error) {
    return serverError(res, 'deleteHotel', error);
  }
};

// ---------------------------------------------------------------------------
// §3.2 Contacts
// ---------------------------------------------------------------------------

function readContact(body, existing) {
  const merged = {};
  for (const f of ['name', 'designation', 'phone', 'email']) merged[f] = body[f] !== undefined ? body[f] : existing?.[f];
  const name = readText(merged, 'name', { required: true, max: 120, label: 'Name' });
  if (name.error) return name;
  const designation = readText(merged, 'designation', { max: 120, label: 'Designation' });
  if (designation.error) return designation;
  const phone = readText(merged, 'phone', { max: 30, label: 'Phone' });
  if (phone.error) return phone;
  const email = readText(merged, 'email', { max: 200, label: 'E-mail' });
  if (email.error) return email;
  if (!phone.value && !email.value) return { error: 'Give a phone number or an e-mail address' };
  if (email.value && !EMAIL_RE.test(email.value)) return { error: 'E-mail address is not valid' };
  return { value: { name: name.value, designation: designation.value, phone: phone.value, email: email.value.toLowerCase() } };
}

async function respondContact(res, status, contact) {
  const names = await nameMap([contact.createdBy, contact.updatedBy]);
  return sendSaved(res, status, 'contact', formatContact(contact, names));
}

/** POST /hotel/hotels/:id/contacts */
exports.createContact = async (req, res) => {
  try {
    const hotel = await findHotel(req, res, req.params.id);
    if (!hotel) return;
    const built = readContact(req.body || {});
    if (built.error) return bad(res, built.error);
    const me = req.hotelUser.objectId;
    const contact = await HotelContact.create({ ...built.value, hotelId: hotel._id, createdBy: me, updatedBy: me });
    return respondContact(res, STATUS.CREATED, contact.toObject());
  } catch (error) {
    return serverError(res, 'createContact', error);
  }
};

async function findContact(res, id) {
  if (!isObjectId(id)) {
    notFound(res, 'Contact not found');
    return null;
  }
  const c = await HotelContact.findById(id).lean();
  if (!c) notFound(res, 'Contact not found');
  return c;
}

/** PUT /hotel/contacts/:contactId (any MEMBER) */
exports.updateContact = async (req, res) => {
  try {
    const contact = await findContact(res, req.params.contactId);
    if (!contact) return;
    const built = readContact(req.body || {}, contact);
    if (built.error) return bad(res, built.error);
    const updated = await HotelContact.findByIdAndUpdate(
      contact._id,
      { $set: { ...built.value, updatedBy: req.hotelUser.objectId } },
      { new: true }
    ).lean();
    if (!updated) return notFound(res, 'Contact not found');
    return respondContact(res, STATUS.SUCCESS, updated);
  } catch (error) {
    return serverError(res, 'updateContact', error);
  }
};

/** DELETE /hotel/contacts/:contactId (creator only) */
exports.deleteContact = async (req, res) => {
  try {
    const contact = await findContact(res, req.params.contactId);
    if (!contact) return;
    if (!isCreator(contact, req.hotelUser)) return forbidden(res, 'Only the person who added this contact can delete it');
    await HotelContact.deleteOne({ _id: contact._id });
    return res.status(STATUS.SUCCESS).json({ message: 'Contact deleted', id: String(contact._id) });
  } catch (error) {
    return serverError(res, 'deleteContact', error);
  }
};

// ---------------------------------------------------------------------------
// §3.4 Documents
// ---------------------------------------------------------------------------

/** GET /hotel/hotels/:id/documents → the hotel's own files + every file of its meetings */
exports.listDocuments = async (req, res) => {
  try {
    const hotel = await findHotel(req, res, req.params.id);
    if (!hotel) return;
    const [docs, meetings] = await Promise.all([
      HotelDocument.find({ hotelId: hotel._id }).sort({ uploadedAt: -1 }).lean(),
      HotelMeeting.find({ hotelId: hotel._id, 'files.0': { $exists: true } })
        .select('title meetingAt files')
        .sort({ meetingAt: -1 })
        .lean(),
    ]);
    const ids = docs.map((d) => d.uploadedBy);
    for (const m of meetings) for (const f of m.files) ids.push(f.uploadedBy);
    const names = await nameMap(ids);
    const documents = [
      ...docs.map((d) => ({ ...formatFile(d, names), source: 'HOTEL' })),
      ...meetings.flatMap((m) =>
        m.files.map((f) => ({
          ...formatFile(f, names),
          source: 'MEETING',
          meetingId: String(m._id),
          meetingTitle: m.title,
          meetingAt: m.meetingAt,
        }))
      ),
    ];
    return res.status(STATUS.SUCCESS).json({ documents });
  } catch (error) {
    return serverError(res, 'listDocuments', error);
  }
};

/** POST /hotel/hotels/:id/documents { files: [{key,name,size,contentType,kind}] } */
exports.addDocuments = async (req, res) => {
  try {
    const hotel = await findHotel(req, res, req.params.id);
    if (!hotel) return;
    const files = req.body?.files;
    if (!Array.isArray(files) || files.length === 0) return bad(res, 'files must be a non-empty list');
    if (files.length > MAX_DOCUMENTS_PER_CALL) return bad(res, `At most ${MAX_DOCUMENTS_PER_CALL} files at a time`);
    const checked = await validateNewFiles(files, req.hotelUser);
    if (checked.error) return res.status(checked.status || 400).json({ message: checked.error });
    const me = req.hotelUser.objectId;
    const created = await HotelDocument.insertMany(
      checked.value.map((f) => ({ ...f, hotelId: hotel._id, createdBy: me, updatedBy: me }))
    );
    const names = await nameMap([me]);
    return res.status(STATUS.CREATED).json({
      documents: created.map((d) => ({ ...formatFile(d.toObject(), names), source: 'HOTEL' })),
    });
  } catch (error) {
    if (error?.code === 11000) return bad(res, 'A file is already attached to another record');
    return serverError(res, 'addDocuments', error);
  }
};

/** DELETE /hotel/documents/:fileId (uploader only; meeting files go through the meeting) */
exports.deleteDocument = async (req, res) => {
  try {
    const { fileId } = req.params;
    if (!isObjectId(fileId)) return notFound(res, 'Document not found');
    const doc = await HotelDocument.findById(fileId).lean();
    if (!doc) {
      if (await HotelMeeting.exists({ 'files._id': fileId })) {
        return bad(res, 'This file belongs to a meeting. Remove it by editing the meeting.');
      }
      return notFound(res, 'Document not found');
    }
    if (String(doc.uploadedBy) !== req.hotelUser.id) return forbidden(res, 'Only the person who uploaded this file can delete it');
    await HotelDocument.deleteOne({ _id: doc._id });
    await billStorage.deleteBills([doc.key]);
    return res.status(STATUS.SUCCESS).json({ message: 'Document deleted', fileId: String(doc._id) });
  } catch (error) {
    return serverError(res, 'deleteDocument', error);
  }
};

// ---------------------------------------------------------------------------
// Notes (HOTEL_NOTES_BACKEND.md): read MEMBER/VIEWER, add + edit any MEMBER, delete creator only
// ---------------------------------------------------------------------------

/** Plain text, no length limit: trimmed at the ends only, inner spacing and line breaks kept. */
function readNoteText(body) {
  const text = typeof body?.text === 'string' ? body.text.trim() : '';
  return text ? { value: text } : { error: 'Write the note.' };
}

async function formatNote(n) {
  const names = await nameMap([n.createdBy, n.updatedBy]);
  return { ...base(n, names), hotelId: String(n.hotelId), text: n.text };
}

/** GET /hotel/hotels/:id/notes → { notes } (oldest first; the app sorts itself) */
exports.listNotes = async (req, res) => {
  try {
    const hotel = await findHotel(req, res, req.params.id);
    if (!hotel) return;
    const notes = await HotelNote.find({ hotelId: hotel._id }).sort({ createdAt: 1, _id: 1 }).lean().maxTimeMS(QUERY_MAX_MS);
    const names = await nameMap(idsOf(notes, ['createdBy', 'updatedBy']));
    return res.status(STATUS.SUCCESS).json({
      notes: notes.map((n) => ({ ...base(n, names), hotelId: String(n.hotelId), text: n.text })),
    });
  } catch (error) {
    return serverError(res, 'listNotes', error);
  }
};

/** POST /hotel/hotels/:id/notes { text } → 201 { note } (createdAt = updatedAt = server time) */
exports.createNote = async (req, res) => {
  try {
    const hotel = await findHotel(req, res, req.params.id);
    if (!hotel) return;
    const text = readNoteText(req.body);
    if (text.error) return bad(res, text.error);
    const me = req.hotelUser.objectId;
    const note = await HotelNote.create({ hotelId: hotel._id, text: text.value, createdBy: me, updatedBy: me });
    return res.status(STATUS.CREATED).json({ note: await formatNote(note.toObject()) });
  } catch (error) {
    return serverError(res, 'createNote', error);
  }
};

async function findNote(res, id) {
  if (!isObjectId(id)) {
    notFound(res, 'Note not found');
    return null;
  }
  const n = await HotelNote.findById(id).lean();
  if (!n) notFound(res, 'Note not found');
  return n;
}

/** PUT /hotel/notes/:noteId { text } (any MEMBER). Only text/updatedAt/updatedBy change. */
exports.updateNote = async (req, res) => {
  try {
    const note = await findNote(res, req.params.noteId);
    if (!note) return;
    const text = readNoteText(req.body);
    if (text.error) return bad(res, text.error);
    const updated = await HotelNote.findByIdAndUpdate(
      note._id,
      { $set: { text: text.value, updatedBy: req.hotelUser.objectId } },
      { new: true }
    ).lean();
    if (!updated) return notFound(res, 'Note not found');
    return res.status(STATUS.SUCCESS).json({ note: await formatNote(updated) });
  } catch (error) {
    return serverError(res, 'updateNote', error);
  }
};

/** DELETE /hotel/notes/:noteId (creator only, incl. against the Owner) */
exports.deleteNote = async (req, res) => {
  try {
    const note = await findNote(res, req.params.noteId);
    if (!note) return;
    if (!isCreator(note, req.hotelUser)) return forbidden(res, 'Only the person who wrote this note can delete it.');
    await HotelNote.deleteOne({ _id: note._id });
    return res.status(STATUS.SUCCESS).json({ message: 'Note deleted', id: String(note._id) });
  } catch (error) {
    return serverError(res, 'deleteNote', error);
  }
};

// ---------------------------------------------------------------------------
// §3.5 Meetings
// ---------------------------------------------------------------------------

/** Validates title/meetingAt/summary/transcript (+ hotelId on create). Fields left out keep their value. */
async function readMeeting(body, existing) {
  const out = {};
  if (!existing || body.hotelId !== undefined) {
    if (!isObjectId(body.hotelId)) return { error: 'hotelId is required' };
    if (!(await Hotel.exists({ _id: body.hotelId }))) return { error: 'Hotel not found' };
    out.hotelId = body.hotelId;
  }
  const merged = {};
  for (const f of ['title', 'summary', 'transcript']) merged[f] = body[f] !== undefined ? body[f] : existing?.[f];
  const title = readText(merged, 'title', { required: true, max: 150, label: 'Title' });
  if (title.error) return title;
  const summary = readText(merged, 'summary', { max: 10000, label: 'Summary' });
  if (summary.error) return summary;
  const transcript = readText(merged, 'transcript', { max: 200000, label: 'Transcript' });
  if (transcript.error) return transcript;
  const meetingAtRaw = body.meetingAt !== undefined ? body.meetingAt : existing?.meetingAt;
  const meetingAt = parseDateTime(meetingAtRaw);
  if (!meetingAt) return { error: 'meetingAt must be a date and time' };
  const type = H.readMeetingType(body);
  if (type.error) return type;
  if (type.value !== undefined) out.meetingType = type.value;
  return { value: { ...out, title: title.value, summary: summary.value, transcript: transcript.value, meetingAt } };
}

async function respondMeeting(res, status, meeting, { saved = true } = {}) {
  const [m] = await formatMany([meeting], formatMeeting, { fileOwners: true, hotels: true });
  return saved ? sendSaved(res, status, 'meeting', m) : res.status(status).json({ meeting: m });
}

/** GET /hotel/meetings?hotelId&meetingType&from&to&search&page&limit → { items, totalItems } (newest first) */
exports.listMeetings = async (req, res) => {
  try {
    const q = req.query;
    const query = {};
    if (q.hotelId) {
      if (!isObjectId(q.hotelId)) return bad(res, 'hotelId is not valid');
      query.hotelId = q.hotelId;
    }
    const range = {};
    for (const [param, op, edge] of [['from', '$gte', 'start'], ['to', '$lte', 'end']]) {
      if (!q[param]) continue;
      if (isValidYmd(q[param])) range[op] = istDayRange(q[param], q[param])[edge];
      else {
        const d = parseDateTime(q[param]);
        if (!d) return bad(res, `${param} must be YYYY-MM-DD or a date-time`);
        range[op] = d;
      }
    }
    if (Object.keys(range).length) query.meetingAt = range;
    if (q.meetingType !== undefined && q.meetingType !== '') {
      if (!H.MEETING_TYPES.includes(q.meetingType)) return bad(res, 'meetingType must be CLIENT or HOTEL');
      query.meetingType = q.meetingType; // before paging, so totalItems counts only matches
    }
    const search = typeof q.search === 'string' ? q.search.trim() : '';
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      query.$or = [{ title: rx }, { summary: rx }];
    }
    const page = Math.max(1, parseInt(q.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(q.limit, 10) || 20));
    const [docs, totalItems] = await Promise.all([
      HotelMeeting.find(query)
        .select('-transcript')
        .sort({ meetingAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean()
        .maxTimeMS(QUERY_MAX_MS),
      HotelMeeting.countDocuments(query).maxTimeMS(QUERY_MAX_MS),
    ]);
    // hasTranscript without loading the (up to 200 000 character) text
    const withTranscript = docs.length
      ? await HotelMeeting.find({ _id: { $in: docs.map((d) => d._id) }, transcript: { $nin: ['', null] } }).select('_id').lean()
      : [];
    const tSet = new Set(withTranscript.map((d) => String(d._id)));
    for (const d of docs) d.transcript = tSet.has(String(d._id)) ? 'x' : '';
    const items = await formatMany(docs, formatMeeting, { fileOwners: true, hotels: true, opts: { withTranscript: false } });
    return res.status(STATUS.SUCCESS).json({ items, totalItems, page, limit });
  } catch (error) {
    return serverError(res, 'listMeetings', error);
  }
};

async function findMeeting(res, id) {
  if (!isObjectId(id)) {
    notFound(res, 'Meeting not found');
    return null;
  }
  const m = await HotelMeeting.findById(id).lean();
  if (!m) notFound(res, 'Meeting not found');
  return m;
}

/** GET /hotel/meetings/:id (includes transcript) */
exports.getMeeting = async (req, res) => {
  try {
    const meeting = await findMeeting(res, req.params.id);
    if (!meeting) return;
    return respondMeeting(res, STATUS.SUCCESS, meeting, { saved: false });
  } catch (error) {
    return serverError(res, 'getMeeting', error);
  }
};

/** POST /hotel/meetings */
exports.createMeeting = async (req, res) => {
  try {
    const body = req.body || {};
    const built = await readMeeting(body);
    if (built.error) return bad(res, built.error);
    const files = body.files === undefined || body.files === null ? [] : body.files;
    if (!Array.isArray(files)) return bad(res, 'files must be a list');
    if (files.length > MAX_MEETING_FILES) return bad(res, `A meeting can have at most ${MAX_MEETING_FILES} files`);
    const checked = await validateNewFiles(files, req.hotelUser);
    if (checked.error) return res.status(checked.status || 400).json({ message: checked.error });
    const me = req.hotelUser.objectId;
    const meeting = await HotelMeeting.create({ ...built.value, files: checked.value, createdBy: me, updatedBy: me });
    return respondMeeting(res, STATUS.CREATED, meeting.toObject());
  } catch (error) {
    return serverError(res, 'createMeeting', error);
  }
};

/**
 * PUT /hotel/meetings/:id (any MEMBER). `files` (when sent) is the full list to keep:
 * existing files are matched by fileId or key; a member may remove only files they uploaded.
 */
exports.updateMeeting = async (req, res) => {
  try {
    const meeting = await findMeeting(res, req.params.id);
    if (!meeting) return;
    const body = req.body || {};
    const built = await readMeeting(body, meeting);
    if (built.error) return bad(res, built.error);

    let files = meeting.files || [];
    let removed = [];
    if (body.files !== undefined) {
      if (!Array.isArray(body.files)) return bad(res, 'files must be a list');
      const byId = new Map(files.map((f) => [String(f._id), f]));
      const byKey = new Map(files.map((f) => [f.key, f]));
      const kept = new Map();
      const fresh = [];
      for (const f of body.files) {
        const match = (f?.fileId && byId.get(String(f.fileId))) || (f?.key && byKey.get(f.key));
        if (match) kept.set(String(match._id), match);
        else fresh.push(f);
      }
      removed = files.filter((f) => !kept.has(String(f._id)));
      const notMine = removed.filter((f) => String(f.uploadedBy) !== req.hotelUser.id);
      if (notMine.length) {
        return forbidden(res, `You can only remove files you uploaded (${notMine.map((f) => f.name).join(', ')})`);
      }
      if (kept.size + fresh.length > MAX_MEETING_FILES) return bad(res, `A meeting can have at most ${MAX_MEETING_FILES} files`);
      const checked = await validateNewFiles(fresh, req.hotelUser);
      if (checked.error) return res.status(checked.status || 400).json({ message: checked.error });
      files = [...kept.values(), ...checked.value];
    }

    // Optimistic guard: the file list must not have changed since we read it.
    const updated = await HotelMeeting.findOneAndUpdate(
      { _id: meeting._id, updatedAt: meeting.updatedAt },
      { $set: { ...built.value, files, updatedBy: req.hotelUser.objectId } },
      { new: true }
    ).lean();
    if (!updated) {
      return res.status(409).json({ code: 'CONFLICT', message: 'This meeting was changed by someone else. Please reload and try again.' });
    }
    await billStorage.deleteBills(removed.map((f) => f.key));
    return respondMeeting(res, STATUS.SUCCESS, updated);
  } catch (error) {
    return serverError(res, 'updateMeeting', error);
  }
};

/** DELETE /hotel/meetings/:id (creator only, incl. against the Owner) */
exports.deleteMeeting = async (req, res) => {
  try {
    const meeting = await findMeeting(res, req.params.id);
    if (!meeting) return;
    if (!isCreator(meeting, req.hotelUser)) return forbidden(res, 'Only the person who logged this meeting can delete it');
    await HotelMeeting.deleteOne({ _id: meeting._id });
    await billStorage.deleteBills((meeting.files || []).map((f) => f.key));
    return res.status(STATUS.SUCCESS).json({ message: 'Meeting deleted', id: String(meeting._id) });
  } catch (error) {
    return serverError(res, 'deleteMeeting', error);
  }
};

// ---------------------------------------------------------------------------
// §3.6 Calendar
// ---------------------------------------------------------------------------

async function readEntry(body, existing) {
  const out = {};
  if (!existing || body.hotelId !== undefined) {
    if (!isObjectId(body.hotelId)) return { error: 'hotelId is required' };
    if (!(await Hotel.exists({ _id: body.hotelId }))) return { error: 'Hotel not found' };
    out.hotelId = body.hotelId;
  }
  const merged = {};
  for (const f of ['title', 'description']) merged[f] = body[f] !== undefined ? body[f] : existing?.[f];
  const title = readText(merged, 'title', { required: true, max: 150, label: 'Title' });
  if (title.error) return title;
  const description = readText(merged, 'description', { max: 500, label: 'Description' });
  if (description.error) return description;
  const startAt = parseDateTime(body.startAt !== undefined ? body.startAt : existing?.startAt);
  if (!startAt) return { error: 'startAt must be a date and time' };
  const type = H.readMeetingType(body);
  if (type.error) return type;
  if (type.value !== undefined) out.meetingType = type.value;
  return { value: { ...out, title: title.value, description: description.value, startAt } };
}

async function respondEntry(res, status, entry) {
  const [e] = await formatMany([entry], formatEntry, { hotels: true });
  return sendSaved(res, status, 'entry', e);
}

/** GET /hotel/calendar?from&to (YYYY-MM-DD, IST days, inclusive)&hotelId → { entries } (by startAt) */
exports.listCalendar = async (req, res) => {
  try {
    const { from, to, hotelId } = req.query;
    const query = {};
    if (hotelId) {
      if (!isObjectId(hotelId)) return bad(res, 'hotelId is not valid');
      query.hotelId = hotelId;
    }
    if (from && !isValidYmd(from)) return bad(res, 'from must be YYYY-MM-DD');
    if (to && !isValidYmd(to)) return bad(res, 'to must be YYYY-MM-DD');
    if (from && to && to < from) return bad(res, 'to must be on or after from');
    if (from || to) {
      query.startAt = {};
      if (from) query.startAt.$gte = istDayRange(from, from).start;
      if (to) query.startAt.$lte = istDayRange(to, to).end;
    }
    const docs = await HotelCalendarEntry.find(query).sort({ startAt: 1, _id: 1 }).limit(5000).lean().maxTimeMS(QUERY_MAX_MS);
    return res.status(STATUS.SUCCESS).json({ entries: await formatMany(docs, formatEntry, { hotels: true }) });
  } catch (error) {
    return serverError(res, 'listCalendar', error);
  }
};

async function findEntry(res, id) {
  if (!isObjectId(id)) {
    notFound(res, 'Calendar entry not found');
    return null;
  }
  const e = await HotelCalendarEntry.findById(id).lean();
  if (!e) notFound(res, 'Calendar entry not found');
  return e;
}

/** POST /hotel/calendar */
exports.createEntry = async (req, res) => {
  try {
    const built = await readEntry(req.body || {});
    if (built.error) return bad(res, built.error);
    const me = req.hotelUser.objectId;
    const entry = await HotelCalendarEntry.create({ ...built.value, createdBy: me, updatedBy: me });
    return respondEntry(res, STATUS.CREATED, entry.toObject());
  } catch (error) {
    return serverError(res, 'createEntry', error);
  }
};

/** PUT /hotel/calendar/:id (creator only) */
exports.updateEntry = async (req, res) => {
  try {
    const entry = await findEntry(res, req.params.id);
    if (!entry) return;
    if (!isCreator(entry, req.hotelUser)) return forbidden(res, 'Only the person who added this entry can change it');
    const built = await readEntry(req.body || {}, entry);
    if (built.error) return bad(res, built.error);
    const updated = await HotelCalendarEntry.findByIdAndUpdate(
      entry._id,
      { $set: { ...built.value, updatedBy: req.hotelUser.objectId } },
      { new: true }
    ).lean();
    if (!updated) return notFound(res, 'Calendar entry not found');
    return respondEntry(res, STATUS.SUCCESS, updated);
  } catch (error) {
    return serverError(res, 'updateEntry', error);
  }
};

/** DELETE /hotel/calendar/:id (creator only) */
exports.deleteEntry = async (req, res) => {
  try {
    const entry = await findEntry(res, req.params.id);
    if (!entry) return;
    if (!isCreator(entry, req.hotelUser)) return forbidden(res, 'Only the person who added this entry can delete it');
    await HotelCalendarEntry.deleteOne({ _id: entry._id });
    return res.status(STATUS.SUCCESS).json({ message: 'Calendar entry deleted', id: String(entry._id) });
  } catch (error) {
    return serverError(res, 'deleteEntry', error);
  }
};

// ---------------------------------------------------------------------------
// §3.7 Leads (MEMBER only)
// ---------------------------------------------------------------------------

/** Totals over the given leads (contract §3.7). Conversion is independent of status. */
function leadSummary(leads) {
  const s = { totalEstimatedBudget: 0, totalConvertedBudget: 0, estimatedLeadsCount: 0, convertedLeadsCount: 0 };
  for (const l of leads) {
    const amount = Number(l.estimatedBudget) || 0;
    if (l.converted) {
      s.totalConvertedBudget += amount;
      s.convertedLeadsCount += 1;
    } else {
      s.totalEstimatedBudget += amount;
      s.estimatedLeadsCount += 1;
    }
  }
  return s;
}

/** Validates a lead (create, or edit merged onto the existing lead). */
async function readLead(body, existing) {
  const pick = (f) => (body[f] !== undefined ? body[f] : existing?.[f]);
  const out = {};

  const hotelId = pick('hotelId');
  if (!isObjectId(hotelId ? String(hotelId) : '')) return { error: 'hotelId is required' };
  if (!existing || String(hotelId) !== String(existing.hotelId)) {
    if (!(await Hotel.exists({ _id: hotelId }))) return { error: 'Hotel not found' };
  }
  out.hotelId = hotelId;

  const status = pick('status');
  if (!LEAD_STATUSES.includes(status)) return { error: `status must be one of ${LEAD_STATUSES.join(', ')}` };
  out.status = status;

  const assignedTo = pick('assignedTo');
  if (assignedTo === null || assignedTo === undefined || assignedTo === '') out.assignedTo = null;
  else {
    const id = String(assignedTo);
    if (!isObjectId(id)) return { error: 'assignedTo must be a user id' };
    const changed = !existing || String(existing.assignedTo || '') !== id;
    if (changed) {
      const user = await User.findById(id).select('role hotelAccess is_active is_archived').lean();
      if (!user || user.is_active === false || user.is_archived === true || H.hotelAccessOf(user) !== H.ACCESS.MEMBER) {
        return { error: 'A lead can only be assigned to a hotel member' };
      }
    }
    out.assignedTo = id;
  }

  for (const f of ['startDate', 'endDate']) {
    const v = pick(f);
    if (v === null || v === undefined || v === '') out[f] = null;
    else if (!isValidYmd(v)) return { error: `${f} must be YYYY-MM-DD` };
    else out[f] = v;
  }
  if (out.startDate && out.endDate && out.endDate < out.startDate) return { error: 'endDate must be on or after startDate' };

  const budgetRaw = pick('estimatedBudget');
  const budget = typeof budgetRaw === 'string' && budgetRaw.trim() !== '' ? Number(budgetRaw) : budgetRaw;
  if (typeof budget !== 'number' || !Number.isFinite(budget) || budget < 0) {
    return { error: 'estimatedBudget must be a number of 0 or more' };
  }
  out.estimatedBudget = budget;

  const converted = pick('converted');
  if (converted !== undefined && converted !== null && typeof converted !== 'boolean') return { error: 'converted must be true or false' };
  out.converted = converted === true;
  if (out.converted) out.convertedAt = existing?.converted && existing.convertedAt ? existing.convertedAt : clock.now();
  else out.convertedAt = null;

  const merged = { clientDetails: pick('clientDetails'), eventTypeDetails: pick('eventTypeDetails'), notes: pick('notes') };
  const clientDetails = readText(merged, 'clientDetails', { required: true, max: 5000, label: 'Client details' });
  if (clientDetails.error) return clientDetails;
  const eventTypeDetails = readText(merged, 'eventTypeDetails', { required: true, max: 5000, label: 'Event type details' });
  if (eventTypeDetails.error) return eventTypeDetails;
  const notes = readText(merged, 'notes', { max: 10000, label: 'Notes' });
  if (notes.error) return notes;
  out.clientDetails = clientDetails.value;
  out.eventTypeDetails = eventTypeDetails.value;
  out.notes = notes.value;
  return { value: out };
}

async function respondLead(res, status, lead, { saved = true } = {}) {
  const [l] = await formatMany([lead], formatLead, { userFields: ['createdBy', 'updatedBy', 'assignedTo'], hotels: true });
  return saved ? sendSaved(res, status, 'lead', l) : res.status(status).json({ lead: l });
}

function lastDayOfMonth(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
}

/** GET /hotel/leads?status&assignedTo&hotelId&month&startDate&endDate → { data, summary } */
exports.listLeads = async (req, res) => {
  try {
    const q = req.query;
    const query = {};
    if (q.status) {
      if (!LEAD_STATUSES.includes(q.status)) return bad(res, `status must be one of ${LEAD_STATUSES.join(', ')}`);
      query.status = q.status;
    }
    if (q.assignedTo) {
      if (!isObjectId(q.assignedTo)) return bad(res, 'assignedTo is not valid');
      query.assignedTo = q.assignedTo;
    }
    if (q.hotelId) {
      if (!isObjectId(q.hotelId)) return bad(res, 'hotelId is not valid');
      query.hotelId = q.hotelId;
    }
    // An explicit range wins over month. Any date filter excludes leads without a startDate.
    let from = null;
    let to = null;
    if (q.startDate || q.endDate) {
      if (q.startDate && !isValidYmd(q.startDate)) return bad(res, 'startDate must be YYYY-MM-DD');
      if (q.endDate && !isValidYmd(q.endDate)) return bad(res, 'endDate must be YYYY-MM-DD');
      from = q.startDate || null;
      to = q.endDate || null;
    } else if (q.month) {
      if (!MONTH_RE.test(q.month)) return bad(res, 'month must be YYYY-MM');
      from = `${q.month}-01`;
      to = lastDayOfMonth(q.month);
    }
    if (from || to) {
      query.startDate = { $type: 'string' };
      if (from) query.startDate.$gte = from;
      if (to) query.startDate.$lte = to;
    }
    const leads = await HotelLead.find(query).sort({ createdAt: -1, _id: -1 }).lean().maxTimeMS(QUERY_MAX_MS);
    const data = await formatMany(leads, formatLead, { userFields: ['createdBy', 'updatedBy', 'assignedTo'], hotels: true });
    return res.status(STATUS.SUCCESS).json({ data, summary: leadSummary(leads) });
  } catch (error) {
    return serverError(res, 'listLeads', error);
  }
};

async function findLead(res, id) {
  if (!isObjectId(id)) {
    notFound(res, 'Lead not found');
    return null;
  }
  const l = await HotelLead.findById(id).lean();
  if (!l) notFound(res, 'Lead not found');
  return l;
}

/** GET /hotel/leads/:id */
exports.getLead = async (req, res) => {
  try {
    const lead = await findLead(res, req.params.id);
    if (!lead) return;
    return respondLead(res, STATUS.SUCCESS, lead, { saved: false });
  } catch (error) {
    return serverError(res, 'getLead', error);
  }
};

/** POST /hotel/leads */
exports.createLead = async (req, res) => {
  try {
    const built = await readLead(req.body || {});
    if (built.error) return bad(res, built.error);
    const me = req.hotelUser.objectId;
    const lead = await HotelLead.create({ ...built.value, createdBy: me, updatedBy: me });
    return respondLead(res, STATUS.CREATED, lead.toObject());
  } catch (error) {
    return serverError(res, 'createLead', error);
  }
};

/** PUT /hotel/leads/:id (any MEMBER). Fields left out keep their value. */
exports.updateLead = async (req, res) => {
  try {
    const lead = await findLead(res, req.params.id);
    if (!lead) return;
    const built = await readLead(req.body || {}, lead);
    if (built.error) return bad(res, built.error);
    const updated = await HotelLead.findByIdAndUpdate(
      lead._id,
      { $set: { ...built.value, updatedBy: req.hotelUser.objectId } },
      { new: true }
    ).lean();
    if (!updated) return notFound(res, 'Lead not found');
    return respondLead(res, STATUS.SUCCESS, updated);
  } catch (error) {
    return serverError(res, 'updateLead', error);
  }
};

/** DELETE /hotel/leads/:id (any MEMBER) */
exports.deleteLead = async (req, res) => {
  try {
    const lead = await findLead(res, req.params.id);
    if (!lead) return;
    await HotelLead.deleteOne({ _id: lead._id });
    return res.status(STATUS.SUCCESS).json({ message: 'Lead deleted', id: String(lead._id) });
  } catch (error) {
    return serverError(res, 'deleteLead', error);
  }
};

module.exports.leadSummary = leadSummary;
