// scout-core.js
// Pure logic for the Scout aggregator: candidate normalisation, cross-source
// de-duplication/merging, sorting, filtering and CSV export.
//
// Deliberately free of `chrome`, `document` and `window` so it can be imported
// directly by Vitest (tests/scout-core.test.js) as well as by the Scout page.

// ─── Source metadata ───────────────────────────────────────────────────────────
// `priority` breaks ties when two sources disagree on a non-numeric field:
// lower wins. Ordering reflects how canonical each site's character identity is
// (WoWProgress/Raider.IO link to a real character page; GoW is reconstructed
// from a Blizzard render URL, so it is the least authoritative).

export const SOURCE_META = {
    wowprogress:  { label: 'WoWProgress',   colour: '#4a90d9', priority: 1 },
    raiderio:     { label: 'Raider.IO',     colour: '#00b35a', priority: 2 },
    guildsofwow:  { label: 'Guilds of WoW', colour: '#9B59B6', priority: 3 },
};

export const SOURCE_IDS = Object.keys(SOURCE_META);

// WarcraftLogs was harvested as a fourth source by opening its /recruitment/
// page in a background tab. It is no longer a source, for a reason that cannot
// be engineered around: WarcraftLogs sits behind an aggressive Cloudflare
// configuration, so the one source that most needed a tab was also the one most
// likely to be handed a challenge instead of a listing — which is the very cost
// pre-flight scouting exists to avoid paying.
//
// The obvious fix, asking their v2 API for the listing instead, is not available:
// the Client API's root Query exposes characterData, gameData, guildData,
// progressRaceData, rateLimitData, reportData, userData, worldData and two report
// component fields, and nothing across the whole published schema describes a
// recruitment post. (The recruitment feature's Discord integration is an outbound
// webhook — WarcraftLogs pushing new posts to a channel — not something a client
// can query.) So WarcraftLogs stays what it is best at and is still the most
// valuable thing here: the parse data every candidate is ranked by.
//
// Kept as an id so settings written by an older version — a stored scoutSources
// list, a saved source filter — are recognised and dropped rather than silently
// narrowing a filter to a source that can never match.
export const RETIRED_SOURCE_IDS = ['warcraftlogs'];

// ─── Identity ──────────────────────────────────────────────────────────────────

