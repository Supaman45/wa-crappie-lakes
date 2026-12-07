import { useEffect, useMemo, useState } from 'react';
import { LAKES } from '@/data/lakes';
import { loadCamps, campLink, campSub } from '@/data/camps';
import { findTrips, driveLabel, type Camp, type FishPick, type TripWants, type TripIdea } from '@/domain/tripFinder';
import { useUI } from '@/store/ui';
import { dirUrl, inPNW, lsGet, lsSet } from '@/lib/util';
import { Icon } from '@/components/ui';

const HOME = { lat: 47.171, lng: -122.518, label: 'Lakewood' };
const DRIVES: { v: number | null; label: string }[] = [{ v: 2, label: '2 hr' }, { v: 4, label: '4 hr' }, { v: 6, label: '6 hr' }, { v: null, label: 'Any' }];
const FISH: { v: FishPick; label: string }[] = [{ v: 'any', label: 'Any fish' }, { v: 'crappie', label: 'Crappie' }, { v: 'bass', label: 'Bass' }, { v: 'trout', label: 'Trout' }, { v: 'walleye', label: 'Walleye' }, { v: 'kokanee', label: 'Kokanee' }];
const WANTS: { k: keyof TripWants; label: string }[] = [{ k: 'group', label: 'Group camp' }, { k: 'ramp', label: 'Boat ramp' }, { k: 'reserve', label: 'Reservable' }, { k: 'free', label: 'Free camping' }];

interface Saved { hours: number | null; fish: FishPick; wants: TripWants }
const DEFAULTS: Saved = { hours: 4, fish: 'crappie', wants: { group: false, ramp: true, reserve: false, free: false } };
function loadSaved(): Saved {
  try {
    const j = JSON.parse(lsGet('wff-trip-finder') || 'null') as Partial<Saved> | null;
    if (!j) return DEFAULTS;
    return {
      hours: j.hours === null || [2, 4, 6].includes(j.hours as number) ? (j.hours as number | null) : DEFAULTS.hours,
      fish: FISH.some(f => f.v === j.fish) ? (j.fish as FishPick) : DEFAULTS.fish,
      wants: { ...DEFAULTS.wants, ...(j.wants || {}) },
    };
  } catch { return DEFAULTS; }
}

/**
 * "Where should the crew go?" Three questions, then whole trips: a lake with your fish paired with a
 * campground beside it, ranked. Seri picked this direction from three mockups on Dec 7, 2026.
 */
