/**
 * Hotels section models. Contract: Routes/Hotel/HOTEL_CONTRACT.md
 *
 *   Hotel               → hotels
 *   HotelContact        → hotelcontacts
 *   HotelDocument       → hoteldocuments        (one row per file the hotel owns directly)
 *   HotelMeeting        → hotelmeetings         (files embedded; each file's _id is its fileId)
 *   HotelCalendarEntry  → hotelcalendarentries
 *   HotelLead           → hotelleads
 *   HotelNote           → hotelnotes            (free-text notes, Notes tab)
 *
 * Every record has createdBy/updatedBy (user ids) and createdAt/updatedAt (timestamps).
 */
const mongoose = require('mongoose');
const Schema = mongoose.Schema;
const ObjectId = Schema.Types.ObjectId;

const audit = {
  createdBy: { type: ObjectId, ref: 'user', required: true },
  updatedBy: { type: ObjectId, ref: 'user', required: true },
};

const hotelSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    /** name trimmed, repeated spaces collapsed, lower-cased (server only). */
    nameKey: { type: String, required: true },
    address: { type: String, required: true },
    locationUrl: { type: String, default: '' },
    ...audit,
  },
  { timestamps: true, collection: 'hotels' }
);
hotelSchema.index({ nameKey: 1 }, { unique: true });

const contactSchema = new Schema(
  {
    hotelId: { type: ObjectId, ref: 'Hotel', required: true, index: true },
    name: { type: String, required: true },
    designation: { type: String, default: '' },
    phone: { type: String, default: '' },
    email: { type: String, default: '' },
    ...audit,
  },
  { timestamps: true, collection: 'hotelcontacts' }
);

/** Shared file shape (documents and meeting files). */
const fileFields = {
  key: { type: String, required: true },
  name: { type: String, required: true },
  size: { type: Number, required: true },
  contentType: { type: String, required: true },
  kind: { type: String, enum: ['DOCUMENT', 'TRANSCRIPT', 'AUDIO'], required: true },
  uploadedBy: { type: ObjectId, ref: 'user', required: true },
  uploadedAt: { type: Date, required: true },
};

const documentSchema = new Schema(
  {
    hotelId: { type: ObjectId, ref: 'Hotel', required: true, index: true },
    ...fileFields,
    ...audit,
  },
  { timestamps: true, collection: 'hoteldocuments' }
);
documentSchema.index({ key: 1 }, { unique: true });

const meetingFileSchema = new Schema(fileFields);

const meetingSchema = new Schema(
  {
    hotelId: { type: ObjectId, ref: 'Hotel', required: true },
    title: { type: String, required: true },
    meetingAt: { type: Date, required: true },
    /** CLIENT | HOTEL. Optional on purpose, no default: older records have none (MEETING_TYPE_BACKEND.md). */
    meetingType: { type: String, enum: ['CLIENT', 'HOTEL'] },
    summary: { type: String, default: '' },
    transcript: { type: String, default: '' },
    files: { type: [meetingFileSchema], default: [] },
    ...audit,
  },
  { timestamps: true, collection: 'hotelmeetings' }
);
meetingSchema.index({ hotelId: 1, meetingAt: -1 });
meetingSchema.index({ meetingAt: -1 });
meetingSchema.index({ 'files.key': 1 });

const calendarSchema = new Schema(
  {
    hotelId: { type: ObjectId, ref: 'Hotel', required: true },
    title: { type: String, required: true },
    description: { type: String, default: '' },
    startAt: { type: Date, required: true },
    /** CLIENT | HOTEL. Optional on purpose, no default: older records have none (MEETING_TYPE_BACKEND.md). */
    meetingType: { type: String, enum: ['CLIENT', 'HOTEL'] },
    ...audit,
  },
  { timestamps: true, collection: 'hotelcalendarentries' }
);
calendarSchema.index({ startAt: 1 });
calendarSchema.index({ hotelId: 1, startAt: 1 });

/** Hotel notes (HOTEL_NOTES_BACKEND.md). `text` has NO maximum length on purpose. createdAt is set once by timestamps. */
const noteSchema = new Schema(
  {
    hotelId: { type: ObjectId, ref: 'Hotel', required: true, index: true },
    text: { type: String, required: true },
    ...audit,
  },
  { timestamps: true, collection: 'hotelnotes' }
);

const leadSchema = new Schema(
  {
    hotelId: { type: ObjectId, ref: 'Hotel', required: true, index: true },
    status: { type: String, enum: ['Inprogress', 'Confirmed', 'Cancelled'], required: true },
    assignedTo: { type: ObjectId, ref: 'user', default: null },
    /** YYYY-MM-DD strings (date-only). */
    startDate: { type: String, default: null },
    endDate: { type: String, default: null },
    estimatedBudget: { type: Number, min: 0, required: true },
    converted: { type: Boolean, default: false },
    convertedAt: { type: Date, default: null },
    clientDetails: { type: String, required: true },
    eventTypeDetails: { type: String, required: true },
    notes: { type: String, default: '' },
    ...audit,
  },
  { timestamps: true, collection: 'hotelleads' }
);
leadSchema.index({ startDate: 1 });
leadSchema.index({ createdAt: -1 });

module.exports = {
  Hotel: mongoose.model('Hotel', hotelSchema),
  HotelContact: mongoose.model('HotelContact', contactSchema),
  HotelDocument: mongoose.model('HotelDocument', documentSchema),
  HotelMeeting: mongoose.model('HotelMeeting', meetingSchema),
  HotelCalendarEntry: mongoose.model('HotelCalendarEntry', calendarSchema),
  HotelLead: mongoose.model('HotelLead', leadSchema),
  HotelNote: mongoose.model('HotelNote', noteSchema),
};