// Realms arrive in three shapes across the four sites: "Tarren Mill",
// "tarren-mill" and "Tarren-Mill", plus apostrophes ("Kil'jaeden"). Dedup only
// works if all of them collapse to one slug — this is what makes the same
// player posting on three sites become one row instead of three.
export function slugRealm(realm) {
    let value = String(realm || '').trim();

    // WoWProgress percent-encodes spaces in its character hrefs
    // ("/character/eu/Tarren%20Mill/…"), so without decoding first this yields
    // "tarren%20mill" and never matches Raider.IO's "tarren-mill" — every
    // multi-word realm would defeat de-duplication. decodeURIComponent throws
    // on a stray '%', so an undecodable value is used as-is.
    try { value = decodeURIComponent(value); } catch { /* keep raw */ }

    return value
        .toLowerCase()
        .replace(/['’]/g, '')
        .replace(/[\s_]+/g, '-')
        .replace(/-+/g, '-');
}

export function makeCandidateKey({ region, realm, name }) {
    return `${String(region || '').toLowerCase()}/${slugRealm(realm)}/${String(name || '').trim().toLowerCase()}`;
}

// ─── Display names ─────────────────────────────────────────────────────────────

// Storage uses lowercase underscore keys ('demon_hunter', 'deathknight').
// Naively replacing underscores gets 'demon hunter' right but leaves
// 'deathknight' as one word, so the two irregular names are spelled out.
const CLASS_KEYS = [
    'warrior', 'paladin', 'hunter', 'rogue', 'priest', 'shaman', 'mage',
    'warlock', 'monk', 'druid', 'deathknight', 'demon_hunter', 'evoker',
];

const CLASS_LABELS = {
    deathknight:  'Death Knight',
    demon_hunter: 'Demon Hunter',
};

export function classLabel(playerClass) {
    if (!playerClass) return null;
    if (CLASS_LABELS[playerClass]) return CLASS_LABELS[playerClass];
    return playerClass.charAt(0).toUpperCase() + playerClass.slice(1);
}

// The inverse: a display name from a site or an API ("Death Knight") back to the
// storage key. Mirrors normalizeClassName() in content/common.js, which cannot be
// imported here (classic script, no exports) — the two irregular names are the
// only reason either function exists.
export function normalizeClassKey(name) {
    if (!name) return null;
    const lower = String(name).toLowerCase().replace(/[\s_-]+/g, '');
    if (lower === 'deathknight')  return 'deathknight';
    if (lower === 'demonhunter')  return 'demon_hunter';
    return CLASS_KEYS.includes(lower) ? lower : null;
}

// Blizzard's official class icons, bundled under img/class/ so the table renders
// the same offline and makes no third-party request to draw a row. File names are
// the storage class keys, so this is a path join rather than a lookup table.
// Returns null for an unknown class — a row with no class shows no icon rather
// than a broken image.
export function classIconUrl(playerClass) {
    return CLASS_KEYS.includes(playerClass) ? `../../img/class/${playerClass}.jpg` : null;
}

// ─── Role inference ────────────────────────────────────────────────────────────

// Four classes have no tank or healer specialisation at all, so knowing the class
// settles the role outright — no markup reading, no API call, no guess. Every
// other class has at least one non-DPS spec, so its role stays unknown until a
// site says otherwise or WarcraftLogs resolves it from the spec they ranked as.
//
// This matters beyond the role column: a candidate with a known role is scored
// with a single-metric query instead of the heavier 'auto' lookup that fetches
// both DPS and HPS rankings, and it can never be mis-scored by a listing that
// advertised the wrong role.
export const DPS_ONLY_CLASSES = ['hunter', 'mage', 'rogue', 'warlock'];

export function roleFromClass(playerClass) {
    return DPS_ONLY_CLASSES.includes(playerClass) ? 'dps' : null;
}

// ─── Normalisation ─────────────────────────────────────────────────────────────

function num(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = typeof value === 'number' ? value : parseFloat(value);
    return Number.isFinite(n) ? n : null;
}

// ─── Listing date ──────────────────────────────────────────────────────────────

// When the character posted (or last refreshed) their looking-for-guild listing,
// as epoch milliseconds. Each site prints this differently, so the harvesters
// pass along whatever they found — a unix timestamp (WoWProgress's `data-ts` is
// in seconds), an ISO string from a <time datetime>, or display text such as
// "3 days ago" / "yesterday" — and this is the one place it is interpreted.
//
// Returns null for anything it cannot read. A missing date sorts last rather
// than being guessed: an invented "now" would float a stale listing to the top
// of the one sort that exists to push stale listings down.
const RELATIVE_UNITS_MS = {
    second: 1000,
    minute: 60 * 1000,
    hour:   60 * 60 * 1000,
    day:    24 * 60 * 60 * 1000,
    week:   7 * 24 * 60 * 60 * 1000,
    month:  30 * 24 * 60 * 60 * 1000,
    year:   365 * 24 * 60 * 60 * 1000,
};

const RELATIVE_ALIASES = {
    sec: 'second', secs: 'second', s: 'second',
    min: 'minute', mins: 'minute', m: 'minute',
    hr: 'hour', hrs: 'hour', h: 'hour',
    d: 'day', w: 'week', wk: 'week', wks: 'week',
    mo: 'month', mos: 'month', y: 'year', yr: 'year', yrs: 'year',
};

// Anything before WoW's release is not a listing date — it is a parse of
// something else (an item level, a kill count) that happened to be numeric.
const EARLIEST_LISTING_MS = Date.UTC(2004, 0, 1);

export function parseListedDate(value, now = Date.now()) {
    if (value === null || value === undefined || value === '') return null;

    if (typeof value === 'number' || /^\s*\d{9,13}\s*$/.test(String(value))) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) return null;
        // Ten digits is a unix timestamp in seconds; thirteen is milliseconds.
        const ms = n < 1e12 ? n * 1000 : n;
        return ms >= EARLIEST_LISTING_MS && ms <= now + RELATIVE_UNITS_MS.day ? ms : null;
    }

    const text = String(value).trim().toLowerCase();
    if (!text) return null;

    if (/^(just now|now|moments? ago|a few seconds ago)$/.test(text)) return now;
    if (text === 'today')     return now;
    if (text === 'yesterday') return now - RELATIVE_UNITS_MS.day;

    // "3 days ago", "an hour ago", "a month ago", "2h ago", "5 mins ago" — and the
    // same without "ago": Raider.IO's Published column prints a bare age ("3d",
    // "2w") through its short-duration formatter, which only ever names the
    // largest unit, so working backwards from it is exact to that unit. A word
    // count needs a space after it so "ad" or "am" cannot read as "1 d"/"1 m".
    const rel = text.match(/^(?:about\s+|over\s+|almost\s+)?(?:(\d+)\s*|(an?|one)\s+)([a-z]+?)s?(?:\s+ago)?$/);
    if (rel) {
        const count = rel[1] !== undefined ? parseInt(rel[1], 10) : 1;
        const unit  = RELATIVE_UNITS_MS[rel[3]] ? rel[3] : RELATIVE_ALIASES[rel[3]];
        if (unit) return now - count * RELATIVE_UNITS_MS[unit];
        return null;
    }

    // Absolute dates. Date.parse understands ISO and the "Sep 26, 2026" shape;
    // anything it misreads into the future or before WoW existed is rejected.
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= EARLIEST_LISTING_MS && parsed <= now + RELATIVE_UNITS_MS.day) {
        return parsed;
    }
    return null;
}

