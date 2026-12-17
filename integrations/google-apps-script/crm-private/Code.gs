/**
 * MOUJA TAGHAZOUT - Private CRM (Google Apps Script)
 * --------------------------------------------------
 * Bound to the reservations Google Sheet (or standalone with SHEET_ID).
 * Provides a private admin UI (Index.html) to view and manage reservations.
 *
 * Script Properties required:
 *   SHEET_ID - Google Sheet ID
 *
 * Deploy as Web App:
 *   Execute as: Me
 *   Who has access: Only myself / specific admin users (as per your Workspace)
 */

var SHEET_NAME = 'Reservations';
var PAGE_SIZE = 50;
var STATUS_NEW = 'Nouveau';
var STATUSES = [
  'Nouveau',
  'En cours',
  'Contacté',
  'En attente de confirmation',
  'Confirmé',
  'Annulé',
  'Archivé'
];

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
  return HtmlService.createTemplateFromFile('Index')
    .evaluate()
    .setTitle('MOUJA TAGHAZOUT — CRM Réservations')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/**
 * One-time setup: creates/repairs the Reservations sheet, headers, formatting,
 * and stores SHEET_ID in script properties when bound to a spreadsheet.
 */
function setup() {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }

  // Ensure headers
  var headerRange = sheet.getRange(1, 1, 1, HEADERS.length);
  headerRange.setValues([HEADERS]);

  // Basic formatting
  headerRange.setFontWeight('bold');
  headerRange.setBackground('#E7DDD0');
  headerRange.setFontColor('#3A2418');
  headerRange.setWrap(true);
  sheet.setFrozenRows(1);

  // Column widths (best-effort)
  var widths = [320, 150, 150, 150, 180, 220, 160, 140, 280, 90, 180, 320, 180, 320, 260];
  for (var i = 0; i < widths.length; i++) {
    sheet.setColumnWidth(i + 1, widths[i]);
  }

  // Data validation for status column (C)
  var maxRows = Math.max(sheet.getMaxRows(), 1000);
  var statusRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(STATUSES, true)
    .setAllowInvalid(false)
    .build();
  sheet.getRange(2, 3, maxRows - 1, 1).setDataValidation(statusRule);

  // Protect header row (warning only to avoid blocking owner flows)
  var protections = sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE);
  for (var p = 0; p < protections.length; p++) {
    var prot = protections[p];
    if (prot.getRange().getA1Notation() === 'A1:O1') {
      prot.remove();
    }
  }
  var headerProtection = sheet.getRange(1, 1, 1, HEADERS.length).protect();
  headerProtection.setDescription('Headers');
  headerProtection.setWarningOnly(true);

  // Store SHEET_ID
  var props = PropertiesService.getScriptProperties();
  props.setProperty('SHEET_ID', ss.getId());

  // Trim extra empty columns
  var lastCol = sheet.getLastColumn();
  var maxCols = sheet.getMaxColumns();
  if (maxCols > HEADERS.length) {
    sheet.deleteColumns(HEADERS.length + 1, maxCols - HEADERS.length);
  }

  return { ok: true, sheetId: ss.getId(), sheetName: SHEET_NAME };
}

function getDashboardData(params) {
  try {
    var sheet = getSheet_();
    ensureHeaders_(sheet);
    var p = normalizeListParams_(params);
    var all = readAllRecords_(sheet);
    var stats = computeStats_(all);
    var filtered = applyFilters_(all, p);
    var total = filtered.length;
    var totalPages = Math.max(1, Math.ceil(total / p.pageSize));
    var page = Math.min(p.page, totalPages);
    var start = (page - 1) * p.pageSize;
    var items = filtered.slice(start, start + p.pageSize).map(toClientRecord_);

    return {
      ok: true,
      stats: stats,
      items: items,
      pagination: {
        page: page,
        pageSize: p.pageSize,
        total: total,
        totalPages: totalPages
      },
      statuses: STATUSES
    };
  } catch (err) {
    console.error('getDashboardData error: ' + (err && err.stack ? err.stack : err));
    return { ok: false, error: 'server_error', message: 'Unable to load reservations.' };
  }
}

