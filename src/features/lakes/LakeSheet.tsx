import { useEffect, useMemo, useState } from 'react';
import type { Lake, Forecast, Catch } from '@/lib/types';
import { CATS, SWATCHES, speciesColor, speciesLabel } from '@/data/species';
import { tagKey } from '@/lib/db';
import { toast } from '@/lib/toast';
import { fmtDate, dirUrl, wdfwLakeUrl, haversine } from '@/lib/util';
import { useData, currentUserId } from '@/store/data';
import { useUI } from '@/store/ui';
import { useLakes } from '@/features/lakes/store';
import { lakeSub } from '@/domain/journal';
import { dayScore, whyText, solunarSummary } from '@/domain/scoring';
import { lakeForecast } from '@/api/openMeteo';
import { Sheet, Icon, Score } from '@/components/ui';
import { SonarStrip, Gauge } from '@/components/Sonar';
import { useFeeds } from '@/store/feeds';
import { rulesFor, plantsFor } from '@/api/feeds';
import { useFeedLoads, RulesList, PlantRow } from '@/features/feeds/FeedBits';
import { boatFit, mgmtLabel } from '@/domain/boatFit';
import { extraLaunches } from '@/data/launchesExtra';
import { trailsNear, sacLabel, type Trail } from '@/api/trails';
import { pairHikes, type Hike } from '@/domain/hikes';
import { useHikes } from '@/features/hikes/store';
import { QuickCatch, TripBar, type QuickWater } from '@/features/log/QuickCatch';
import { loadCamps, campLink, campSub } from '@/data/camps';
import { campsNear, type Camp } from '@/domain/tripFinder';

const ODFW_STOCKING = 'https://myodfw.com/fishing/species/trout/stocking-schedule';
const ODFW_REPORTS = 'https://myodfw.com/fishing/zones';

type FcState = { status: 'loading' } | { status: 'ok'; fc: Forecast } | { status: 'err' };

function isMobile(): boolean { return typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches; }

function dayLabel(t: string, i: number): string {
  if (i === 0) return 'Today';
  if (i === 1) return 'Tomorrow';
  const d = new Date(t + 'T12:00:00');
  return d.toLocaleDateString(undefined, { weekday: 'short' });
}