// "3d ago" for the table cell. Coarse on purpose: the column answers "is this
// listing fresh", and minutes of precision would only make it harder to scan.
export function formatListedAge(listedAt, now = Date.now()) {
    if (listedAt === null || listedAt === undefined) return null;
    const diff = Math.max(0, now - listedAt);
    if (diff < RELATIVE_UNITS_MS.hour)  return 'just now';
    if (diff < RELATIVE_UNITS_MS.day)   return `${Math.floor(diff / RELATIVE_UNITS_MS.hour)}h ago`;
    if (diff < RELATIVE_UNITS_MS.week * 2) return `${Math.floor(diff / RELATIVE_UNITS_MS.day)}d ago`;
    if (diff < RELATIVE_UNITS_MS.month * 2) return `${Math.floor(diff / RELATIVE_UNITS_MS.week)}w ago`;
    if (diff < RELATIVE_UNITS_MS.year)  return `${Math.floor(diff / RELATIVE_UNITS_MS.month)}mo ago`;
    return `${Math.floor(diff / RELATIVE_UNITS_MS.year)}y ago`;
}

// ─── Listing age filter ────────────────────────────────────────────────────────

// The choices every "listed within" control offers, in days. One list so Scout's
// filter panel, the options page and the popup cannot drift apart; 0 is "any".
export const LISTED_AGE_OPTIONS = [1, 3, 7, 14, 30, 90];

export const DAY_MS = RELATIVE_UNITS_MS.day;

// True when a listing is recent enough for a "listed within N days" filter.
// An unknown date is always kept, for the same reason a minimum never rejects a
// stat the site did not report (quirk 36): the date markup is unverified on two
// of the three sites, and treating "could not read it" as "too old" would
// silently empty a source whose selector drifted. content/common.js carries a
// copy (isListedWithin) for the site filters; tests/common.test.js asserts the
// two agree.
export function isListedWithin(listedAt, maxDays, now = Date.now()) {
    if (!(maxDays > 0)) return true;
    if (listedAt === null || listedAt === undefined) return true;
    return now - listedAt <= maxDays * DAY_MS;
}

// Turn one raw scraped row into a canonical candidate. Returns null when the
// row lacks the identity needed to score it — a nameless row is not a lead.
export function normalizeCandidate(raw, source, now = Date.now()) {
    if (!raw) return null;
    const name   = String(raw.name || '').trim();
    const realm  = slugRealm(raw.realm);
    const region = String(raw.region || '').trim().toLowerCase();
    if (!name || !realm || !region) return null;

    // A class with no tank or healer spec settles its own role, so fill it in
    // where the listing did not. This is not the "default to dps" the comment
    // below warns about — a mage cannot be anything else — so it is safe to let
    // it win a merge, and it is recorded with the source that supplied the class.
    const playerClass = raw.playerClass || null;
    const role        = raw.role || roleFromClass(playerClass);

    return {
        key:         makeCandidateKey({ region, realm, name }),
        name,
        realm,
        region,
        // role is intentionally left null when unknown rather than defaulted to
        // 'dps' here: a null loses to a real role during merge, a fake 'dps'
        // would win and score a healer against a DPS threshold.
        role,
        playerClass,
        ilvl:        num(raw.ilvl),
        mythicKills: num(raw.mythicKills),
        // Bosses in the current tier. Only the Raider.IO cross-reference knows
        // it — the listings print a bare kill count — so it is usually filled in
        // later rather than harvested.
        mythicTotal: num(raw.mythicTotal),
        mplusScore:  num(raw.mplusScore),
        // When they posted or last bumped their looking-for-guild listing.
        listedAt:    parseListedDate(raw.listed, now),
        note:        raw.note ? String(raw.note).trim().slice(0, 300) : null,
        sources:     [source],
        // Which source supplied role/playerClass. Only meaningful once a
        // candidate has been merged, when `sources[0]` no longer identifies it.
        origins:     {
            role:        role        ? source : null,
            playerClass: playerClass ? source : null,
        },
        links:       raw.link ? { [source]: raw.link } : {},
        wcl:         null,
    };
}

