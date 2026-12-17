/**
 * Cloudflare Worker entrypoint (GitHub/Workers deployment).
 * Handles POST /api/booking and serves static Astro assets for everything else.
 */
import { handleBookingRequest } from './functions/api/_booking-core.js';

function withNoStore(response) {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  headers.set('Pragma', 'no-cache');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/api/booking' || url.pathname === '/api/booking/') {
      return handleBookingRequest(request, env);
    }

    if (env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      const assetResponse = await env.ASSETS.fetch(request);
      if (url.pathname.startsWith('/api/')) {
        return withNoStore(assetResponse);
      }
      return assetResponse;
    }

    return new Response('Not Found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
  },
};