export function LakeSheet({ lake }: { lake: Lake }) {
  const closeSheet = useUI(s => s.closeSheet);
  const openSheet = useUI(s => s.openSheet);
  const setActiveLake = useUI(s => s.setActiveLake);
  const origin = useUI(s => s.origin);

  const tags = useData(s => s.tags);
  const profiles = useData(s => s.profiles);
  const catches = useData(s => s.catches);
  const index = useData(s => s.index);
  const setTag = useData(s => s.setTag);
  const logVisit = useData(s => s.logVisit);

  const wdfwLaunch = useLakes(s => s.launches[lake.slug]);
  const extra = extraLaunches(lake.slug);
  const launch = extra[0] || wdfwLaunch;
  const fit = boatFit(lake, launch);
  const fly = useUI(s => s.fly);
  const setShowTrails = useHikes(s => s.setShowTrails);

  // Trails only load when you ask for them. Opening a lake should not fire an Overpass query.
  const wantTrails = lake.kind === 'high' || !lake.ramp;
  const [camps, setCamps] = useState<{ camp: Camp; edge: number }[]>([]);
  useEffect(() => {
    let live = true;
    setCamps([]);
    if (lake.kind === 'lowland') loadCamps().then(all => { if (live) setCamps(campsNear(lake, all)); }).catch(() => { /* the section just stays hidden */ });
    return () => { live = false; };
  }, [lake]);
  const [askedTrails, setAskedTrails] = useState(false);
  const [trails, setTrails] = useState<{ status: 'idle' | 'loading' | 'ok' | 'err'; hikes: Hike[]; near: Trail[] }>({ status: 'idle', hikes: [], near: [] });
  useEffect(() => { setAskedTrails(false); setTrails({ status: 'idle', hikes: [], near: [] }); }, [lake.slug]);
  useEffect(() => {
    if (!wantTrails || !askedTrails) return;
    const ac = new AbortController();
    setTrails({ status: 'loading', hikes: [], near: [] });
    trailsNear(lake.lat, lake.lng, 2, ac.signal)
      .then(ts => { if (ac.signal.aborted) return; const hikes = pairHikes(ts, [lake]).sort((a, b) => a.miles - b.miles); setTrails({ status: 'ok', hikes, near: ts.slice().sort((a, b) => b.miles - a.miles).slice(0, 5) }); })
      .catch(() => { if (!ac.signal.aborted) setTrails({ status: 'err', hikes: [], near: [] }); });
    return () => ac.abort();
  }, [lake, wantTrails, askedTrails]);

  const me = currentUserId();
  const mine = me ? tags[tagKey(me, lake.slug)] : undefined;
  const st = index[lake.slug];

  const crew = useMemo(() => useData.getState().crewTags(lake.slug), [tags, lake.slug]);
  const recent = useMemo<Catch[]>(
    () => catches.filter(c => c.lake_id === lake.slug).slice().sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at)).slice(0, 5),
    [catches, lake.slug],
  );
  const sol = useMemo(() => solunarSummary(new Date()), []);

  useFeedLoads(['rules', 'plants']);
  const rules = useFeeds(s => s.rules);
  const rulesStatus = useFeeds(s => s.rulesStatus);
  const plants = useFeeds(s => s.plants);
  const plantsStatus = useFeeds(s => s.plantsStatus);
  const myRules = useMemo(() => rulesFor(rules, lake.name, lake.counties), [rules, lake.name, lake.counties]);
  const myPlants = useMemo(() => plantsFor(plants, lake.name, lake.counties).slice(0, 6), [plants, lake.name, lake.counties]);

  const [fc, setFc] = useState<FcState>({ status: 'loading' });
  useEffect(() => {
    const ac = new AbortController();
    setFc({ status: 'loading' });
    lakeForecast(lake.lat, lake.lng, ac.signal)
      .then(f => { if (!ac.signal.aborted) setFc(f?.daily?.time?.length ? { status: 'ok', fc: f } : { status: 'err' }); })
      .catch(() => { if (!ac.signal.aborted) setFc({ status: 'err' }); });
    return () => ac.abort();
  }, [lake.lat, lake.lng]);

  const distFromOrigin = origin ? haversine(origin.lat, origin.lng, lake.lat, lake.lng) : null;
  const launchDist = launch ? (launch.dist ?? haversine(lake.lat, lake.lng, launch.lat, launch.lng)) : null;
  const dest = launch ? { lat: launch.lat, lng: launch.lng } : { lat: lake.lat, lng: lake.lng };

  async function onLogVisit() {
    const ok = await logVisit(lake.slug, lake.name, 'lake');
    toast(ok ? 'Visit logged' : 'Already logged today', ok ? 'info' : 'warn');
  }
  function onLogCatch() { openSheet({ kind: 'catch', lakeId: lake.slug, lakeName: lake.name, waterType: 'lake' }); }
  const quickWater: QuickWater = { id: lake.slug, name: lake.name, type: 'lake', spotId: null, lat: lake.lat, lng: lake.lng, species: lake.sp };
  function onShowMap() {
    closeSheet();
    setActiveLake(lake.id);
    if (isMobile()) useUI.getState().setMobileView('map');
  }

  const isOR = lake.state === 'OR';
  const footer = (
    <>
      <button type="button" className="btn" onClick={onLogVisit}><Icon name="check" />Log visit</button>
      <button type="button" className="btn" onClick={onLogCatch}><Icon name="plus" />Full form</button>
      <a className="btn" href={dirUrl(dest.lat, dest.lng)} target="_blank" rel="noopener noreferrer"><Icon name="nav" />Directions</a>
      {isOR
        ? <a className="btn ghost" href={ODFW_STOCKING} target="_blank" rel="noopener noreferrer"><Icon name="external" />ODFW stocking</a>
        : <a className="btn ghost" href={wdfwLakeUrl(lake.slug)} target="_blank" rel="noopener noreferrer"><Icon name="external" />WDFW page</a>}
      <button type="button" className="btn ghost" onClick={onShowMap}><Icon name="pin" />Show on map</button>
    </>
  );

  return (
    <Sheet title={lake.name} sub={lakeSub(lake) + (distFromOrigin != null ? ` · ${distFromOrigin.toFixed(1)} mi from ${origin?.label}` : '')} onClose={closeSheet} footer={footer}>
      <QuickCatch water={quickWater} />
      <TripBar water={quickWater} />
      <div className="pill-row">
        {lake.sp.map(id => <span key={id} className="badge" style={{ color: speciesColor(id) }}>{speciesLabel(id)}</span>)}
        {lake.sp.length === 0 && <span className="badge">No species listed</span>}
      </div>

      <div className="section">
        <h3>Your boats <small>{fit.label}</small></h3>
        <div className="kv" style={{ marginBottom: 6 }}>
          <span className="k">Best fit</span><span className="v">{fit.label}</span>
          {isOR ? <><span className="k">Ramp</span><span className="v">Not in the app yet</span></> : <>
          <span className="k">WDFW ramp</span><span className="v">{lake.ramp === true ? 'Yes' : lake.ramp === false ? 'No' : 'Unknown'}</span>
          <span className="k">Shore access</span><span className="v">{lake.shore === 'good' ? 'Good' : lake.shore === 'none' ? 'None' : 'Unknown'}</span></>}
          {lake.mgmt && <><span className="k">WDFW manages as</span><span className="v">{mgmtLabel(lake.mgmt)}</span></>}
        </div>
        <div className="note">{fit.detail}</div>
      </div>

      {wantTrails && (
        <div className="section">
          <h3>Trails <small>{trails.status === 'ok' ? (trails.hikes.length ? `${trails.hikes.length} reach the lake` : 'none reach the shore') : trails.status === 'loading' ? 'loading' : 'off'}</small></h3>
          {!askedTrails && (
            <>
              <div className="note">Trail data comes from OpenStreetMap over the network. It stays off until you ask.</div>
              <div className="row" style={{ marginTop: 8 }}>
                <button type="button" className="btn sm" onClick={() => setAskedTrails(true)}><Icon name="plan" size={14} />Look for trails to this lake</button>
              </div>
            </>
          )}
          {trails.status === 'loading' && <div className="note" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className="spinner" />Looking for trails within 2 km</div>}
          {trails.status === 'err' && <div className="note">Trail data did not load. Check your signal.</div>}
          {trails.status === 'ok' && trails.hikes.length > 0 && (
            <div className="list">
              {trails.hikes.slice(0, 5).map(h => (
                <div key={h.id} className="item" style={{ cursor: 'default' }}>
                  <span className="pin" style={{ background: h.effort === 'short' ? 'var(--green)' : h.effort === 'moderate' ? 'var(--amber)' : 'var(--muted)' }} />
                  <div style={{ minWidth: 0 }}>
                    <div className="nm">{h.trail.name}</div>
                    <div className="sub">{h.miles} mi of trail{h.trail.sac ? ` - ${sacLabel(h.trail.sac)}` : ''}{h.lakeGapMi > 0.02 ? ` - ends ${h.lakeGapMi} mi from the water` : ''}</div>
                  </div>
                  <a className="btn sm" href={dirUrl(h.trailhead.lat, h.trailhead.lng)} target="_blank" rel="noopener noreferrer">Trailhead</a>
                </div>
              ))}
            </div>
          )}
          {trails.status === 'ok' && !trails.hikes.length && trails.near.length > 0 && <div className="note">Nearby named trails: {trails.near.map(t => `${t.name} (${t.miles} mi)`).join(', ')}. None come within a short walk of the shore in OpenStreetMap; the last stretch may be unmarked.</div>}
          {trails.status === 'ok' && !trails.hikes.length && !trails.near.length && <div className="note">No named trail within 2 km in OpenStreetMap. Check a topo map for the route in.</div>}
          <div className="row" style={{ marginTop: 8 }}>
            <button type="button" className="btn sm" onClick={() => { setShowTrails(true); closeSheet(); fly(lake.lat, lake.lng, 14); }}><Icon name="map" />Trails on map</button>
          </div>
        </div>
      )}

      <div className="section">
        <h3>Boat launch{extra.length > 1 ? <small>{extra.length} ramps</small> : null}</h3>
        {launch ? (
          <>
            {(extra.length ? extra : [launch]).map((ln, i) => {
              const d = ln.dist ?? haversine(lake.lat, lake.lng, ln.lat, ln.lng);
              return (
                <div key={ln.name + i} style={{ marginBottom: i < (extra.length ? extra.length : 1) - 1 ? 10 : 0 }}>
                  <div className="kv">
                    <span className="k">Name</span><span className="v">{ln.name}</span>
                    <span className="k">Type</span><span className="v">{ln.type || 'n/a'}</span>
                    <span className="k">Motors</span><span className="v">{ln.motor ? 'OK' : 'No'}</span>
                    {ln.operator ? <><span className="k">Run by</span><span className="v">{ln.operator}</span></> : <><span className="k">ADA</span><span className="v">{ln.ada ? 'Yes' : 'No'}</span></>}
                    {ln.hp && <><span className="k">HP limit</span><span className="v">{ln.hp}</span></>}
                    <span className="k">From lake center</span><span className="v">{d.toFixed(1)} mi</span>
                  </div>
                  <div className="row" style={{ marginTop: 6, gap: 8, alignItems: 'center' }}>
                    <a className="btn sm" href={dirUrl(ln.lat, ln.lng)} target="_blank" rel="noopener noreferrer"><Icon name="nav" size={14} />Directions to the ramp</a>
                    {ln.note && <span className="note">{ln.note}</span>}
                  </div>
                </div>
              );
            })}
          </>
        ) : lake.ramp ? (
          <>
            <div className="note">WDFW lists a ramp on this lake but no site details, which usually means a city, county, or park ramp rather than a WDFW access site.</div>
            <div className="row" style={{ marginTop: 8 }}>
              <a className="btn sm" href={dirUrl(lake.lat, lake.lng)} target="_blank" rel="noopener noreferrer"><Icon name="nav" size={14} />Directions to the lake</a>
              <a className="btn sm ghost" href={wdfwLakeUrl(lake.slug)} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />WDFW page</a>
            </div>
          </>
        ) : isOR ? (
          <div className="note">Oregon ramps are not in the app yet. Directions take you to the middle of the lake, so check the map for the ramp road before you tow.</div>
        ) : (
          <div className="note">No boat launch on record. Likely shore access only. The WDFW page lists details.</div>
        )}
      </div>

      {isOR && (
        <div className="section">
          <h3>Oregon water <small>ODFW</small></h3>
          <div className="note">You need an Oregon fishing license here. Your Washington license does not cover it, except on shared Columbia River waters. Species come from the ODFW Fish Habitat Distribution map.</div>
          <div className="row" style={{ marginTop: 8, gap: 8, flexWrap: 'wrap' }}>
            <a className="btn sm" href={ODFW_STOCKING} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />Trout stocking schedule</a>
            <a className="btn sm ghost" href={ODFW_REPORTS} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />Fishing reports by zone</a>
          </div>
        </div>
      )}

      {!isOR && (myRules.length > 0 || rulesStatus === 'loading') && (
        <div className="section">
          <h3>Emergency rules <small>{myRules.length ? `${myRules.length} match` : 'checking'}</small></h3>
          <RulesList rules={myRules} empty="Checking WDFW emergency rules" />
        </div>
      )}

      {!isOR && <div className="section">
        <h3>Trout plants <small>{plantsStatus === 'ok' ? (myPlants.length ? 'recent' : 'none recent') : plantsStatus === 'loading' ? 'loading' : ''}</small></h3>
        {myPlants.length > 0 && <div className="list">{myPlants.map((p, i) => <PlantRow key={i} p={p} />)}</div>}
        {myPlants.length === 0 && <div className="note">{plantsStatus === 'err' ? 'Could not load the WDFW stocking report.' : plantsStatus === 'loading' ? 'Loading the WDFW stocking report' : 'No trout plant listed for this lake in the recent WDFW report.'}</div>}
      </div>}

      {camps.length > 0 && (
        <div className="section">
          <h3>Camps nearby <small>{camps.length} closest</small></h3>
          <div className="list">
            {camps.map(({ camp, edge }) => {
              const link = campLink(camp);
              return (
                <div key={`${camp.name}${camp.lat}`} className="item" style={{ cursor: 'default' }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="nm">{camp.name}</div>
                    <div className="sub">{[edge < 0.6 ? 'on the water' : `about ${edge.toFixed(1)} mi from the lake`, campSub(camp)].filter(Boolean).join(' · ')}</div>
                    <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
                      <a className="btn sm" href={dirUrl(camp.lat, camp.lng)} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />Directions</a>
                      {link && <a className="btn sm ghost" href={link} target="_blank" rel="noopener noreferrer"><Icon name="external" size={14} />{camp.ridbId ? 'Recreation.gov' : 'Website'}</a>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="note" style={{ marginTop: 6 }}>Distances are from the edge of the lake, estimated from its size. Camps can be closed for the season.</div>
        </div>
      )}

      <div className="section">
        <h3>My tags</h3>
        <div className="pill-row" style={{ marginBottom: 8 }}>
          <button type="button" className={`btn sm${mine?.fav ? ' amber' : ''}`} aria-pressed={!!mine?.fav} onClick={() => setTag(lake.slug, { fav: !mine?.fav })}><Icon name="star" />{mine?.fav ? 'Favorite' : 'Favorite'}</button>
          <button type="button" className={`btn sm${mine?.wish ? ' primary' : ''}`} aria-pressed={!!mine?.wish} onClick={() => setTag(lake.slug, { wish: !mine?.wish })}><Icon name="heart" />{mine?.wish ? 'On wish list' : 'Wish list'}</button>
        </div>
        <div className="row" style={{ marginBottom: 8 }}>
          <select className="select" value={mine?.cat || ''} onChange={e => setTag(lake.slug, { cat: e.target.value || null })} aria-label="Category">
            <option value="">No category</option>
            {CATS.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
        <div className="pill-row" role="group" aria-label="Pin color">
          {SWATCHES.map(c => {
            const on = mine?.color === c;
            return (
              <button
                key={c}
                type="button"
                aria-label={on ? 'Clear pin color' : 'Set pin color'}
                aria-pressed={on}
                onClick={() => setTag(lake.slug, { color: on ? null : c })}
                style={{ width: 26, height: 26, borderRadius: '50%', background: c, border: on ? '3px solid var(--ink)' : '2px solid transparent', boxShadow: on ? '0 0 0 2px ' + c : undefined }}
              />
            );
          })}
        </div>
      </div>

      <div className="section">
        <h3>Crew <small>{crew.length ? `${crew.length} tagged` : ''}</small></h3>
        {crew.length === 0 && <div className="note">Nobody else in the crew has tagged this lake.</div>}
        {crew.length > 0 && (
          <div className="pill-row">
            {crew.map(t => {
              const p = profiles[t.user_id];
              const what = [t.fav ? 'favorite' : null, t.wish ? 'wish list' : null, t.cat].filter(Boolean).join(', ');
              return <span key={t.user_id} className="profile-pill"><i style={{ background: p?.color || '#8fa79e' }} />{p?.name || 'Angler'}<span style={{ color: 'var(--muted)', fontWeight: 500 }}>{what}</span></span>;
            })}
          </div>
        )}
      </div>

      <div className="section">
        <h3>Log</h3>
        <div className="kv">
          <span className="k">Visits</span><span className="v">{st?.visits || 0}</span>
          <span className="k">Catches</span><span className="v">{st?.catches || 0}</span>
          <span className="k">Top species</span><span className="v">{st?.top ? speciesLabel(st.top) : 'none'}</span>
          <span className="k">Last</span><span className="v">{st?.lastDate ? fmtDate(st.lastDate) : 'never'}</span>
        </div>
        {recent.length > 0 && (
          <div className="list" style={{ marginTop: 10 }}>
            {recent.map(c => (
              <div key={c.id} className="jcard" role="button" tabIndex={0} onClick={() => openSheet({ kind: 'catchView', catchId: c.id })} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSheet({ kind: 'catchView', catchId: c.id }); } }}>
                <div>
                  <div className="who"><i style={{ background: profiles[c.user_id]?.color || '#8fa79e' }} />{profiles[c.user_id]?.name || 'Angler'}</div>
                  <div className="t">{c.qty > 1 ? `${c.qty} ` : ''}{speciesLabel(c.species)}{c.length != null ? `, ${c.length}"` : ''}</div>
                </div>
                <div className="d">{fmtDate(c.date)}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="section">
        <h3>Bite forecast <small>{fc.status === 'ok' ? `${Math.min(7, fc.fc.daily.time.length)} days` : ''}</small></h3>
        {fc.status === 'loading' && <div className="note" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className="spinner" />Loading forecast</div>}
        {fc.status === 'err' && <div className="note">Forecast unavailable right now. Check the connection and reopen the lake.</div>}
        {fc.status === 'ok' && (() => {
          const days = fc.fc.daily.time.slice(0, 7);
          const scores = days.map((_, i) => dayScore(fc.fc, i));
          const vals = scores.map(x => x?.score ?? 0);
          const best = vals.reduce((bi, v, i) => v > vals[bi] ? i : bi, 0);
          const today = scores[0];
          return (
            <>
              <SonarStrip values={vals} labels={days.map((t, i) => dayLabel(t, i).slice(0, 3))} activeIndex={0} leftLabel="Bite 7 days" rightLabel={`Peak ${dayLabel(days[best], best)} ${vals[best]}`} />
              <div className="gauges" style={{ marginBottom: 10 }}>
                <Gauge label="Bite" value={today ? String(today.score) : '-'} tone={today && today.score >= 70 ? 'g' : today && today.score >= 50 ? '' : 'o'} />
                <Gauge label="Wind" value={today?.w != null ? `${Math.round(today.w)} mph` : '-'} tone="c" />
                <Gauge label="Rain" value={today?.p != null ? `${Math.round(today.p)}%` : '-'} tone="c" />
                <Gauge label="Boat" value={fit.fit === 'big' ? '17 ft' : fit.fit === 'small' ? 'Elec' : fit.fit === 'hike' ? 'Hike' : 'Shore'} tone="o" />
              </div>
              <div className="list">
                {days.slice(0, 3).map((t, i) => {
                  const x = scores[i];
                  if (!x) return null;
                  const bits = [x.t != null ? `${Math.round(x.t)}°` : null, x.w != null ? `${Math.round(x.w)} mph wind` : null, x.p != null ? `${Math.round(x.p)}% rain` : null].filter(Boolean).join(' · ');
                  return (
                    <div key={t} className="prow" style={{ cursor: 'default' }}>
                      <Score n={x.score} />
                      <div style={{ minWidth: 0 }}>
                        <div className="pname">{dayLabel(t, i)}</div>
                        <div className="pwhy">{whyText(x)}</div>
                        <div className="pmeta">{bits}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          );
        })()}
      </div>

      <div className="section">
        <h3>Solunar today <small>{sol.illum}% moon</small></h3>
        <div className="kv">
          <span className="k">Major periods</span><span className="v">{sol.majors.join(', ')}</span>
          <span className="k">Minor periods</span><span className="v">{sol.minors.join(', ')}</span>
        </div>
      </div>
    </Sheet>
  );
}