function getReservation(requestId) {
  try {
    requestId = asString_(requestId).trim();
    if (!requestId) return { ok: false, error: 'invalid_request', message: 'Missing reservation id.' };
    var sheet = getSheet_();
    ensureHeaders_(sheet);
    var found = findRowByRequestId_(sheet, requestId);
    if (found.rowIndex < 0) return { ok: false, error: 'not_found', message: 'Reservation not found.' };
    return { ok: true, item: toClientRecord_(found.record) };
  } catch (err) {
    console.error('getReservation error: ' + (err && err.stack ? err.stack : err));
    return { ok: false, error: 'server_error', message: 'Unable to load the reservation.' };
  }
}

function updateReservation(payload) {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    if (!payload || typeof payload !== 'object') {
      return { ok: false, error: 'invalid_request', message: 'Invalid request.' };
    }
    var requestId = asString_(payload.requestId).trim();
    var status = asString_(payload.status).trim();
    var notes = asString_(payload.notesInternal);
    var expectedLastModifiedAt = asString_(payload.expectedLastModifiedAt).trim();

    if (!requestId) return { ok: false, error: 'invalid_request', message: 'Missing reservation id.' };
    if (STATUSES.indexOf(status) === -1) return { ok: false, error: 'invalid_status', message: 'Invalid status.' };
    if (notes.length > 5000) return { ok: false, error: 'invalid_notes', message: 'Notes are too long.' };

    lock.waitLock(15000);
    locked = true;

    var sheet = getSheet_();
    ensureHeaders_(sheet);
    var found = findRowByRequestId_(sheet, requestId);
    if (found.rowIndex < 0) return { ok: false, error: 'not_found', message: 'Reservation not found.' };

    var currentLast = toIso_(found.record.last_modified_at);
    if (expectedLastModifiedAt && currentLast && expectedLastModifiedAt !== currentLast) {
      return {
        ok: false,
        error: 'conflict',
        message: 'This reservation was modified by someone else. Please refresh and try again.',
        item: toClientRecord_(found.record)
      };
    }

    var now = new Date();
    // Columns: status (3), last_modified_at (4), notes_internal (15)
    sheet.getRange(found.rowIndex, 3, 1, 2).setValues([[status, now]]);
    sheet.getRange(found.rowIndex, 15).setValue(sanitizeCellValue_(notes));

    var updated = readRecordByRow_(sheet, found.rowIndex);
    return { ok: true, item: toClientRecord_(updated) };
  } catch (err) {
    console.error('updateReservation error: ' + (err && err.stack ? err.stack : err));
    return { ok: false, error: 'server_error', message: 'Unable to update the reservation.' };
  } finally {
    if (locked) {
      try { lock.releaseLock(); } catch (releaseErr) { /* ignore */ }
    }
  }
}

function normalizeListParams_(params) {
  var p = params || {};
  var page = parseInt(p.page, 10);
  var pageSize = parseInt(p.pageSize, 10);
  return {
    query: asString_(p.query).trim().toLowerCase(),
    status: asString_(p.status).trim(),
    page: isFinite(page) && page > 0 ? page : 1,
    pageSize: isFinite(pageSize) && pageSize > 0 ? Math.min(pageSize, PAGE_SIZE) : PAGE_SIZE
  };
}

function readAllRecords_(sheet) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  var values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  var records = [];
  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    var rec = rowToRecord_(row, i + 2);
    if (rec.request_id) records.push(rec);
  }
  // Most recent first
  records.sort(function (a, b) {
    var ta = a.received_at instanceof Date ? a.received_at.getTime() : 0;
    var tb = b.received_at instanceof Date ? b.received_at.getTime() : 0;
    return tb - ta;
  });
  return records;
}

function rowToRecord_(row, rowIndex) {
  var rec = { _rowIndex: rowIndex };
  for (var i = 0; i < HEADERS.length; i++) {
    rec[HEADERS[i]] = row[i];
  }
  rec.request_id = asString_(rec.request_id).trim();
  rec.status = asString_(rec.status).trim() || STATUS_NEW;
  return rec;
}

function readRecordByRow_(sheet, rowIndex) {
  var values = sheet.getRange(rowIndex, 1, 1, HEADERS.length).getValues()[0];
  return rowToRecord_(values, rowIndex);
}

