/**
 * MOUJA TAGHAZOUT - Public Booking API (Google Apps Script)
 * ---------------------------------------------------------
 * Receives booking requests from the website intermediary and appends them
 * to the "Reservations" sheet. No public read/update/delete endpoints.
 *
 * Script Properties required:
 *   SHEET_ID   - Google Sheet ID
 *   API_SECRET - shared secret (min 32 chars), sent as X-Api-Secret header
 */

var SHEET_NAME = 'Reservations';
var STATUS_NEW = 'Nouveau';
var MAX_BODY_BYTES = 12000;
var MAX_STRING_LENGTHS = {
  requestId: 64,
  name: 120,
  email: 254,
  travelDates: 120,
  packageId: 120,
  packageName: 200,
  accommodationId: 120,
  accommodationName: 200,
  message: 3000,
  sourcePage: 300,
  sourceUrl: 500,
  honeypot: 0
};

var HEADERS = [
  'request_id',
  'received_at',
  'status',
  'last_modified_at',
  'name',
  'email',
  'travel_dates',
  'package_id',
  'package_name',
  'accommodation_id',
  'accommodation_name',
  'message',
  'source_page',
  'source_url',
  'notes_internal'
];

function doGet() {
  return jsonResponse_(405, {
    ok: false,
    error: 'method_not_allowed',
    message: 'Method not allowed.'
  });
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    if (!e || !e.postData || typeof e.postData.contents !== 'string') {
      return jsonResponse_(400, { ok: false, error: 'invalid_request', message: 'Invalid request body.' });
    }

    var raw = e.postData.contents;
    if (raw.length > MAX_BODY_BYTES) {
      return jsonResponse_(413, { ok: false, error: 'payload_too_large', message: 'Request is too large.' });
    }

    var payload;
    try {
      payload = JSON.parse(raw);
    } catch (parseErr) {
      return jsonResponse_(400, { ok: false, error: 'invalid_json', message: 'Invalid JSON payload.' });
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return jsonResponse_(400, { ok: false, error: 'invalid_payload', message: 'Invalid payload.' });
    }

    var authError = authenticate_(e);
    if (authError) return authError;

    var validation = validatePayload_(payload);
    if (!validation.ok) {
      return jsonResponse_(400, { ok: false, error: 'validation_error', message: validation.message });
    }
    var data = validation.data;

    // Honeypot: silently accept to avoid tipping off bots.
    if (data.honeypot) {
      return jsonResponse_(200, { ok: true, id: data.requestId, duplicate: false, ignored: true });
    }

    lock.waitLock(15000);
    locked = true;

    var sheet = getSheet_();
    ensureHeaders_(sheet);

    var existing = findRowByRequestId_(sheet, data.requestId);
    if (existing.rowIndex > 0) {
      if (existing.fingerprint === fingerprint_(data)) {
        return jsonResponse_(200, { ok: true, id: data.requestId, duplicate: true });
      }
      return jsonResponse_(409, {
        ok: false,
        error: 'duplicate_conflict',
        message: 'This request identifier was already used with different data.'
      });
    }

    var now = new Date();
    var row = [
      data.requestId,
      now,
      STATUS_NEW,
      now,
      data.name,
      data.email,
      data.travelDates,
      data.packageId,
      data.packageName,
      data.accommodationId,
      data.accommodationName,
      data.message,
      data.sourcePage,
      data.sourceUrl,
      '' // notes_internal
    ].map(sanitizeCellValue_);

    sheet.appendRow(row);

    return jsonResponse_(200, { ok: true, id: data.requestId, duplicate: false });
  } catch (err) {
    console.error('doPost error: ' + (err && err.stack ? err.stack : err));
    return jsonResponse_(500, { ok: false, error: 'server_error', message: 'Unable to process the request.' });
  } finally {
    if (locked) {
      try { lock.releaseLock(); } catch (releaseErr) { /* ignore */ }
    }
  }
}

function authenticate_(e) {
  var props = PropertiesService.getScriptProperties();
  var expected = (props.getProperty('API_SECRET') || '').trim();
  if (!expected || expected.length < 32) {
    console.error('API_SECRET is missing or too short.');
    return jsonResponse_(503, { ok: false, error: 'service_unavailable', message: 'Service is not configured.' });
  }

  var provided = getHeader_(e, 'x-api-secret');
  if (!provided || !safeEquals_(provided, expected)) {
    return jsonResponse_(401, { ok: false, error: 'unauthorized', message: 'Unauthorized.' });
  }
  return null;
}