export function TripFinder() {
  const origin = useUI(s => s.origin);
  const setActiveLake = useUI(s => s.setActiveLake);
  const setMobileView = useUI(s => s.setMobileView);
  const [saved, setSaved] = useState<Saved>(loadSaved);
  const [camps, setCamps] = useState<Camp[] | null>(null);
  const [err, setErr] = useState(false);
  const [openId, setOpenId] = useState<number | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let live = true;
    setErr(false);
    loadCamps().then(c => { if (live) setCamps(c); }).catch(() => { if (live) setErr(true); });
    return () => { live = false; };
  }, [nonce]);

  const update = (p: Partial<Saved>) => { const next = { ...saved, ...p }; setSaved(next); lsSet('wff-trip-finder', JSON.stringify(next)); setOpenId(null); };
  const start = origin && inPNW(origin) ? origin : HOME;

  const trips = useMemo(() => camps ? findTrips(LAKES, camps, { origin: start, maxHours: saved.hours, fish: saved.fish, wants: saved.wants }) : [],
    [camps, start.lat, start.lng, saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const showLake = (t: TripIdea) => { setActiveLake(t.lake.id); setMobileView('map'); };
  const top = trips[0];

  return (
    <div className="tripfinder">
      <div className="section" style={{ marginTop: 8 }}>
        <h3>Where should the crew go? <small>from {start.label || 'your start point'}</small></h3>
        <div className="ck-area" style={{ marginTop: 0 }}>
          <div>
            <div className="ck-k" style={{ marginBottom: 4 }}>How far to drive, one way</div>
            <div className="ck-seg" role="radiogroup" aria-label="How far to drive">
              {DRIVES.map(d => <button key={d.label} type="button" role="radio" aria-checked={saved.hours === d.v} className={saved.hours === d.v ? 'on' : ''} onClick={() => update({ hours: d.v })}>{d.label}</button>)}
            </div>
          </div>
          <div>
            <div className="ck-k" style={{ marginBottom: 4 }}>Fish</div>
            <div className="tf-chips" role="radiogroup" aria-label="Fish">
              {FISH.map(f => <button key={f.v} type="button" role="radio" aria-checked={saved.fish === f.v} className={`tf-chip${saved.fish === f.v ? ' on' : ''}`} onClick={() => update({ fish: f.v })}>{f.label}</button>)}
            </div>
          </div>
          <div>
            <div className="ck-k" style={{ marginBottom: 4 }}>Must have</div>
            <div className="tf-chips">
              {WANTS.map(w => <button key={w.k} type="button" aria-pressed={saved.wants[w.k]} className={`tf-chip${saved.wants[w.k] ? ' on' : ''}`} onClick={() => update({ wants: { ...saved.wants, [w.k]: !saved.wants[w.k] } })}>{w.label}</button>)}
            </div>
          </div>
        </div>
      </div>

      {err && <div className="note ck-warn">Could not load the campground list. <button type="button" className="btn sm ghost" onClick={() => setNonce(n => n + 1)}>Try again</button></div>}
      {!camps && !err && <div className="homefive" aria-busy="true"><div className="ck-skel hero-skel" />{[0, 1, 2].map(i => <div key={i} className="ck-skel" />)}</div>}

      {camps && trips.length === 0 && (
        <div className="ck-empty">
          <b>No trips fit all of that</b>
          <span>{saved.hours != null ? 'Try a longer drive, or drop one must-have.' : 'Drop one must-have, or pick Any fish.'}</span>
          {saved.hours != null && <button type="button" className="btn sm" onClick={() => update({ hours: saved.hours === 2 ? 4 : saved.hours === 4 ? 6 : null })}>Look farther</button>}
        </div>
      )}

      {top && (
        <div className="section">
          <h3>{trips.length} {trips.length === 1 ? 'trip fits' : 'trips that fit'} <small>tap for the camp</small></h3>
          <div className="homefive" style={{ marginTop: 0 }}>
            {trips.map((t, i) => {
              const open = openId === t.lake.id;
              const link = campLink(t.camp);
              return (
                <div key={t.lake.id} className={`tf-card${i === 0 ? ' best' : ''}${open ? ' open' : ''}`}>
                  <button type="button" className="tf-head" aria-expanded={open} onClick={() => setOpenId(open ? null : t.lake.id)}>
                    <span className="tf-score">{t.score}</span>
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span className="tf-k">{i === 0 ? 'Best fit · ' : ''}about {driveLabel(t.driveHr)} · {t.lake.state === 'OR' ? 'Oregon' : 'Washington'}</span>
                      <span className="tf-name">{t.lake.name}</span>
                      <span className="tf-why">{t.why.slice(0, 3).join(' · ')}</span>
                    </span>
                  </button>
                  {open && (
                    <div className="tf-body">
                      <div className="tf-camp">
                        <div className="ck-k">Camp</div>
                        <div className="tf-campname">{t.camp.name}</div>
                        <div className="tf-sub">{[campSub(t.camp), t.campMi < 0.6 ? 'on the water' : `about ${t.campMi.toFixed(1)} mi from the lake`].filter(Boolean).join(' · ')}</div>
                      </div>
                      {t.why.length > 3 && <div className="tf-sub">Also: {t.why.slice(3).join(', ')}.</div>}
                      {t.backup && <div className="tf-sub">Backup water: <b>{t.backup.lake.name}</b>, about {Math.round(t.backup.mi)} mi from camp.</div>}
                      {t.flags.map(f => <div key={f} className="tf-flag">{f}</div>)}
                      <div className="tf-actions">
                        <button type="button" className="btn sm primary" onClick={() => showLake(t)}><Icon name="map" size={14} />Open the lake</button>
                        <a className="btn sm" href={dirUrl(t.camp.lat, t.camp.lng)} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />Camp directions</a>
                        {link && <a className="btn sm ghost" href={link} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />{t.camp.ridbId ? 'Recreation.gov' : 'Camp website'}</a>}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="note ck-about">
        Scores weigh your fish, lake size, how close the camp is, your must-haves and the drive. Drive times are estimates from straight-line distance, so check the route. Camps come from OpenStreetMap and Recreation.gov and can be closed for the season. Oregon lakes have no ramp data yet.
      </div>
    </div>
  );
}