// ─── Merge ─────────────────────────────────────────────────────────────────────

function preferHigher(a, b) {
    if (a === null || a === undefined) return b ?? null;
    if (b === null || b === undefined) return a;
    return Math.max(a, b);
}

// Picks between two values by source authority and reports which source the
// winner came from, so the merged candidate can remember it (see mergeCandidate).
// A null/undefined never wins over a real value, whatever its source ranks.
function preferByPriority(a, b, sourceA, sourceB) {
    const hasA = a !== null && a !== undefined;
    const hasB = b !== null && b !== undefined;
    if (!hasA && !hasB) return { value: null,  source: null };
    if (!hasA)          return { value: b,     source: sourceB };
    if (!hasB)          return { value: a,     source: sourceA };
    const pa = SOURCE_META[sourceA]?.priority ?? 99;
    const pb = SOURCE_META[sourceB]?.priority ?? 99;
    return pa <= pb ? { value: a, source: sourceA } : { value: b, source: sourceB };
}

// Merge `incoming` into `existing`, in place-safe fashion (returns a new object).
//
// Numeric stats take the HIGHER value: each site snapshots a character at a
// different time, and gear/progress only goes up, so the max is the freshest
// reading. Class/role take the more authoritative source (see SOURCE_META).
export function mergeCandidate(existing, incoming) {
    const incomingSource = incoming.sources[0];

    // Compare against the source that actually supplied each surviving value,
    // not existing.sources[0]. After an earlier merge the two differ: a
    // candidate first seen on WoWProgress with no role, then given one by
    // Guilds of WoW, still lists WoWProgress first — so comparing on
    // sources[0] would weigh a GoW role with WoWProgress's authority and let it
    // beat a Raider.IO role arriving next. `origins` carries that provenance.
    const originOf = (candidate, field) =>
        candidate.origins?.[field] ?? candidate.sources[0];

    const role        = preferByPriority(existing.role, incoming.role,
                                         originOf(existing, 'role'), originOf(incoming, 'role'));
    const playerClass = preferByPriority(existing.playerClass, incoming.playerClass,
                                         originOf(existing, 'playerClass'), originOf(incoming, 'playerClass'));

    return {
        ...existing,
        role:        role.value,
        playerClass: playerClass.value,
        origins:     { role: role.source, playerClass: playerClass.source },
        ilvl:        preferHigher(existing.ilvl, incoming.ilvl),
        mythicKills: preferHigher(existing.mythicKills, incoming.mythicKills),
        // Not preferHigher: the boss count describes the raid, not the player,
        // so there is no "freshest reading" to pick — first known value wins.
        mythicTotal: existing.mythicTotal ?? incoming.mythicTotal ?? null,
        mplusScore:  preferHigher(existing.mplusScore, incoming.mplusScore),
        // The most recent listing across sites: someone who bumped their post
        // on one site yesterday is looking now, however old their other post.
        listedAt:    preferHigher(existing.listedAt, incoming.listedAt),
        note:        existing.note || incoming.note,
        sources:     existing.sources.includes(incomingSource)
                        ? existing.sources
                        : [...existing.sources, incomingSource],
        links:       { ...incoming.links, ...existing.links },
    };
}

// Collapse a flat list of candidates from every source into unique players.
// Preserves first-seen order so the harvest order (source order) is stable.
export function mergeCandidates(candidates) {
    const byKey = new Map();
    for (const candidate of candidates) {
        if (!candidate) continue;
        const existing = byKey.get(candidate.key);
        byKey.set(candidate.key, existing ? mergeCandidate(existing, candidate) : candidate);
    }
    return Array.from(byKey.values());
}

// Mythic progress as an officer reads it. A bare "6" says nothing without the
// tier's boss count — 6/8 is most of a tier, 6/12 is a third of one, and the
// denominator changes with every raid. Falls back to the bare number when only a
// listing supplied the kills and nothing supplied the total.
// WarcraftLogs' own colour bands for a parse percentile, named after the item
// qualities they borrow. Officers read these colours on WarcraftLogs every day,
// so a purple 80 means something before the number is even read. Returns null
// for a missing value so the caller can render a dash.
export function parseTier(percent) {
    if (percent === null || percent === undefined || !Number.isFinite(percent)) return null;
    const p = Math.floor(percent);
    if (p >= 100) return 'artifact';
    if (p >= 99)  return 'astounding';
    if (p >= 95)  return 'legendary';
    if (p >= 75)  return 'epic';
    if (p >= 50)  return 'rare';
    if (p >= 25)  return 'uncommon';
    return 'common';
}