function getHeader_(e, name) {
  if (!e) return '';
  var lower = name.toLowerCase();
  // Apps Script may expose headers in different casings depending on runtime.
  if (e.headers) {
    if (e.headers[name]) return String(e.headers[name]);
    if (e.headers[lower]) return String(e.headers[lower]);
    var upper = lower.split('-').map(function (p) { return p.charAt(0).toUpperCase() + p.slice(1); }).join('-');
    if (e.headers[upper]) return String(e.headers[upper]);
    // Case-insensitive scan
    for (var k in e.headers) {
      if (String(k).toLowerCase() === lower) return String(e.headers[k]);
    }
  }
  // Fallback: some deployments pass parameters
  if (e.parameter && e.parameter[name]) return String(e.parameter[name]);
  return '';
}

function safeEquals_(a, b) {
  var sa = String(a);
  var sb = String(b);
  if (sa.length !== sb.length) return false;
  var out = 0;
  for (var i = 0; i < sa.length; i++) {
    out |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return out === 0;
}

function validatePayload_(payload) {
  var requestId = asString_(payload.requestId).trim();
  var name = asString_(payload.name).trim();
  var email = asString_(payload.email).trim().toLowerCase();
  var travelDates = asString_(payload.travelDates).trim();
  var packageId = asString_(payload.packageId).trim();
  var packageName = asString_(payload.packageName).trim();
  var accommodationId = asString_(payload.accommodationId).trim();
  var accommodationName = asString_(payload.accommodationName).trim();
  var message = asString_(payload.message).trim();
  var sourcePage = asString_(payload.sourcePage).trim();
  var sourceUrl = asString_(payload.sourceUrl).trim();
  var honeypot = asString_(payload.website).trim(); // honeypot field name

  if (honeypot.length > MAX_STRING_LENGTHS.honeypot) {
    return { ok: true, data: { requestId: requestId || Utilities.getUuid(), honeypot: '1' } };
  }

  if (!isUuid_(requestId)) return { ok: false, message: 'Invalid request identifier.' };
  if (!name || name.length > MAX_STRING_LENGTHS.name) return { ok: false, message: 'A valid name is required.' };
  if (!isValidName_(name)) return { ok: false, message: 'A valid name is required.' };
  if (!email || email.length > MAX_STRING_LENGTHS.email || !isValidEmail_(email)) return { ok: false, message: 'A valid email is required.' };
  if (travelDates.length > MAX_STRING_LENGTHS.travelDates) return { ok: false, message: 'Travel dates value is too long.' };
  if (!isValidTravelDates_(travelDates)) return { ok: false, message: 'Travel dates contain invalid characters.' };

  var allowedPackageIds = {
    'starter-surfer': 'Taghazout Surf School — Beginner & Intermediate Surf Camp Morocco',
    'wave-warrior': 'Taghazout Surf Guiding — Advanced Surf Camp Morocco',
    'nomad-zen': 'Surf & Yoga Retreat Taghazout — Morocco Surf Camp with Yoga',
    'digital-nomad': 'Digital Nomad Surf Stay — Long-Term Surf Camp in Taghazout',
    'couples-getaway': 'Couples Surf Getaway — Surf & Stay Package for Two in Morocco',
    'group-week': 'Group Surf Week — Surf Camp for Friends, Students & Teams'
  };

  if (packageId) {
    if (!allowedPackageIds[packageId]) return { ok: false, message: 'Selected package is not valid.' };
    // Normalize package name server-side
    packageName = allowedPackageIds[packageId];
  } else {
    packageName = '';
  }

  var allowedAccommodationIds = {
    'A01': 'Surf Apartment 1',
    'A02': 'Surf Apartment 2',
    'A03': 'Surf Apartment 3',
    'A05': 'Surf Apartment 5',
    'A06': 'Surf Apartment 6',
    'A07': 'Surf Room 7',
    'A08': 'Surf Room 8',
    'A09': 'Surf Apartment 9',
    'A10': 'Surf Apartment 10',
    'A11': 'Surf Apartment 11',
    'A12': 'Surf Apartment 12',
    'A13': 'Surf Apartment 13',
    'A14': 'Surf Apartment 14'
  };

  if (accommodationId) {
    if (!allowedAccommodationIds[accommodationId]) return { ok: false, message: 'Selected accommodation is not valid.' };
    accommodationName = allowedAccommodationIds[accommodationId];
  } else {
    accommodationName = '';
  }

  if (message.length > MAX_STRING_LENGTHS.message) return { ok: false, message: 'Message is too long.' };
  if (sourcePage.length > MAX_STRING_LENGTHS.sourcePage) return { ok: false, message: 'Invalid source page.' };
  if (sourceUrl.length > MAX_STRING_LENGTHS.sourceUrl) return { ok: false, message: 'Invalid source URL.' };
  if (sourcePage && !isSafeSourcePath_(sourcePage)) return { ok: false, message: 'Invalid source page.' };
  if (sourceUrl && !isSafeSourceUrl_(sourceUrl)) return { ok: false, message: 'Invalid source URL.' };

  return {
    ok: true,
    data: {
      requestId: requestId,
      name: name,
      email: email,
      travelDates: travelDates,
      packageId: packageId,
      packageName: packageName,
      accommodationId: accommodationId,
      accommodationName: accommodationName,
      message: message,
      sourcePage: sourcePage,
      sourceUrl: sourceUrl,
      honeypot: honeypot
    }
  };
}

function asString_(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && isFinite(value)) return String(value);
  return '';
}

