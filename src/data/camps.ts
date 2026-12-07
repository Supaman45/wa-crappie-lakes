import type { Camp } from '@/domain/tripFinder';

/** Compact row written by scripts/fetch-camps.mjs. */
interface RawCamp { n: string; y: number; x: number; st: 'WA' | 'OR'; a: string; g?: 1; r?: 1; f?: 0 | 1; id?: string; w?: string }

let cache: Promise<Camp[]> | null = null;

/** Campgrounds load on demand, in their own chunk, so the Lakes tab does not pay for them. */
export function loadCamps(): Promise<Camp[]> {
  if (!cache) {
    cache = import('./camps.json').then(m => ((m.default || m) as unknown as RawCamp[]).map(c => ({
      name: c.n, lat: c.y, lng: c.x, state: c.st, agency: c.a,
      group: c.g === 1, reservable: c.r === 1,
      fee: c.f === 1 ? true : c.f === 0 ? false : null,
      ridbId: c.id, web: c.w,
    }))).catch(e => { cache = null; throw e; });
  }
  return cache;
}

export function campLink(c: Camp): string | null {
  if (c.ridbId) return `https://www.recreation.gov/camping/campgrounds/${c.ridbId}`;
  return c.web && /^https:\/\//.test(c.web) ? c.web : null;
}

const AGENCY: Record<string, string> = { USFS: 'Forest Service', BLM: 'BLM', NPS: 'National Park', USACE: 'Army Corps', BOR: 'Reclamation', FWS: 'Fish and Wildlife', State: 'State', County: 'County or city', Private: 'Private', Federal: 'Federal' };
export function campSub(c: Camp): string {
  return [AGENCY[c.agency] || '', c.group ? 'group sites' : '', c.reservable ? 'reservable' : '', c.fee === false ? 'free' : ''].filter(Boolean).join(' · ');
}