export function formatMythicProgress(candidate) {
    const killed = candidate?.mythicKills;
    if (killed === null || killed === undefined) return null;
    const total = candidate.mythicTotal;
    return total ? `${killed}/${total}` : String(killed);
}

// ─── Score classification ──────────────────────────────────────────────────────

// True when WarcraftLogs gave a definitive answer that this character has no
// logs — as opposed to a lookup that failed or never ran.
//
// The distinction carries the whole no-logs filtering rule: `notFound` (or a
// successful lookup with both metrics null) is real information about the
// candidate, so Scout can act on it. An `error` is information about the
// *request*, not the player, so it must never remove anyone.
export function hasNoLogs(score) {
    if (!score || score.error) return false;
    return !!score.notFound || (score.best === null && score.median === null);
}

// Whether a score was actually obtained (used to tell "we know they're empty"
// apart from "we never asked").
export function isScored(score) {
    return !!score && !score.error;
}

// ─── Score error reporting ─────────────────────────────────────────────────────

// Turns a raw scoring error into something an officer can act on.
//
// Scoring failures fail *open* — an unscored candidate is never hidden — which is
// right, but it meant a lookup failing for every single candidate produced a
// table of identical "⚠ WCL err" badges and no explanation anywhere except each
// badge's hover tooltip. That is precisely the silent-wrong-result Scout's
// fail-visible rule exists to prevent (quirk 23), just applied to scoring instead
// of harvesting.
//
// Returns { headline, hint } — hint is null when the raw message is already the
// most specific thing we can say.
export function describeScoreError(message) {
    const raw = String(message || 'UNKNOWN_ERROR');

    if (raw === 'NO_CREDENTIALS') return {
        headline: 'No WarcraftLogs API credentials',
        hint: 'Add a Client ID and Secret in Settings → WarcraftLogs.',
    };
    if (raw === 'NO_RESPONSE') return {
        headline: 'The background service worker did not answer',
        hint: 'Chrome may have shut it down mid-run. Re-run the scout; if it keeps happening, ' +
              'reload the extension at chrome://extensions and check its service-worker console.',
    };
    if (raw === 'FETCH_TIMEOUT') return {
        headline: 'WarcraftLogs did not respond in time',
        hint: 'Usually a slow connection or a WarcraftLogs outage. Re-run to retry — nothing was cached.',
    };
    if (raw.startsWith('RATE_LIMITED')) return {
        headline: 'WarcraftLogs rate limit',
        hint: 'Wait for the cooldown and re-run; cached scores make the re-run cheap.',
    };
    if (raw.startsWith('CLOUDFLARE_BLOCKED')) return {
        headline: 'Cloudflare is challenging API requests',
        hint: 'Open warcraftlogs.com in a normal tab and complete the check, then re-run.',
    };
    if (raw.startsWith('WCL token request failed')) return {
        headline: raw,
        // A 401 here is the credentials themselves; anything else is the token
        // endpoint, which is a different problem with a different fix.
        hint: raw.includes('(401)') || raw.includes('(403)')
            ? 'The Client ID or Secret is wrong or has been revoked. Re-enter them in ' +
              'Settings → WarcraftLogs and use Test connection.'
            : 'The WarcraftLogs OAuth endpoint rejected the request. Try Test connection in ' +
              'Settings → WarcraftLogs to see the full response.',
    };
    if (raw.startsWith('WCL GraphQL error')) return {
        headline: raw,
        hint: 'WarcraftLogs accepted the request but rejected the query, which usually means their ' +
              'API schema changed. This needs an extension fix — please report the message above.',
    };
    if (raw.startsWith('WCL query failed')) return {
        headline: raw,
        hint: 'WarcraftLogs returned an HTTP error for the query itself.',
    };
    return { headline: raw, hint: null };
}

// Groups the scored candidates by failure so one banner line can stand in for
// every row that failed the same way, rather than one line per candidate.
export function summarizeScoreErrors(candidates) {
    const counts = new Map();
    for (const candidate of candidates) {
        const error = candidate?.wcl?.error;
        if (!error) continue;
        counts.set(error, (counts.get(error) || 0) + 1);
    }
    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([message, count]) => ({ message, count, ...describeScoreError(message) }));
}

// ─── Filtering ─────────────────────────────────────────────────────────────────

