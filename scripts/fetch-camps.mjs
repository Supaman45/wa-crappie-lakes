#!/usr/bin/env node
// Builds src/data/camps.json: drive-in campgrounds in Washington and Oregon.
//
// Runs in GitHub Actions (.github/workflows/camps.yml). The build sandbox cannot reach these hosts.
// Node 20, no dependencies.
//
// Sources
// - OpenStreetMap, tourism=camp_site, through Overpass. The broad base: state parks, county parks,
//   Forest Service, BLM and private camps.
// - RIDB, the federal Recreation Information Database behind recreation.gov. The workflow downloads
//   and unzips the full export into ./ridb before this script runs. It adds the recreation.gov
//   booking id, the reservable flag and which campgrounds have group sites. Optional: if the
//   download fails the script carries on with OpenStreetMap alone and says so in camps.meta.json.
// - State lines: US Census TIGERweb.
//
// Row: n name, y lat, x lng, st state, a agency, g 1 if it has group sites, r 1 if reservable,
// f 1 fee / 0 free / absent unknown, id recreation.gov facility id, w website.

import { writeFile, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const OUT = new URL('../src/data/camps.json', import.meta.url);
const META = new URL('../src/data/camps.meta.json', import.meta.url);
const BOX = { s: 41.9, n: 49.1, w: -124.9, e: -116.4 };
const meta = { at: new Date().toISOString(), notes: [] };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function km(a, b) {
  const R = 6371, dLat = (b.y - a.y) * Math.PI / 180, dLng = (b.x - a.x) * Math.PI / 180;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.y * Math.PI / 180) * Math.cos(b.y * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
const norm = s => String(s || '').toLowerCase().replace(/\b(campground|camp ground|camp|campsite|group|site|recreation area|rec area|state park|park)\b/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const r5 = n => Math.round(n * 1e5) / 1e5;

function agencyOf(text) {
  const t = String(text || '').toLowerCase();
  if (/forest service|usfs|national forest|usda/.test(t)) return 'USFS';
  if (/bureau of land|\bblm\b/.test(t)) return 'BLM';
  if (/national park|\bnps\b/.test(t)) return 'NPS';
  if (/corps of engineers|usace/.test(t)) return 'USACE';
  if (/reclamation/.test(t)) return 'BOR';
  if (/fish and wildlife service|\bfws\b/.test(t)) return 'FWS';
  if (/state park|parks and recreation commission|oregon parks|\bdnr\b|natural resources|department of fish|wdfw|odfw|state forest|oprd/.test(t)) return 'State';
  if (/county|city of|port of|\bpud\b|public utility|parks district/.test(t)) return 'County';
  if (/koa|rv park|resort|llc|inc\b|thousand trails/.test(t)) return 'Private';
  return '';
}

/** Washington and Oregon outlines, generalized. Falls back to latitude when the service is down. */
async function stateFinder() {
  try {
    const base = 'https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer';
    const m = await (await fetch(`${base}?f=json`, { signal: AbortSignal.timeout(60000) })).json();
    const layer = (m.layers || []).find(l => /^states$/i.test(l.name));
    const q = new URLSearchParams({ where: "STATE IN ('41','53')", outFields: 'STUSAB,STATE', returnGeometry: 'true', outSR: '4326', maxAllowableOffset: '0.003', f: 'json' });
    const j = await (await fetch(`${base}/${layer.id}/query?${q}`, { signal: AbortSignal.timeout(90000) })).json();
    const polys = (j.features || []).map(f => ({ st: f.attributes.STUSAB || (f.attributes.STATE === '41' ? 'OR' : 'WA'), rings: f.geometry.rings }));
    if (polys.length < 2) throw new Error('states missing');
    const inside = (x, y, rings) => {
      let hit = false;
      for (const ring of rings) for (let i = 0, k = ring.length - 1; i < ring.length; k = i++) {
        const [xi, yi] = ring[i], [xk, yk] = ring[k];
        if ((yi > y) !== (yk > y) && x < ((xk - xi) * (y - yi)) / (yk - yi) + xi) hit = !hit;
      }
      return hit;
    };
    return (x, y) => polys.find(p => inside(x, y, p.rings))?.st || null;
  } catch (e) {
    // The rough split below mislabels Astoria and Pendleton, so never let it replace a good file.
    if (existsSync(OUT)) throw new Error('state outlines unavailable and a good camps.json exists, keeping it: ' + e.message);
    meta.notes.push('state outlines unavailable, used a rough box: ' + e.message);
    return (x, y) => (x < -116.9 && y > 45.55 && y < 49.01 ? 'WA' : x < -116.45 && y > 41.99 && y <= 45.55 ? 'OR' : null);
  }
}

async function osmCamps() {
  // A plain box, not state areas: area lookups time out on the public servers. The state outlines below trim the box.
  const q = `[out:json][timeout:180];nwr["tourism"="camp_site"](${BOX.s},${BOX.w},${BOX.n},${BOX.e});out center tags;`;
  const hosts = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.openstreetmap.fr/api/interpreter', 'https://overpass.kumi.systems/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
  // The public servers are often full. Two rounds, 20 seconds apart: 15 minutes at worst, inside the job limit.
  for (let round = 0; round < 2; round++) {
    for (const h of hosts) {
      try {
        const r = await fetch(h, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'pnw-fish-camp data build (github actions)' }, body: 'data=' + encodeURIComponent(q), signal: AbortSignal.timeout(90000) });
        const text = await r.text();
        if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 90));
        let j; try { j = JSON.parse(text); } catch { throw new Error('not JSON: ' + text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 120)); }
        if (!Array.isArray(j.elements) || j.elements.length < 200) throw new Error('only ' + (j.elements?.length ?? 0) + ' elements');
        meta.osmHost = new URL(h).host;
        return j.elements;
      } catch (e) { meta.notes.push(`overpass ${new URL(h).host}: ${e.message}`); }
    }
    await sleep(20000);
  }
  return [];
}

