// guildsofwow.js — content script for guildsofwow.com

function getCardClass(card) {
    const classIcon = card.querySelector('img[src*="class-icons"]');
    return normalizeClassName(classIcon?.alt ?? null);
}

// ─── Stat row lookup ────────────────────────────────────────────────────────
// GoW's recruit cards moved their stats (iLvL / Raid / M+ / PvP) out of
// <fieldset><legend> pairs into `.roster-summary-stat` blocks, each labelled
// by `.roster-summary-stat-label` rather than a <legend>. The old
// fieldset/legend lookup still runs first — cheap, and kept in case a
// template still uses it somewhere — before falling back to the new markup,
// so this survives GoW reverting either layout on a given page.
function findStatFieldset(card, legendText) {
    for (const fieldset of card.querySelectorAll('fieldset')) {
        if (fieldset.querySelector('legend')?.textContent.includes(legendText)) return fieldset;
    }
    return null;
}

function findRosterStat(card, labelText) {
    for (const stat of card.querySelectorAll('.roster-summary-stat')) {
        const label = stat.querySelector('.roster-summary-stat-label')?.textContent.trim().toLowerCase();
        if (label === labelText.toLowerCase()) return stat;
    }
    return null;
}

function getCardRole(card) {
    // Current markup: a role icon with an aria-label ("Damage" / "Healer" /
    // "Tank") inside the class badge, no longer a raider-role-N icon URL.
    const roleLabel = card.querySelector('.public-recruit-class nhea-icon[aria-label]')?.getAttribute('aria-label');
    if (roleLabel) {
        const normalized = roleLabel.trim().toLowerCase();
        if (normalized === 'tank')   return 'tank';
        if (normalized === 'healer') return 'healer';
        if (normalized === 'damage') return 'dps';
    }
    // Legacy fallback: the old dedicated role-icon image.
    const roleIcon = card.querySelector('img.role-icon[src]');
    if (!roleIcon) return null;
    const match = roleIcon.src.match(/raider-role-(\d+)/);
    if (!match) return null;
    return { '1': 'tank', '2': 'healer', '3': 'dps' }[match[1]] ?? null;
}

function getCardIlvl(card) {
    const fieldset = findStatFieldset(card, 'Item Level');
    if (fieldset) {
        const text = fieldset.querySelector('.main-stat')?.textContent.trim() ?? '';
        const val = parseFloat(text.split('/')[0]);
        return isNaN(val) ? null : val;
    }
    const stat = findRosterStat(card, 'ilvl');
    if (!stat) return null;
    const text = stat.querySelector('.main-stat')?.textContent.trim() ?? '';
    const val = parseFloat(text.split('/')[0]);
    return isNaN(val) ? null : val;
}

function getCardMythicKills(card) {
    const fieldset = findStatFieldset(card, 'Raid Progress');
    const stat = fieldset || findRosterStat(card, 'raid');
    if (!stat) return null;
    const text = stat.querySelector('.main-stat span')?.textContent.trim() ?? '';
    const mythic = text.match(/^(\d+)\/\d+\s*M/);
    if (mythic) return parseInt(mythic[1]);
    // GoW shows only the highest difficulty reached (e.g. "7/9 H").
    // Any progress that isn't Mythic means zero Mythic kills — not
    // "unknown" — so a min-Mythic-kills filter excludes Heroic-only
    // raiders instead of letting them pass on a null.
    if (/^\d+\/\d+/.test(text)) return 0;
    return null;
}

function getCardMythicPlusScore(card) {
    const fieldset = findStatFieldset(card, 'M+');
    const stat = fieldset || findRosterStat(card, 'm+');
    if (!stat) return null;
    const text = stat.querySelector('.main-stat span')?.textContent.trim() ?? '';
    const val = parseInt(text);
    return isNaN(val) ? null : val;
}

function getCardCharacter(card) {
    // GoW recruit cards have no character-page link. Identity is recovered from
    // the Blizzard avatar render URL, which encodes region + realm slug:
    //   https://render.worldofwarcraft.com/{region}/character/{realm}/…
    // The character name comes from the avatar alt (falling back to the title).
    const name = (card.querySelector('.card-icon img')?.getAttribute('alt')
        || card.querySelector('.card-title nhea-selectlist button')?.textContent
        || '').trim();
    if (!name) return null;

    // 'auto' when this card's role icon didn't parse — the API resolves it
    // from the ranked spec rather than defaulting a healer to DPS thresholds.
    const role = getCardRole(card) || 'auto';

    const renderSrc = card.querySelector('.card-icon img[src*="render.worldofwarcraft.com"]')?.getAttribute('src') || '';
    const rm = renderSrc.match(/render\.worldofwarcraft\.com\/([a-z]+)\/character\/([^/?]+)/i);
    if (rm) {
        return { region: rm[1].toLowerCase(), realm: rm[2].toLowerCase(), name, role };
    }

    // Fallback: the "Realm, REGION" text in the card sub-title.
    const subtitle = card.querySelector('.card-sub-title')?.textContent || '';
    const sm = subtitle.match(/([^,|]+),\s*([A-Za-z]{2})(?![A-Za-z])/);
    if (sm) {
        return {
            region: sm[2].toLowerCase(),
            realm:  sm[1].trim().replace(/\s+/g, '-').toLowerCase(),
            name,
            role,
        };
    }
    return null;
}