// Applies the WoWProgress-tab filters to a candidate. Used by the fetch adapter,
// which parses raw HTML and therefore has no content script to filter for it.
// Mirrors filterPlayers() in src/content/wowprogress.js — a null field always
// passes, matching the "never hide on missing data" rule used site-side.
export function passesWowProgressFilters(candidate, settings = {}) {
    const {
        selectedRegions = [], minIlvl = 0, maxIlvl = 0,
        selectedClasses = [], guildFilter = 'any', maxListedDays = 0, now = Date.now(),
    } = settings;

    if (selectedRegions.length && candidate.region &&
        !selectedRegions.some(r => r.toLowerCase() === candidate.region)) return false;

    if (candidate.ilvl !== null) {
        if (minIlvl > 0 && candidate.ilvl < minIlvl) return false;
        if (maxIlvl > 0 && candidate.ilvl > maxIlvl) return false;
    }

    if (selectedClasses.length && candidate.playerClass &&
        !selectedClasses.includes(candidate.playerClass)) return false;

    if (guildFilter === 'in'  && candidate.inGuild === false) return false;
    if (guildFilter === 'out' && candidate.inGuild === true)  return false;

    if (!isListedWithin(candidate.listedAt, maxListedDays, now)) return false;

    return true;
}

// ─── Sorting ───────────────────────────────────────────────────────────────────

const SORT_ACCESSORS = {
    name:        c => c.name?.toLowerCase() ?? '',
    realm:       c => c.realm ?? '',
    region:      c => c.region ?? '',
    playerClass: c => c.playerClass ?? '',
    role:        c => c.role ?? '',
    ilvl:        c => c.ilvl,
    mythicKills: c => c.mythicKills,
    mplusScore:  c => c.mplusScore,
    listedAt:    c => c.listedAt,
    // Grouped by difficulty: see parseSortValue().
    wclBest:     c => parseSortValue(c.wcl, 'best'),
    wclMedian:   c => parseSortValue(c.wcl, 'median'),
    sources:     c => c.sources.length,
};

// A parse only means something next to parses from the same raid difficulty:
// mythic fields are stronger, so a mythic 60% can be the better player than a
// heroic 80%, and one list of raw percentages mixing the two ranks them wrongly.
// So the parse sort groups first — every mythic parse, then heroic, then normal,
// then parses whose difficulty is unknown (a score cached before it was
// recorded) — and ranks by percentage within each group. Encoded as one number
// (difficulty × 1000 + percent) so the generic sort, including its ascending
// direction and missing-values-last rule, needs no special case. The per-site
// sort in content/common.js (wclSortValue) uses the same encoding.
export function parseSortValue(score, field = 'median') {
    if (!score) return null;
    const other = field === 'median' ? 'best' : 'median';
    const value = score[field] ?? score[other] ?? null;
    if (value === null || value === undefined) return null;
    return (Number(score.difficulty) || 0) * 1000 + value;
}

export const DIFFICULTY_NAMES = { 3: 'normal', 4: 'heroic', 5: 'mythic' };

// Sorts a copy. Missing values always sort last regardless of direction — an
// unscored row sinking to the bottom is far more useful to an officer than it
// jumping to the top on an ascending sort.
export function sortCandidates(candidates, key, direction = 'desc') {
    const accessor = SORT_ACCESSORS[key];
    if (!accessor) return [...candidates];
    const sign = direction === 'asc' ? 1 : -1;

    return [...candidates].sort((a, b) => {
        const av = accessor(a);
        const bv = accessor(b);
        const aMissing = av === null || av === undefined || av === '';
        const bMissing = bv === null || bv === undefined || bv === '';
        if (aMissing && bMissing) return 0;
        if (aMissing) return 1;
        if (bMissing) return -1;
        if (typeof av === 'string' || typeof bv === 'string') {
            return String(av).localeCompare(String(bv)) * sign;
        }
        return (av - bv) * sign;
    });
}

// ─── Text search ───────────────────────────────────────────────────────────────

export function matchesQuery(candidate, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    return [candidate.name, candidate.realm, candidate.region, candidate.playerClass, candidate.role, candidate.note]
        .some(field => field && String(field).toLowerCase().includes(q));
}

// ─── Profile links ─────────────────────────────────────────────────────────────

// ─── Structured filters ────────────────────────────────────────────────────────
// The search box answers "where is Thrall"; these answer "who is worth talking
// to". Kept here, pure and testable, rather than inline in the page: they decide
// what an officer does and does not see, which is exactly the logic that should
// not live only in an event handler.
//
// Every field is opt-in — an empty list or a zero minimum means "no opinion" —
// so the default shape hides nobody. That matters because these persist: a
// filter an officer set weeks ago is still applied on their next run, and one
// that silently excluded everyone would look like a broken harvest.

