/**
 * Hotels section rules. Contract: Routes/Hotel/HOTEL_CONTRACT.md
 *
 * THE access rule lives here (hotelAccessOf / loadHotelAccess); never re-implement it.
 *   VIEWER  role OWNER
 *   MEMBER  user.hotelAccess === true and role is not ADMIN or OWNER
 *   NONE    everyone else, including ADMIN
 * Role and hotelAccess always come from the database, never from the token or the e-mail.
 */
const User = require('../Modals/User');
const { displayName } = require('./reviewerAccess');

const ACCESS = Object.freeze({ MEMBER: 'MEMBER', VIEWER: 'VIEWER', NONE: 'NONE' });

/** @param {{ role: string, hotelAccess?: boolean }} user */
function hotelAccessOf(user) {
  if (!user) return ACCESS.NONE;
  if (user.role === 'OWNER') return ACCESS.VIEWER;
  if (user.role === 'ADMIN') return ACCESS.NONE;
  return user.hotelAccess === true ? ACCESS.MEMBER : ACCESS.NONE;
}

/**
 * @returns {Promise<null | { id, objectId, name, role, access }>} null when the user does not
 *          exist, is inactive or archived.
 */
async function loadHotelAccess(userId) {
  const user = await User.findById(userId)
    .select('first_name last_name role hotelAccess is_active is_archived')
    .lean();
  if (!user || user.is_active === false || user.is_archived === true) return null;
  return {
    id: String(user._id),
    objectId: user._id,
    name: displayName(user),
    role: user.role,
    access: hotelAccessOf(user),
  };
}

/** "  Grand   Palace " → "grand palace" */
function hotelNameKey(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const KEY_ROOT = 'hotels/';
const MB = 1024 * 1024;
const UPLOAD_URL_EXPIRES_IN = 900;
const DOWNLOAD_URL_EXPIRES_IN = 300;

/**
 * Allowed extensions per kind, each with the Content-Types a browser may report for it.
 * application/octet-stream is accepted for every extension (browsers send it, or nothing,
 * for types they don't know, e.g. .srt, .vtt, .m4a on some systems).
 */
const T = {
  pdf: ['application/pdf'],
  doc: ['application/msword'],
  docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  xls: ['application/vnd.ms-excel'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ppt: ['application/vnd.ms-powerpoint'],
  pptx: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  csv: ['text/csv', 'application/csv', 'text/plain', 'application/vnd.ms-excel'],
  txt: ['text/plain'],
  jpg: ['image/jpeg', 'image/jpg'],
  jpeg: ['image/jpeg', 'image/jpg'],
  png: ['image/png'],
  webp: ['image/webp'],
  vtt: ['text/vtt', 'text/plain'],
  srt: ['application/x-subrip', 'text/srt', 'text/plain'],
  mp3: ['audio/mpeg', 'audio/mp3', 'audio/mpeg3', 'audio/x-mpeg-3'],
  m4a: ['audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac'],
  wav: ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'],
  aac: ['audio/aac', 'audio/x-aac', 'audio/aacp'],
  ogg: ['audio/ogg', 'application/ogg', 'audio/vorbis'],
};

const FILE_KINDS = {
  DOCUMENT: { exts: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'txt', 'jpg', 'jpeg', 'png', 'webp'], maxBytes: 20 * MB },
  TRANSCRIPT: { exts: ['txt', 'pdf', 'doc', 'docx', 'vtt', 'srt'], maxBytes: 20 * MB },
  AUDIO: { exts: ['mp3', 'm4a', 'wav', 'aac', 'ogg'], maxBytes: 200 * MB },
};

function fileExt(name) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

/**
 * Checks kind, extension, Content-Type and size. Returns null when fine, else a message.
 * @param {{ name: string, contentType: string, size: number, kind: string }} f
 */
function checkFileRules({ name, contentType, size, kind }) {
  const rule = FILE_KINDS[kind];
  if (!rule) return 'kind must be DOCUMENT, TRANSCRIPT or AUDIO';
  const ext = fileExt(name);
  if (!rule.exts.includes(ext)) return `A ${kind.toLowerCase()} must be one of: ${rule.exts.join(', ')}`;
  const ct = String(contentType || '').toLowerCase();
  if (ct !== 'application/octet-stream' && !T[ext].includes(ct)) return `Content type ${contentType || '(empty)'} does not match .${ext}`;
  if (!Number.isInteger(size) || size <= 0) return 'size must be a positive whole number of bytes';
  if (size > rule.maxBytes) return `A ${kind.toLowerCase()} can be at most ${rule.maxBytes / MB} MB`;
  return null;
}

function userPrefix(userId) {
  return `${KEY_ROOT}${userId}/`;
}

/** Keeps the name readable but safe inside an S3 key. */
function safeFileName(name) {
  const base = String(name || 'file').split(/[\\/]/).pop();
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[-.]+/, '').slice(-100);
  return cleaned || 'file';
}

/**
 * Meeting type of a meeting or calendar entry (MEETING_TYPE_BACKEND.md).
 * Records saved before the field existed have none; they are never auto-filled.
 */
const MEETING_TYPES = ['CLIENT', 'HOTEL'];
const MEETING_TYPE_MESSAGE = 'Choose client meeting or hotel meeting.';

/**
 * Reads `meetingType` from a create/update body.
 * Not sent (undefined/null): keeps the stored value on update, "no type" on create
 * (old cached apps don't send it yet; make it required on create once they are gone).
 * Anything else must be CLIENT or HOTEL.
 * → { value } (value undefined = leave as is) or { error }
 */
function readMeetingType(body) {
  const v = body?.meetingType;
  if (v === undefined || v === null) return { value: undefined };
  if (!MEETING_TYPES.includes(v)) return { error: MEETING_TYPE_MESSAGE };
  return { value: v };
}

module.exports = {
  ACCESS,
  MEETING_TYPES,
  MEETING_TYPE_MESSAGE,
  readMeetingType,
  hotelAccessOf,
  loadHotelAccess,
  hotelNameKey,
  KEY_ROOT,
  FILE_KINDS,
  UPLOAD_URL_EXPIRES_IN,
  DOWNLOAD_URL_EXPIRES_IN,
  fileExt,
  checkFileRules,
  userPrefix,
  safeFileName,
};
