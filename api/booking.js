/**
 * Server-side intermediary for booking requests (Vercel Serverless Function).
 * Keeps BOOKING_API_SECRET off the client. For other hosts, adapt this handler
 * to an equivalent serverless/worker endpoint (see integrations README).
 *
 * Env vars (server-side only):
 *   BOOKING_API_URL    - Google Apps Script public API Web App URL
 *   BOOKING_API_SECRET - shared secret (min 32 chars)
 */

const ALLOWED_ORIGINS = new Set([
  'https://moujasurftaghazout.com',
  'https://www.moujasurftaghazout.com',
  'http://localhost:8231',
  'http://127.0.0.1:8231',
]);

const ALLOWED_PACKAGE_IDS = new Set([
  'starter-surfer',
  'wave-warrior',
  'nomad-zen',
  'digital-nomad',
  'couples-getaway',
  'group-week',
]);

const ALLOWED_ACCOMMODATION_IDS = new Set([
  'A01','A02','A03','A05','A06','A07','A08','A09','A10','A11','A12','A13','A14',
]);

const MAX_BODY_BYTES = 12000;

function json(res, status, body) {
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(JSON.stringify(body));
}

function getOrigin(req) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) return origin;
  // Same-origin requests may omit Origin; allow when host matches.
  const host = req.headers.host || '';
  if (host === 'moujasurftaghazout.com' || host === 'www.moujasurftaghazout.com') {
    return `https://${host}`;
  }
  if (host.startsWith('localhost:') || host.startsWith('127.0.0.1:')) {
    return `http://${host}`;
  }
  return '';
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