async function readJson(path) {
  const j = JSON.parse(await readFile(path, 'utf8'));
  return Array.isArray(j) ? j : j.RECDATA || [];
}

/** Federal campgrounds from the unzipped RIDB export, if the workflow managed to download it. */
async function ridbCamps() {
  const dir = new URL('../ridb/', import.meta.url);
  const fac = new URL('Facilities_API_v1.json', dir);
  if (!existsSync(fac)) { meta.notes.push('RIDB export not present, federal booking links and group flags skipped'); return []; }
  const orgs = {};
  try { for (const o of await readJson(new URL('Organizations_API_v1.json', dir))) orgs[o.OrgID] = `${o.OrgAbbrevName || ''} ${o.OrgName || ''}`; } catch { /* optional */ }
  const out = new Map();
  for (const f of await readJson(fac)) {
    const y = +f.FacilityLatitude, x = +f.FacilityLongitude;
    if (!y || !x || y < BOX.s || y > BOX.n || x < BOX.w || x > BOX.e) continue;
    if (!/camp/i.test(f.FacilityTypeDescription || '')) continue;
    if (f.Enabled === false || NOT_CAMP.test(f.FacilityName || '')) continue;
    out.set(String(f.FacilityID), { n: String(f.FacilityName || '').trim(), y, x, a: agencyOf(orgs[f.ParentOrgID]) || 'Federal', r: f.Reservable ? 1 : 0, g: /group/i.test(f.FacilityName || '') ? 1 : 0, id: String(f.FacilityID) });
  }
  try {
    let n = 0;
    for (const c of await readJson(new URL('Campsites_API_v1.json', dir))) {
      const hit = out.get(String(c.FacilityID));
      if (hit && /group/i.test(`${c.CampsiteType || ''} ${c.TypeOfUse || ''}`)) { if (!hit.g) n++; hit.g = 1; }
    }
    meta.ridbGroupFromSites = n;
  } catch (e) { meta.notes.push('RIDB campsites file unreadable, group flag from names only: ' + e.message); }
  return [...out.values()];
}

// RIDB names carry the forest and state: "South Fork Group Site - Wenatchee NF (WA)", "West Park (Or)".
const title = s => (s === s.toUpperCase() ? s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()) : s)
  .replace(/\s*\((?:[^()]*,\s*)?(?:OR|WA|Or|Wa|Oregon|Washington)\)\s*$/, '')
  .replace(/\s+-\s+[A-Za-z .-]+ (?:NF|National Forest)\s*$/, '').trim();
// Bookable things that are not a place to pitch a tent with a boat trailer.
const NOT_CAMP = /paddler|walk.?in|bike.?in|hiker.?biker|lookout|cabin|guard station|yurt|horse camp|ranger station|\bhut\b|shelter|backcountry|hike.?in|trail camp|boat.?in|wilderness permit/i;

