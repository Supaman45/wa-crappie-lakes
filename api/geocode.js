import { json, fail } from './_util.js';

const UA = 'PNW-Fish-Camp/3.14 (https://wafishfinder.app)';

/** Resolve a US ZIP or a place name inside Washington or Oregon to a point. Runs server side so the geocoders see a proper User-Agent. */
export default async function handler(req, res) {
  try {
    const q = String(req.query?.q || '').trim();
    if (!q) return fail(res, new Error('q required'), 400);
    if (/^\d{5}$/.test(q)) {
      const r = await fetch(`https://api.zippopotam.us/us/${q}`, { headers: { 'User-Agent': UA } });
      if (!r.ok) return fail(res, new Error('ZIP not found'), 404);
      const j = await r.json();
      const p = j.places?.[0];
      if (!p) return fail(res, new Error('ZIP not found'), 404);
      return json(res, { lat: parseFloat(p.latitude), lng: parseFloat(p.longitude), label: `${p['place name']}, ${p['state abbreviation']} ${q}` }, 7 * 24 * 3600);
    }
    // Box covers Washington and Oregon (left, top, right, bottom). It was Washington only until v3.14.1, which left "Bend" unfindable.
    // The box also takes in a strip of Idaho, so the state on each hit decides, not the box.
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&addressdetails=1&countrycodes=us&viewbox=-124.9,49.1,-116.4,41.9&bounded=1&q=${encodeURIComponent(q)}`;
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', 'Accept-Language': 'en' } });
    if (!r.ok) return fail(res, new Error('geocoder ' + r.status), 502);
    const j = await r.json();
    const hit = (Array.isArray(j) ? j : []).find(h => h?.address?.state === 'Washington' || h?.address?.state === 'Oregon');
    if (!hit) return fail(res, new Error(`No place called "${q}" in Washington or Oregon`), 404);
    // Salem, Vancouver and Aurora exist on both sides of the Columbia, so an Oregon hit says so.
    const name = (hit.name || hit.display_name || q).split(',')[0];
    json(res, { lat: parseFloat(hit.lat), lng: parseFloat(hit.lon), label: hit.address.state === 'Oregon' ? `${name}, OR` : name }, 7 * 24 * 3600);
  } catch (e) { fail(res, e); }
}