function asString(value) {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function isValidEmail(email) {
  return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(email);
}

function isValidName(name) {
  return /^[A-Za-zÀ-ÖØ-öø-ÿĀ-žȘșȚț' .\-]{2,120}$/.test(name);
}

function isValidTravelDates(value) {
  if (!value) return true;
  return /^[A-Za-z0-9À-ÖØ-öø-ÿ\s,.\-\/()]{0,120}$/.test(value);
}

function isSafeSourcePath(value) {
  return /^\/[A-Za-z0-9\-._~\/?=&%]*$/.test(value) && !value.includes('//');
}

function isSafeSourceUrl(value) {
  return /^https:\/\/(www\.)?moujasurftaghazout\.com(\/[A-Za-z0-9\-._~\/?=&%#]*)?$/.test(value);
}

function isAppsScriptEndpoint(url) {
  return url.protocol === 'https:' && url.host === 'script.google.com' && url.pathname.endsWith('/exec');
}

function isAppsScriptContentUrl(url) {
  return url.protocol === 'https:' && url.host === 'script.googleusercontent.com';
}

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function upstreamDiagnostic(response) {
  const contentType = (response.headers.get('content-type') || '').split(';')[0].trim();
  return {
    upstreamStatus: response.status,
    contentType: contentType || 'unknown',
  };
}

function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    if (req.body.length > MAX_BODY_BYTES) throw new Error('payload_too_large');
    return JSON.parse(req.body);
  }
  return null;
}

function validate(payload) {
  const data = {
    requestId: asString(payload.requestId).trim(),
    name: asString(payload.name).trim(),
    email: asString(payload.email).trim().toLowerCase(),
    travelDates: asString(payload.travelDates).trim(),
    packageId: asString(payload.packageId).trim(),
    packageName: asString(payload.packageName).trim(),
    accommodationId: asString(payload.accommodationId).trim(),
    accommodationName: asString(payload.accommodationName).trim(),
    message: asString(payload.message).trim(),
    sourcePage: asString(payload.sourcePage).trim(),
    sourceUrl: asString(payload.sourceUrl).trim(),
    website: asString(payload.website).trim(), // honeypot
  };

  if (data.website) return { ok: true, honeypot: true, data };
  if (!isUuid(data.requestId)) return { ok: false, message: 'Invalid request.' };
  if (!data.name || data.name.length > 120 || !isValidName(data.name)) return { ok: false, message: 'A valid name is required.' };
  if (!data.email || data.email.length > 254 || !isValidEmail(data.email)) return { ok: false, message: 'A valid email is required.' };
  if (!isValidTravelDates(data.travelDates)) return { ok: false, message: 'Travel dates contain invalid characters.' };
  if (data.message.length > 3000) return { ok: false, message: 'Message is too long.' };
  if (data.packageId && !ALLOWED_PACKAGE_IDS.has(data.packageId)) return { ok: false, message: 'Selected package is not valid.' };
  if (data.accommodationId && !ALLOWED_ACCOMMODATION_IDS.has(data.accommodationId)) return { ok: false, message: 'Selected accommodation is not valid.' };
  if (data.sourcePage && (!isSafeSourcePath(data.sourcePage) || data.sourcePage.length > 300)) return { ok: false, message: 'Invalid source.' };
  if (data.sourceUrl && (!isSafeSourceUrl(data.sourceUrl) || data.sourceUrl.length > 500)) return { ok: false, message: 'Invalid source.' };
  // Do not trust client-sent names; the GAS API normalizes them too.
  return { ok: true, honeypot: false, data };
}

export default async function handler(req, res) {
  const origin = getOrigin(req);
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    return json(res, 405, { ok: false, error: 'method_not_allowed', message: 'Method not allowed.' });
  }

  // Require same-site origin in production.
  const reqOrigin = req.headers.origin || '';
  if (reqOrigin && !ALLOWED_ORIGINS.has(reqOrigin)) {
    return json(res, 403, { ok: false, error: 'forbidden', message: 'Forbidden.' });
  }

  const apiUrl = (process.env.BOOKING_API_URL || '').trim();
  const apiSecret = (process.env.BOOKING_API_SECRET || '').trim();
  if (!apiUrl || !apiSecret || apiSecret.length < 32) {
    return json(res, 503, { ok: false, error: 'service_unavailable', message: 'Booking service is not configured.' });
  }

  let payload;
  try {
    const rawLen = req.headers['content-length'] ? Number(req.headers['content-length']) : 0;
    if (rawLen && rawLen > MAX_BODY_BYTES) {
      return json(res, 413, { ok: false, error: 'payload_too_large', message: 'Request is too large.' });
    }
    payload = readBody(req);
  } catch (err) {
    return json(res, 400, { ok: false, error: 'invalid_json', message: 'Invalid request body.' });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return json(res, 400, { ok: false, error: 'invalid_payload', message: 'Invalid request body.' });
  }

  const validation = validate(payload);
  if (!validation.ok) {
    return json(res, 400, { ok: false, error: 'validation_error', message: validation.message });
  }

  // Honeypot: accept silently.
  if (validation.honeypot) {
    return json(res, 200, { ok: true, id: validation.data.requestId || null, duplicate: false });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    let endpoint;
    try { endpoint = new URL(apiUrl); } catch {
      return json(res, 503, { ok: false, error: 'service_unavailable', message: 'Booking service is not configured.' });
    }
    if (!isAppsScriptEndpoint(endpoint)) {
      return json(res, 503, { ok: false, error: 'service_unavailable', message: 'Booking service is not configured.' });
    }

    const initial = await fetch(endpoint.toString(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
      },
      // Server-to-server only: the secret never comes from the browser.
      body: JSON.stringify({ ...validation.data, apiSecret }),
      signal: controller.signal,
      redirect: 'manual',
    });

    let upstream = initial;
    let text = '';

    if (initial.status >= 300 && initial.status < 400) {
      const location = initial.headers.get('Location') || '';
      let contentUrl = null;
      try { contentUrl = new URL(location, endpoint); } catch { contentUrl = null; }
      if (!contentUrl || !isAppsScriptContentUrl(contentUrl)) {
        return json(res, 502, { ok: false, error: 'upstream_error', message: 'Booking service returned an invalid response.', ...upstreamDiagnostic(initial), responseFormat: 'redirect' });
      }

      const delays = [0, 400, 1000];
      for (let attempt = 0; attempt < delays.length; attempt++) {
        if (delays[attempt]) await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
        upstream = await fetch(contentUrl.toString(), {
          method: 'GET',
          redirect: 'manual',
          signal: controller.signal,
        });
        text = await upstream.text();
        if (parseJsonObject(text)) break;
      }
    } else {
      text = await initial.text();
    }

    const result = parseJsonObject(text);
    if (!result) {
      // Safe diagnostic: never log the URL, request/response body, or secret.
      console.warn('Booking API returned non-object JSON or invalid JSON', {
        status: upstream.status,
        contentType: upstream.headers.get('content-type') || '',
        redirected: upstream.redirected,
      });
      return json(res, 502, { ok: false, error: 'upstream_error', message: 'Booking service returned an invalid response.', ...upstreamDiagnostic(upstream) });
    }

    if (!upstream.ok || !result.ok) {
      const status = result.ok === false && upstream.ok ? 400 : Math.min(Math.max(upstream.status || 500, 400), 599);
      return json(res, status, {
        ok: false,
        error: result.error || 'upstream_error',
        message: result.message || 'Unable to submit the booking request.',
        ...upstreamDiagnostic(upstream),
      });
    }

    return json(res, 200, { ok: true, id: result.id || validation.data.requestId, duplicate: !!result.duplicate });
  } catch (err) {
    const isTimeout = err && err.name === 'AbortError';
    return json(res, isTimeout ? 504 : 502, {
      ok: false,
      error: isTimeout ? 'timeout' : 'upstream_error',
      message: isTimeout ? 'The booking service timed out. Please try again.' : 'Unable to submit the booking request.',
    });
  } finally {
    clearTimeout(timeout);
  }
}