async function main() {
  const [stateOf, osm, ridb] = [await stateFinder(), await osmCamps(), await ridbCamps()];
  meta.osmRaw = osm.length; meta.ridbRaw = ridb.length;

  const camps = ridb.map(c => ({ ...c, n: title(c.n) }));
  // Coarse grid index so matching 8,000 points stays quick.
  const grid = new Map();
  const cell = c => `${Math.floor(c.y * 10)}:${Math.floor(c.x * 10)}`;
  const near = c => { const out = []; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) out.push(...(grid.get(`${Math.floor(c.y * 10) + dy}:${Math.floor(c.x * 10) + dx}`) || [])); return out; };
  const add = c => { const k = cell(c); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(c); };
  camps.forEach(add);

  let merged = 0;
  for (const e of osm) {
    const t = e.tags || {};
    const y = e.lat ?? e.center?.lat, x = e.lon ?? e.center?.lon;
    const name = (t.name || '').trim();
    if (!name || !y || !x) continue;
    if (/^(private|no)$/.test(t.access || '') || t.backcountry === 'yes' || t.impromptu === 'yes' || t.motor_vehicle === 'no' || t.camp_site === 'backcountry') continue;
    if (NOT_CAMP.test(name)) continue;
    // Member camps and nameless pads: church retreats, scout camps, clubs, "Group Camp 2".
    if (/retreat|league|scout|bible|church|youth|\bclub\b|members|summer camp|camp fire/i.test(name) || /^(members|permit|customers)$/.test(t.access || '') || t.scout === 'yes') continue;
    if (/^(primitive |walk.?in |overflow )?(group )?(camp|campground|camp ?site|camping|camping area)( ?#?\d+| [a-z])?$/i.test(name)) continue;
    const c = { n: name, y, x, a: agencyOf(`${t.operator || ''} ${t['operator:type'] || ''} ${t.owner || ''} ${name}`), g: t.group_only === 'yes' || /group/i.test(name) ? 1 : 0, r: /^(yes|required|recommended)$/.test(t.reservation || '') ? 1 : 0 };
    if (t.fee === 'yes') c.f = 1; else if (t.fee === 'no') c.f = 0;
    const w = t.website || t['contact:website'];
    if (w && /^https:\/\//.test(w) && w.length < 140) c.w = w;
    const twin = near(c).find(o => { const d = km(o, c); return d < 0.5 || (d < 3 && norm(o.n) && norm(o.n) === norm(c.n)); });
    if (twin) {
      merged++;
      if (c.f != null && twin.f == null) twin.f = c.f;
      if (c.w && !twin.w && !twin.id) twin.w = c.w;
      if (c.g) twin.g = 1;
      if (!twin.a || twin.a === 'Federal') twin.a = c.a || twin.a;
      continue;
    }
    camps.push(c); add(c);
  }
  meta.mergedOsmIntoExisting = merged;

  // OpenStreetMap down this run: keep the non-federal camps from the last good file rather than lose them.
  if (!osm.length && existsSync(OUT)) {
    try {
      const prev = JSON.parse(await readFile(OUT, 'utf8')).filter(c => !c.id);
      for (const p of prev) camps.push({ n: p.n, y: p.y, x: p.x, a: p.a, g: p.g, r: p.r, f: p.f, w: p.w });
      meta.keptFromLastRun = prev.length;
    } catch (e) { meta.notes.push('could not reuse last camps.json: ' + e.message); }
  }

  const out = camps.map(c => {
    const st = stateOf(c.x, c.y);
    if (!st) return null;
    const row = { n: c.n, y: r5(c.y), x: r5(c.x), st, a: c.a || '' };
    if (c.g) row.g = 1;
    if (c.r) row.r = 1;
    if (c.f != null) row.f = c.f;
    if (c.id) row.id = c.id;
    if (c.w) row.w = c.w;
    return row;
  }).filter(Boolean).sort((a, b) => a.n.localeCompare(b.n) || a.y - b.y);

  meta.total = out.length;
  meta.byState = { WA: out.filter(c => c.st === 'WA').length, OR: out.filter(c => c.st === 'OR').length };
  meta.byAgency = out.reduce((m, c) => { m[c.a || 'unknown'] = (m[c.a || 'unknown'] || 0) + 1; return m; }, {});
  meta.group = out.filter(c => c.g).length; meta.reservable = out.filter(c => c.r).length; meta.withBookingId = out.filter(c => c.id).length;
  meta.free = out.filter(c => c.f === 0).length;
  console.log(JSON.stringify(meta, null, 1));
  await writeFile(META, JSON.stringify(meta, null, 1) + '\n');
  if (out.length < 400) throw new Error(`only ${out.length} camps, refusing to overwrite`);
  // Never trade a good file for a thinner one: a source that failed this run shows up as a big drop.
  if (existsSync(OUT)) {
    const prev = JSON.parse(await readFile(OUT, 'utf8'));
    const prevIds = prev.filter(c => c.id).length;
    if (prevIds > 100 && meta.withBookingId < prevIds * 0.85) throw new Error(`federal camps fell from ${prevIds} to ${meta.withBookingId}, keeping the last file`);
    if (out.length < prev.length * 0.85) throw new Error(`camps fell from ${prev.length} to ${out.length}, keeping the last file`);
  }
  await writeFile(OUT, JSON.stringify(out) + '\n');
}

main().catch(async e => { console.error(e); meta.error = String(e.message || e); try { await writeFile(META, JSON.stringify(meta, null, 1) + '\n'); } catch { /* ignore */ } process.exit(1); });
