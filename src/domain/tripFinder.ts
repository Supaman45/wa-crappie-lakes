// Trip finder: pairs a lake worth a weekend with a campground next to it, and ranks the pairs.
// Pure logic, no React and no network. Tested with plain node (see docs/SPEC.md v3.15.0).
import type { Lake, SpeciesId } from '@/lib/types';

export interface Camp {
  name: string; lat: number; lng: number; state: 'WA' | 'OR';
  /** USFS, BLM, NPS, USACE, State, County, Private, Federal or '' when the source does not say. */
  agency: string;
  group: boolean; reservable: boolean;
  /** true fee, false free, null when the source does not say. */
  fee: boolean | null;
  /** recreation.gov facility id, when the camp is in the federal booking system. */
  ridbId?: string;
  web?: string;
}

export type FishPick = 'any' | 'crappie' | 'trout' | 'bass' | 'walleye' | 'kokanee';
export interface TripWants { group: boolean; free: boolean; ramp: boolean; reserve: boolean }
export interface TripQuery {
  origin: { lat: number; lng: number };
  /** One-way drive limit in hours, or null for any distance. */
  maxHours: number | null;
  fish: FishPick;
  wants: TripWants;
}

export interface TripIdea {
  lake: Lake; camp: Camp;
  /** Miles from the camp to the lake's edge, estimated from the lake's size. */
  campMi: number;
  /** Plain words for where the camp sits: at the lake, near it, or about N miles off. */
  campWhere: string;
  driveMi: number; driveHr: number;
  score: number;
  /** Short reasons, best first. */
  why: string[];
  /** Things to know before you commit. */
  flags: string[];
  /** Another lake with the same fish near the same camp. */
  backup: { lake: Lake; mi: number } | null;
}

const FISH: Record<Exclude<FishPick, 'any'>, SpeciesId[]> = {
  crappie: ['crappie'],
  trout: ['rainbow', 'cutthroat', 'brown', 'brook', 'tiger', 'laker'] as SpeciesId[],
  bass: ['largemouth', 'smallmouth'],
  walleye: ['walleye'],
  kokanee: ['kokanee'],
};
const GAME: SpeciesId[] = ['crappie', 'largemouth', 'smallmouth', 'walleye', 'perch', 'kokanee', 'rainbow', 'cutthroat', 'brown', 'brook', 'tiger', 'laker'] as SpeciesId[];
const LABEL: Record<string, string> = { crappie: 'crappie', largemouth: 'largemouth', smallmouth: 'smallmouth', walleye: 'walleye', perch: 'perch', kokanee: 'kokanee', rainbow: 'rainbow', cutthroat: 'cutthroat', brown: 'brown trout', brook: 'brook trout', tiger: 'tiger trout', laker: 'lake trout' };

const RAD = Math.PI / 180;
export function miles(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const dLat = (bLat - aLat) * RAD, dLng = (bLng - aLng) * RAD;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(s));
}

/** Road miles and hours from straight-line miles. Roads here run about 1.3 times the crow, and a truck with a boat averages about 50 mph. */
export function driveEstimate(straightMi: number): { mi: number; hr: number } {
  const mi = straightMi * 1.3;
  return { mi, hr: mi / 50 };
}

/** A lake's radius in miles if it were a circle. Lake coordinates are the middle, camps sit on the shore. */
function lakeRadius(l: Lake): number { return Math.sqrt(((l.acres || 0) / 640) / Math.PI); }

const GENERIC = new Set(['lake', 'lakes', 'reservoir', 'pond', 'ponds', 'county', 'state', 'park', 'campground', 'camp', 'group', 'site', 'upper', 'lower', 'north', 'south', 'east', 'west', 'little', 'creek', 'river']);
const words = (s: string) => s.toLowerCase().replace(/[^a-z ]+/g, ' ').split(' ').filter(w => w.length >= 4 && !GENERIC.has(w));

/**
 * Where a camp sits relative to a lake. The app only knows the lake's middle and its acreage, so on
 * a long lake a camp can be inside the lake's circle and still be up a ridge (Lake Chelan and Junior
 * Point). Only say "at the lake" when the lake is small enough for the circle to be trusted, or the
 * camp is named after the lake. Otherwise say near, and tell the reader to check the map.
 */