export const DEFAULT_FILTERS = {
    roles:       [],   // 'tank' | 'healer' | 'dps'
    classes:     [],   // storage class names, e.g. 'demon_hunter'
    regions:     [],   // lowercase, e.g. 'eu'
    sources:     [],   // SOURCE_IDS
    minIlvl:     0,
    minMplus:    0,
    minMythic:   0,
    maxMythic:   0,    // cap on mythic kills; 0 = no cap
    maxAgeDays:  0,    // listed within N days; 0 = any age
    multiSource: false,
};

// Coerces whatever came back from storage into the shape the filter expects.
// Stored settings outlive the code that wrote them: a key that has since changed
// type, or a list that arrived as a string, must not throw during a render.
export function normalizeFilters(raw) {
    const list = (value) => (Array.isArray(value) ? value.filter(v => typeof v === 'string' && v) : []);
    const num  = (value) => {
        const n = typeof value === 'number' ? value : parseFloat(value);
        return Number.isFinite(n) && n > 0 ? n : 0;
    };
    const input = raw && typeof raw === 'object' ? raw : {};
    return {
        roles:       list(input.roles).map(r => r.toLowerCase()),
        classes:     list(input.classes),
        regions:     list(input.regions).map(r => r.toLowerCase()),
        // A source that no longer exists is dropped, not kept: a stored filter
        // naming only WarcraftLogs would otherwise match nothing at all and read
        // as a harvest that found nobody.
        sources:     list(input.sources).filter(id => SOURCE_IDS.includes(id)),
        minIlvl:     num(input.minIlvl),
        minMplus:    num(input.minMplus),
        minMythic:   num(input.minMythic),
        maxMythic:   num(input.maxMythic),
        maxAgeDays:  num(input.maxAgeDays),
        multiSource: input.multiSource === true,
    };
}

// How many filters are actually narrowing the list — drives the count on the
// Filters button, so an officer can tell at a glance that a short list is their
// own doing rather than a bad harvest.
export function activeFilterCount(filters) {
    const f = normalizeFilters(filters);
    return f.roles.length + f.classes.length + f.regions.length + f.sources.length
         + (f.minIlvl   > 0 ? 1 : 0)
         + (f.minMplus  > 0 ? 1 : 0)
         + (f.minMythic > 0 ? 1 : 0)
         + (f.maxMythic > 0 ? 1 : 0)
         + (f.maxAgeDays > 0 ? 1 : 0)
         + (f.multiSource ? 1 : 0);
}

export function hasActiveFilters(filters) {
    return activeFilterCount(filters) > 0;
}

// A missing value never fails a minimum. Sites report different subsets — a
// WoWProgress row carries no M+ score at all — so treating absent as zero would
// quietly drop every candidate from the sites that do not publish that stat,
// which is the same trap the site-side filters avoid (quirk 6).
function passesMinimum(value, minimum) {
    if (!(minimum > 0)) return true;
    return value === null || value === undefined || value >= minimum;
}

// The mirror image, for the one stat worth capping: an 8/8 raider is unlikely to
// join a guild on 4/8, while a 5/8 one might, so an officer can exclude the
// overqualified. Same rule for a missing value — an unreported kill count is not
// proof of being over the cap.
function passesMaximum(value, maximum) {
    if (!(maximum > 0)) return true;
    return value === null || value === undefined || value <= maximum;
}

export function matchesFilters(candidate, filters, now = Date.now()) {
    if (!candidate) return false;
    const f = normalizeFilters(filters);

    if (f.roles.length   && !(candidate.role        && f.roles.includes(candidate.role))) return false;
    if (f.classes.length && !(candidate.playerClass && f.classes.includes(candidate.playerClass))) return false;
    if (f.regions.length && !(candidate.region      && f.regions.includes(String(candidate.region).toLowerCase()))) return false;

    if (f.sources.length) {
        const seen = Array.isArray(candidate.sources) ? candidate.sources : [];
        if (!seen.some(source => f.sources.includes(source))) return false;
    }

    if (f.multiSource && !(Array.isArray(candidate.sources) && candidate.sources.length > 1)) return false;

    if (!passesMinimum(candidate.ilvl,        f.minIlvl))   return false;
    if (!passesMinimum(candidate.mplusScore,  f.minMplus))  return false;
    if (!passesMinimum(candidate.mythicKills, f.minMythic)) return false;
    if (!passesMaximum(candidate.mythicKills, f.maxMythic)) return false;
    if (!isListedWithin(candidate.listedAt, f.maxAgeDays, now)) return false;

    return true;
}