// ─── Standard filter ──────────────────────────────────────────────────────────

// Returns true when a card passes the standard (non-WCL) filters. Kept separate
// from the DOM write so the WCL pass can use the same answer directly rather
// than trusting `style.display`, which the page itself can reset.
function cardPassesStandardFilter(card, minIlvl, minMythicKills, minMythicPlusScore, selectedClasses, selectedRoles, maxListedDays, maxMythicKills) {
    if (card.dataset.wclHidden === 'true') return false;

    const ilvl        = getCardIlvl(card);
    const mythicKills = getCardMythicKills(card);
    const mplusScore  = getCardMythicPlusScore(card);
    const playerClass = getCardClass(card);
    const role        = getCardRole(card);

    return (minIlvl          === 0 || ilvl        === null || ilvl        >= minIlvl) &&
        (minMythicKills   === 0 || mythicKills  === null || mythicKills >= minMythicKills) &&
        (maxMythicKills   === 0 || mythicKills  === null || mythicKills <= maxMythicKills) &&
        (minMythicPlusScore === 0 || mplusScore  === null || mplusScore  >= minMythicPlusScore) &&
        (selectedClasses.length === 0 || playerClass === null || selectedClasses.includes(playerClass)) &&
        (selectedRoles.length   === 0 || role        === null || selectedRoles.includes(role)) &&
        isListedWithin(parseListedDate(readListedDate(card)), maxListedDays);
}

// Applies the standard filter to every card and returns the cards that passed.
// Only writes `style.display` when the value actually changes, so the attribute
// observer doesn't loop on its own writes.
function filterCards(minIlvl, minMythicKills, minMythicPlusScore, selectedClasses, selectedRoles, maxListedDays = 0, maxMythicKills = 0) {
    assertSelector('#recruits-list', document, 'GoW recruits-list');

    const passing = [];
    for (const card of document.querySelectorAll('#recruits-list .card')) {
        const visible = cardPassesStandardFilter(card, minIlvl, minMythicKills, minMythicPlusScore, selectedClasses, selectedRoles, maxListedDays, maxMythicKills);
        const wantDisplay = visible ? '' : 'none';
        if (card.style.display !== wantDisplay) card.style.display = wantDisplay;
        if (visible) passing.push(card);
    }
    return passing;
}

// ─── WCL scoring ──────────────────────────────────────────────────────────────

let gowWclThresholds  = { minBest: 0, minMedian: 0 };
let gowHiddenCount    = 0;
let gowSummaryAnchor  = null;

// `passingCards` is the set that passed the standard filter. WCL lookups are only
// made for those cards, so players already excluded by ilvl / kills / M+ / class /
// role / listing age never cost an API request.
async function applyWclScoring(wclSettings, passingCards) {
    gowWclThresholds = wclSettings;
    const cards = passingCards.filter(card => card.isConnected && !card.dataset.wclScored && card.dataset.wclHidden !== 'true');

    if (cards.length === 0) return;

    for (const card of cards) {
        const nameEl = card.querySelector('.character-name, h3, .card-title') || card;
        setBadgeState(nameEl, 'pending', null, gowWclThresholds, null);
    }

    const total = document.querySelectorAll('#recruits-list .card').length;
    gowHiddenCount = document.querySelectorAll('#recruits-list .card[data-wcl-hidden="true"]').length;
    // Re-resolve the anchor each pass: GoW can swap #recruits-list on a page
    // change, leaving a cached anchor detached (upsertFilterSummary would then
    // bail on its null parentNode and the summary would stop updating).
    if (!gowSummaryAnchor || !gowSummaryAnchor.isConnected) {
        gowSummaryAnchor = document.querySelector('#recruits-list');
    }
    upsertFilterSummary(gowSummaryAnchor, gowHiddenCount, total);

    await runWithConcurrency(cards, async (card) => {
        card.dataset.wclScored = 'pending';
        const character = getCardCharacter(card);
        const nameEl    = card.querySelector('.character-name, h3, .card-title') || card;

        if (!character) {
            card.dataset.wclScored = 'done';
            setBadgeState(nameEl, 'error', { error: 'Could not read character link' }, gowWclThresholds);
            return;
        }

        const score = await requestWclScore(character);
        card.dataset.wclScored = 'done';
        if (score.best   !== null && score.best   !== undefined) card.dataset.wclBest   = String(score.best);
        if (score.median !== null && score.median !== undefined) card.dataset.wclMedian = String(score.median);
        if (score.difficulty) card.dataset.wclDifficulty = String(score.difficulty);

        const badgeState = badgeStateForScore(score);
        const role       = effectiveRole(score, character.role);

        setBadgeState(nameEl, badgeState, score, gowWclThresholds, role);

        if (failsWclThresholds(score, gowWclThresholds, role)) {
            card.dataset.wclHidden = 'true';
            card.style.display = 'none';
            gowHiddenCount++;
        }
        upsertFilterSummary(gowSummaryAnchor, gowHiddenCount, total);
    }, wclSettings.concurrency || 4);

    if (wclSettings.sort) {
        const visibleCards = Array.from(document.querySelectorAll('#recruits-list .card')).filter(c => c.style.display !== 'none');
        sortByWclScore(visibleCards);
    }
}

