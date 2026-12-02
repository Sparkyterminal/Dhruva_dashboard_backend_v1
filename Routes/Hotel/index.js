const express = require('express');
const router = express.Router();
const isAuth = require('../../authentication/is-auth');
const c = require('../../Controlers/Hotel');

// Hotels section. Contract: Routes/Hotel/HOTEL_CONTRACT.md
// Every route: JWT + caller (role, hotelAccess) loaded from the DB.
router.use(isAuth, c.loadHotelUser);

const read = c.requireRead; // MEMBER or VIEWER (Owner)
const member = c.requireMember; // MEMBER only

// Access (§2)
router.get('/me', c.getMe);
router.get('/access', c.requireAdmin, c.getAccessList);
router.put('/access', c.requireAdmin, c.putAccess);
router.get('/members', read, c.getMembers);

// Files (§5)
router.post('/uploads/presign', member, c.presignUpload);
router.get('/uploads/url', read, c.getFileUrl);

// Hotels, contacts, documents (§3.1–3.4)
router.get('/hotels', read, c.listHotels);
router.post('/hotels', member, c.createHotel);
router.get('/hotels/:id/documents', read, c.listDocuments);
router.post('/hotels/:id/documents', member, c.addDocuments);
router.post('/hotels/:id/contacts', member, c.createContact);
router.get('/hotels/:id/notes', read, c.listNotes);
router.post('/hotels/:id/notes', member, c.createNote);
router.get('/hotels/:id', read, c.getHotel);
router.put('/hotels/:id', member, c.updateHotel);
router.delete('/hotels/:id', member, c.deleteHotel);

router.put('/contacts/:contactId', member, c.updateContact);
router.delete('/contacts/:contactId', member, c.deleteContact);

router.delete('/documents/:fileId', member, c.deleteDocument);

// Notes (HOTEL_NOTES_BACKEND.md): edit any MEMBER, delete creator only
router.put('/notes/:noteId', member, c.updateNote);
router.delete('/notes/:noteId', member, c.deleteNote);

// Meetings (§3.5)
router.get('/meetings', read, c.listMeetings);
router.post('/meetings', member, c.createMeeting);
router.get('/meetings/:id', read, c.getMeeting);
router.put('/meetings/:id', member, c.updateMeeting);
router.delete('/meetings/:id', member, c.deleteMeeting);

// Calendar (§3.6)
router.get('/calendar', read, c.listCalendar);
router.post('/calendar', member, c.createEntry);
router.put('/calendar/:id', member, c.updateEntry);
router.delete('/calendar/:id', member, c.deleteEntry);

// Leads (§3.7): members only, the Owner gets 403
router.get('/leads', member, c.listLeads);
router.post('/leads', member, c.createLead);
router.get('/leads/:id', member, c.getLead);
router.put('/leads/:id', member, c.updateLead);
router.delete('/leads/:id', member, c.deleteLead);

module.exports = router;