export function campSpot(l: Lake, c: Camp): { edge: number; at: boolean; text: string } {
  const r = lakeRadius(l);
  const edge = Math.max(0, miles(c.lat, c.lng, l.lat, l.lng) - r);
  const lw = words(l.name);
  const named = lw.length > 0 && words(c.name).some(w => lw.includes(w));
  const at = edge < 0.6 && (r <= 0.75 || named);
  const text = at ? 'camp at the lake' : edge < 0.6 ? 'camp near the lake, check the map' : `camp about ${edge < 10 ? edge.toFixed(1) : Math.round(edge)} mi from the lake`;
  return { edge, at, text };
}

function fishMatch(l: Lake, pick: FishPick): SpeciesId[] {
  if (pick === 'any') return l.sp.filter(s => GAME.includes(s));
  return l.sp.filter(s => FISH[pick].includes(s));
}

function list(xs: string[]): string {
  if (xs.length <= 2) return xs.join(' and ');
  return `${xs.slice(0, 2).join(', ')} and ${xs.length - 2} more`;
}

/** How well one camp suits the wants: higher is better. Used to choose a camp for a lake. */
function campFit(c: Camp, w: TripWants): number {
  let s = 0;
  if (w.group) s += c.group ? 6 : -6;
  if (w.free) s += c.fee === false ? 6 : c.fee === true ? -6 : -2;
  if (w.reserve) s += c.reservable ? 5 : -4;
  return s;
}