// ─── Loading more ──────────────────────────────────────────────────────────────
// "Load more" harvests the next page of each source and folds it into the list
// already on screen. Unlike mergeCandidates, which builds a list from nothing,
// this has to update candidates the page already holds *in place*: the table's
// row index, the scoring pass and the Raider.IO pass all hold them by reference,
// and a replacement object would leave a rendered row pointing at a stale copy.
//
// Returns the genuinely new candidates (merged among themselves, first-seen
// order) and the existing ones the page touched. An already-scored candidate
// keeps its role: scoring replaced the listing's claim with the role WarcraftLogs
// resolved (quirk 33), and a later page must not undo that.
export function absorbCandidates(existing, incoming) {
    const byKey = new Map(existing.map(c => [c.key, c]));
    const fresh   = new Map();
    const updated = new Set();

    for (const candidate of incoming) {
        if (!candidate) continue;
        const known = byKey.get(candidate.key);
        if (known) {
            const merged = mergeCandidate(known, candidate);
            if (known.wcl) { merged.role = known.role; merged.origins = { ...merged.origins, role: known.origins?.role ?? null }; }
            Object.assign(known, merged);
            updated.add(known);
            continue;
        }
        const pending = fresh.get(candidate.key);
        fresh.set(candidate.key, pending ? mergeCandidate(pending, candidate) : candidate);
    }
    return { added: Array.from(fresh.values()), updated: Array.from(updated) };
}

// Whether a page from a newest-first listing proves the rest of the listing is
// older than `maxDays`. Every row on the next page is older than every row on
// this one, so a single dated row past the limit is enough — the rows a site's
// own filters hid do not change that. Undated rows prove nothing.
export function reachedAgeLimit(candidates, maxDays, now = Date.now()) {
    if (!(maxDays > 0)) return false;
    return candidates.some(c => c?.listedAt !== null && c?.listedAt !== undefined &&
                                now - c.listedAt > maxDays * DAY_MS);
}

// "tarren-mill" → "Tarren Mill" for display. The slug is what keys, links and
// de-duplication use (quirk 25); this is only the label under a name. Apostrophes
// were dropped by slugging and are not guessed back.
export function realmLabel(slug) {
    return String(slug || '')
        .split('-')
        .filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

export function profileLinks(candidate) {
    const { region, realm, name } = candidate;
    return {
        ...candidate.links,
        warcraftlogs: `https://www.warcraftlogs.com/character/${region}/${realm}/${encodeURIComponent(name)}`,
        raiderio:     candidate.links.raiderio ||
                      `https://raiderio.com/characters/${region}/${realm}/${encodeURIComponent(name)}`,
    };
}

// ─── Export ────────────────────────────────────────────────────────────────────

const CSV_COLUMNS = [
    ['name',        c => c.name],
    ['realm',       c => c.realm],
    ['region',      c => c.region],
    ['class',       c => c.playerClass],
    ['role',        c => c.role],
    ['ilvl',        c => c.ilvl],
    ['mythic_kills', c => c.mythicKills],
    ['mythic_total', c => c.mythicTotal],
    ['mplus_score', c => c.mplusScore],
    ['wcl_best',    c => c.wcl?.best],
    ['wcl_median',  c => c.wcl?.median],
    ['wcl_difficulty', c => DIFFICULTY_NAMES[c.wcl?.difficulty] ?? null],
    ['listed_at',   c => c.listedAt ? new Date(c.listedAt).toISOString() : null],
    ['sources',     c => c.sources.join(' ')],
    ['note',        c => c.note],
    ['warcraftlogs_url', c => profileLinks(c).warcraftlogs],
];

function csvCell(value) {
    if (value === null || value === undefined) return '';
    const str = String(value);
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function toCsv(candidates) {
    const header = CSV_COLUMNS.map(([name]) => name).join(',');
    const rows = candidates.map(c => CSV_COLUMNS.map(([, get]) => csvCell(get(c))).join(','));
    return [header, ...rows].join('\n');
}

// In-game whisper lists want Name-Realm, which is what the WoW client accepts
// for a cross-realm whisper. Realm slugs are de-slugified back to PascalCase.
export function toWhisperList(candidates) {
    return candidates
        .map(c => `${c.name}-${c.realm.split('-').map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('')}`)
        .join('\n');
}

// ─── Concurrency ───────────────────────────────────────────────────────────────
// Same pool as common.js runWithConcurrency, re-exported here so the Scout page
// and the tests can use it without depending on a content-script global.

export async function runWithConcurrency(items, worker, limit = 4) {
    const queue = [...items];
    const runners = [];
    for (let i = 0; i < Math.min(limit, queue.length); i++) {
        runners.push((async () => {
            while (queue.length) await worker(queue.shift());
        })());
    }
    await Promise.all(runners);
}