function findRowByRequestId_(sheet, requestId) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return { rowIndex: -1, record: null };
  var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (asString_(ids[i][0]).trim() === requestId) {
      var record = readRecordByRow_(sheet, i + 2);
      return { rowIndex: i + 2, record: record };
    }
  }
  return { rowIndex: -1, record: null };
}

function applyFilters_(records, params) {
  var out = [];
  for (var i = 0; i < records.length; i++) {
    var r = records[i];
    if (params.status && r.status !== params.status) continue;
    if (params.query && !matchesQuery_(r, params.query)) continue;
    out.push(r);
  }
  return out;
}

function matchesQuery_(record, q) {
  var hay = [
    record.request_id,
    record.name,
    record.email,
    record.travel_dates,
    record.package_name,
    record.accommodation_name,
    record.message,
    record.status,
    record.source_page
  ].join(' ').toLowerCase();
  return hay.indexOf(q) !== -1;
}

function computeStats_(records) {
  var stats = {
    total: records.length,
    nouveau: 0,
    enCours: 0,
    contacte: 0,
    enAttente: 0,
    confirme: 0,
    annule: 0,
    archive: 0
  };
  for (var i = 0; i < records.length; i++) {
    switch (records[i].status) {
      case 'Nouveau': stats.nouveau++; break;
      case 'En cours': stats.enCours++; break;
      case 'Contacté': stats.contacte++; break;
      case 'En attente de confirmation': stats.enAttente++; break;
      case 'Confirmé': stats.confirme++; break;
      case 'Annulé': stats.annule++; break;
      case 'Archivé': stats.archive++; break;
      default: break;
    }
  }
  return stats;
}

function toClientRecord_(record) {
  return {
    requestId: asString_(record.request_id),
    receivedAt: toIso_(record.received_at),
    receivedAtDisplay: formatDate_(record.received_at),
    status: asString_(record.status) || STATUS_NEW,
    lastModifiedAt: toIso_(record.last_modified_at),
    lastModifiedAtDisplay: formatDate_(record.last_modified_at),
    name: asString_(record.name),
    email: asString_(record.email),
    travelDates: asString_(record.travel_dates),
    packageId: asString_(record.package_id),
    packageName: asString_(record.package_name),
    accommodationId: asString_(record.accommodation_id),
    accommodationName: asString_(record.accommodation_name),
    message: asString_(record.message),
    sourcePage: asString_(record.source_page),
    sourceUrl: asString_(record.source_url),
    notesInternal: asString_(record.notes_internal)
  };
}

function toIso_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return value.toISOString();
  }
  var s = asString_(value).trim();
  return s;
}

function formatDate_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, Session.getScriptTimeZone() || 'UTC', 'yyyy-MM-dd HH:mm');
  }
  return asString_(value);
}

function getSpreadsheet_() {
  var props = PropertiesService.getScriptProperties();
  var sheetId = (props.getProperty('SHEET_ID') || '').trim();
  if (sheetId) {
    return SpreadsheetApp.openById(sheetId);
  }
  // Fallback when script is bound to the spreadsheet
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) {
    props.setProperty('SHEET_ID', active.getId());
    return active;
  }
  throw new Error('SHEET_ID is not configured. Run setup() from a bound script or set SHEET_ID.');
}

function getSheet_() {
  var ss = getSpreadsheet_();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error('Sheet "Reservations" not found. Run setup().');
  return sheet;
}

function ensureHeaders_(sheet) {
  var lastCol = Math.max(sheet.getLastColumn(), HEADERS.length);
  var current = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  for (var i = 0; i < HEADERS.length; i++) {
    if (String(current[i] || '').trim() !== HEADERS[i]) {
      // Attempt lightweight self-heal only if row is empty/missing
      var isEmpty = current.every(function (c) { return String(c || '').trim() === ''; });
      if (isEmpty) {
        sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
        return;
      }
      throw new Error('Sheet headers do not match the expected schema. Run setup().');
    }
  }
}

function asString_(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && isFinite(value)) return String(value);
  if (Object.prototype.toString.call(value) === '[object Date]') return value.toISOString();
  return String(value);
}

function sanitizeCellValue_(value) {
  if (value === null || value === undefined) return '';
  var str = String(value);
  if (/^[\t\r\n ]*[=+\-@]/.test(str)) {
    return "'" + str;
  }
  return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}
