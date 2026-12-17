/**
 * Cloudflare Pages Function: /api/booking
 * Reuses the shared booking handler used by the Cloudflare Worker entrypoint.
 */
import { handleBookingRequest } from './_booking-core.js';

export async function onRequestOptions({ request, env }) {
  return handleBookingRequest(request, env);
}

export async function onRequestPost({ request, env }) {
  return handleBookingRequest(request, env);
}

export function onRequest({ request, env }) {
  return handleBookingRequest(request, env);
}