function isUuid_(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isValidEmail_(email) {
  return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(email);
}

function isValidName_(name) {
  // Allow letters (incl. accented), spaces, apostrophes, hyphens, dots.
  return /^[A-Za-zÀ-ÖØ-öø-ÿĀ-žȘșȚț' .\-]{2,120}$/.test(name);
}

function isValidTravelDates_(value) {
  if (!value) return true;
  // Allow common date/range characters; block control chars / markup.
  return /^[A-Za-z0-9À-ÖØ-öø-ÿ\s,.\-\/()]+$/.test(value);
}

function isSafeSourcePath_(value) {
  return /^\/[A-Za-z0-9\-._~\/?=&%]*$/.test(value) && value.indexOf('//') === -1;
}

function isSafeSourceUrl_(value) {
  return /^https:\/\/(www\.)?moujasurftaghazout\.com(\/[A-Za-z0-9\-._~\/?=&%#]*)?$/.test(value);
}

function getSheet_() {
  var props = PropertiesService.getScriptProperties();
  var sheetId = (props.getProperty('SHEET_ID') || '').trim();
  if (!sheetId) throw new Error('SHEET_ID is not configured.');
  var ss = SpreadsheetApp.openById(sheetId);
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error('Reservations sheet not found. Run setup().');
  return sheet;
}

function ensureHeaders_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), HEADERS.length);
  var current = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  for (var i = 0; i < HEADERS.length; i++) {
    if (String(current[i] || '').trim() !== HEADERS[i]) {
      throw new Error('Sheet headers do not match the expected schema.');
    }
  }
}

function findRowByRequestId_(sheet, requestId) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return { rowIndex: -1, fingerprint: '' };
  // request_id is column 1
  var values = sheet.getRange(2, 1, lastRow - 1, 15).getValues();
  for (var i = 0; i < values.length; i++) {
    if (String(values[i][0]) === requestId) {
      var row = values[i];
      var fp = fingerprint_({
        requestId: String(row[0] || ''),
        name: String(row[4] || ''),
        email: String(row[5] || '').toLowerCase(),
        travelDates: String(row[6] || ''),
        packageId: String(row[7] || ''),
        packageName: String(row[8] || ''),
        accommodationId: String(row[9] || ''),
        accommodationName: String(row[10] || ''),
        message: String(row[11] || ''),
        sourcePage: String(row[12] || ''),
        sourceUrl: String(row[13] || '')
      });
      return { rowIndex: i + 2, fingerprint: fp };
    }
  }
  return { rowIndex: -1, fingerprint: '' };
}

function fingerprint_(data) {
  var parts = [
    data.requestId,
    data.name,
    data.email,
    data.travelDates,
    data.packageId,
    data.packageName,
    data.accommodationId,
    data.accommodationName,
    data.message,
    data.sourcePage,
    data.sourceUrl
  ];
  return parts.map(function (p) { return String(p || ''); }).join('|');
}

function sanitizeCellValue_(value) {
  if (value instanceof Date) return value;
  if (value === null || value === undefined) return '';
  var str = String(value);
  // Prevent spreadsheet formula injection.
  if (/^[\t\r\n ]*[=+\-@]/.test(str)) {
    return "'" + str;
  }
  // Also neutralize leading tab/CR in control chars
  return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

function jsonResponse_(statusCode, body) {
  // ContentService TextOutput doesn't allow setting HTTP status codes directly.
  // We include status in body; the intermediary validates body.ok.
  var output = ContentService.createTextOutput(JSON.stringify(body));
  output.setMimeType(ContentService.MimeType.JSON);
  return output;
}