export function findTrips(lakes: Lake[], camps: Camp[], q: TripQuery, limit = 8): TripIdea[] {
  // Bucket camps into a grid of about 7 by 5 miles so each lake only looks at its neighbors.
  const grid = new Map<string, Camp[]>();
  const key = (lat: number, lng: number) => `${Math.floor(lat * 10)}:${Math.floor(lng * 10)}`;
  for (const c of camps) { const k = key(c.lat, c.lng); const a = grid.get(k); if (a) a.push(c); else grid.set(k, [c]); }
  const around = (lat: number, lng: number, span: number): Camp[] => {
    const out: Camp[] = [];
    for (let dy = -span; dy <= span; dy++) for (let dx = -span; dx <= span; dx++) { const a = grid.get(`${Math.floor(lat * 10) + dy}:${Math.floor(lng * 10) + dx}`); if (a) out.push(...a); }
    return out;
  };

  const ideas: TripIdea[] = [];
  for (const l of lakes) {
    if (l.kind !== 'lowland' || (l.acres || 0) < 25) continue;
    const match = fishMatch(l, q.fish);
    if (!match.length) continue;
    const straight = miles(q.origin.lat, q.origin.lng, l.lat, l.lng);
    const drive = driveEstimate(straight);
    if (q.maxHours != null && drive.hr > q.maxHours) continue;

    const r = lakeRadius(l);
    const reach = 3 + 2.5 * r;
    let best: { c: Camp; edge: number; at: boolean; text: string; fit: number } | null = null;
    for (const c of around(l.lat, l.lng, r > 2.5 ? 3 : 2)) {
      if (c.state !== l.state && miles(c.lat, c.lng, l.lat, l.lng) > 3) continue;
      const d = miles(c.lat, c.lng, l.lat, l.lng);
      if (d > reach) continue;
      const spot = campSpot(l, c);
      if (spot.edge > 5) continue; // a camp 8 miles off is on some other water
      const fit = campFit(c, q.wants) - spot.edge * 2 + (spot.at ? 3 : 0);
      if (!best || fit > best.fit) best = { c, ...spot, fit };
    }
    if (!best) continue;
    const c = best.c;

    const why: string[] = []; const flags: string[] = [];
    let score = 0;

    // Fish, up to 38.
    const game = l.sp.filter(s => GAME.includes(s));
    score += q.fish === 'any' ? 20 : 28;
    score += Math.min(10, game.length * 1.6);
    why.push(list((q.fish === 'any' ? game : [...match, ...game.filter(s => !match.includes(s))]).map(s => LABEL[s] || s)));

    // Size, up to 14. A weekend wants room to move: 100 acres is fine, 10,000 and up is full marks.
    const acres = l.acres || 0;
    score += Math.max(0, Math.min(14, (Math.log10(Math.max(acres, 25)) - 1.4) * 5.4));

    // Camp distance, up to 18.
    score += best.at ? 18 : best.edge < 0.6 ? 12 : best.edge < 1.5 ? 13 : best.edge < 3 ? 9 : 5;
    why.push(best.text);

    // Wants.
    if (q.wants.group) { if (c.group) { score += 7; why.push('group sites'); } else { score -= 9; flags.push('No group site on record at this camp.'); } }
    else if (c.group) why.push('group sites');
    if (q.wants.free) {
      if (c.fee === false) { score += 7; why.push('free camping'); }
      else if (c.fee === true) { score -= 9; flags.push('This camp charges a fee.'); }
      else { score -= 3; flags.push('Fee not on record. Check before you go.'); }
    }
    if (q.wants.reserve) { if (c.reservable) { score += 6; why.push('takes reservations'); } else { score -= 5; flags.push('First come, first served as far as the data shows.'); } }
    if (q.wants.ramp) {
      if (l.ramp === true) { score += 7; why.push('boat ramp on record'); }
      else if (l.ramp === false) { score -= 10; flags.push('No boat ramp on record.'); }
      else if (acres >= 300) { score += 2; flags.push('Ramp likely at this size, but not confirmed.'); }
      else { score -= 4; flags.push('Ramp unknown.'); }
    }

    // Drive, up to 12. Inside the limit, closer is a little better. With no limit, distance is neutral.
    score += q.maxHours != null ? 12 * (1 - 0.5 * (drive.hr / q.maxHours)) : 8;

    if (l.state === 'OR') flags.unshift('Oregon water. Each angler needs an Oregon license.');

    ideas.push({ lake: l, camp: c, campMi: best.edge, campWhere: best.text, driveMi: drive.mi, driveHr: drive.hr, score: Math.round(Math.max(1, Math.min(99, score))), why, flags, backup: null });
  }

  ideas.sort((a, b) => b.score - a.score || a.driveHr - b.driveHr);

  // One idea per camp, and no two ideas within 4 miles of each other, so the list is 8 different places.
  const out: TripIdea[] = [];
  for (const t of ideas) {
    if (out.some(o => o.camp === t.camp || miles(o.lake.lat, o.lake.lng, t.lake.lat, t.lake.lng) < 4)) continue;
    out.push(t);
    if (out.length >= limit) break;
  }

  // A second water near the same camp, for when the wind comes up.
  for (const t of out) {
    let pick: { lake: Lake; mi: number } | null = null;
    for (const l of lakes) {
      if (l === t.lake || l.kind !== 'lowland' || (l.acres || 0) < 10 || !fishMatch(l, q.fish).length) continue;
      // Border reservoirs are listed once per state. The same water is not a backup.
      if (l.name === t.lake.name || miles(l.lat, l.lng, t.lake.lat, t.lake.lng) < Math.max(4, 2 * lakeRadius(t.lake) + 2)) continue;
      if (Math.abs(l.lat - t.camp.lat) > 0.35) continue;
      const mi = miles(t.camp.lat, t.camp.lng, l.lat, l.lng);
      if (mi > 20 || mi < 1) continue;
      if (!pick || mi < pick.mi) pick = { lake: l, mi };
    }
    t.backup = pick;
  }
  return out;
}

/** Campgrounds near one lake, closest to the shore first. Used on the lake sheet. */
export function campsNear(l: Lake, camps: Camp[], limit = 3): { camp: Camp; edge: number; where: string }[] {
  const out: { camp: Camp; edge: number; at: boolean; where: string }[] = [];
  for (const c of camps) {
    if (Math.abs(c.lat - l.lat) > 0.3) continue;
    const spot = campSpot(l, c);
    if (spot.edge <= 8) out.push({ camp: c, edge: spot.edge, at: spot.at, where: spot.text.replace(/^camp /, '') });
  }
  return out.sort((a, b) => (a.at === b.at ? a.edge - b.edge : a.at ? -1 : 1)).slice(0, limit);
}

export function driveLabel(hr: number): string {
  if (hr < 0.75) return `${Math.max(5, Math.round(hr * 60 / 5) * 5)} min`;
  const v = Math.round(hr * 2) / 2;
  return `${Number.isInteger(v) ? v : v.toFixed(1)} hr`;
}