// ─── Live settings re-evaluation ──────────────────────────────────────────────

const GOW_WCL_KEYS = ['gowWclEnabled', ...SHARED_WCL_KEYS];

watchSettings(GOW_WCL_KEYS, (changes) => {
    const allCards = Array.from(document.querySelectorAll('#recruits-list .card'));
    clearWclMarkers(allCards);
    gowHiddenCount = 0;
    loadSettingsAndFilter();
});

// ─── Main settings + filter pass ──────────────────────────────────────────────

function loadSettingsAndFilter() {
    chrome.storage.sync.get(
        ['gowMinIlvl', 'gowMinMythicKills', 'gowMaxMythicKills', 'gowMinMythicPlusScore', 'gowSelectedClasses', 'gowSelectedRoles',
         'gowMaxListedDays', 'gowWclEnabled', ...SHARED_WCL_KEYS],
        function(options) {
            const passing = filterCards(
                parseFloat(options.gowMinIlvl)          || 0,
                parseInt(options.gowMinMythicKills)      || 0,
                parseInt(options.gowMinMythicPlusScore)  || 0,
                options.gowSelectedClasses || [],
                options.gowSelectedRoles   || [],
                maxListedDaysSetting(options.gowMaxListedDays),
                parseInt(options.gowMaxMythicKills)      || 0
            );
            if (options.gowWclEnabled) {
                applyWclScoring({ ...buildWclSettings(options), sort: wclSortEnabled(options) }, passing);
            }
        }
    );
}

// ─── Observer + init ──────────────────────────────────────────────────────────

let filterTimer = null;
let gowObserver = null;
let observedContainer = null;

// (Re)attach the card observer to the current #recruits-list. GoW replaces this
// element on some pagination / route changes, which orphans the previous
// observer and silently stops filtering on later pages. Re-attach whenever a
// new container element appears; the identity check keeps this a no-op while the
// same container persists (infinite-scroll appends fire the existing observer).
function observeRecruitsContainer() {
    const container = document.querySelector('#recruits-list');
    if (!container || container === observedContainer) return;

    if (gowObserver) gowObserver.disconnect();
    observedContainer = container;
    const rerun = () => {
        clearTimeout(filterTimer);
        filterTimer = setTimeout(loadSettingsAndFilter, 300);
    };
    gowObserver = new MutationObserver(rerun);
    gowObserver.observe(container, { childList: true });
    // GoW can reset a card's inline style (e.g. on its own re-render or sort)
    // without adding or removing nodes, which would silently un-hide filtered
    // cards. Watch style changes too; filterCards only writes on a real change,
    // so this settles instead of looping.
    gowObserver.observe(container, { attributes: true, subtree: true, attributeFilter: ['style'] });
    loadSettingsAndFilter();
}

function watchForContainer() {
    // Catches the first appearance and any later container replacement.
    observeRecruitsContainer();
    setInterval(observeRecruitsContainer, 1000);
}

chrome.storage.sync.get('guildsofwowEnabled', function(options) {
    if (options.guildsofwowEnabled !== false) watchForContainer();
});

// ─── Scout harvest ─────────────────────────────────────────────────────────────
// GoW is an SPA with infinite scroll; Scout harvests whatever the first render
// produced. Recruit cards carry no character link, so identity comes from the
// Blizzard render URL via getCardCharacter() — the same reconstruction the
// proactive scoring path uses.

registerHarvester('guildsofwow', '#recruits-list .card', function () {
    return Array.from(document.querySelectorAll('#recruits-list .card'))
        .filter(card => card.style.display !== 'none' && card.dataset.wclHidden !== 'true')
        .map(card => {
            const character = getCardCharacter(card);
            if (!character) return null;
            return {
                ...character,
                role:        getCardRole(card),
                playerClass: getCardClass(card),
                ilvl:        getCardIlvl(card),
                mythicKills: getCardMythicKills(card),
                mplusScore:  getCardMythicPlusScore(card),
                listed:      readListedDate(card),
                note:        card.querySelector('.card-notes, .recruit-notes')?.textContent?.trim() || null,
            };
        })
        .filter(Boolean);
});
