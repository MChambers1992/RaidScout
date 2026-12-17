const SETTINGS_KEYS = [
    'warcraftlogsEnabled', 'parseThreshold', 'bestParseThreshold', 'wclSearchParseThreshold', 'wclSelectedRegions', 'wclMinMythicKills', 'wclMaxMythicKills',
    'scoutPreflight', 'scoutOpenInBackground',
    'wowprogressEnabled', 'openWarcraftLogsTab', 'minIlvl', 'maxIlvl', 'selectedRegions', 'guildFilter',
    'wpMaxListedDays', 'wpWclEnabled',
    'raiderioEnabled', 'openWarcraftLogsFromRaiderIO', 'hideRaiderIoAds',
    'rioMinIlvl', 'rioSelectedRegions', 'rioSelectedRoles', 'rioMaxListedDays',
    'rioWclEnabled',
    'guildsofwowEnabled', 'gowMinIlvl', 'gowMinMythicKills', 'gowMaxMythicKills', 'gowMinMythicPlusScore', 'gowSelectedRoles',
    'gowMaxListedDays', 'gowWclEnabled',
];

const SITE_PANEL_MAP = {
    'warcraftlogs.com': 'warcraftlogs',
    'wowprogress.com':  'wowprogress',
    'raiderio.com':     'raiderio',
    'raider.io':        'raiderio',
    'guildsofwow.com':  'guildsofwow',
};

function getSiteFromUrl(url) {
    if (!url) return null;
    for (const [domain, site] of Object.entries(SITE_PANEL_MAP)) {
        if (url.includes(domain)) return site;
    }
    return null;
}

function renderBadge(count) {
    const badgeArea = document.getElementById('badgeArea');
    if (count > 0) {
        document.getElementById('badgeCount').textContent = String(count);
        badgeArea.classList.add('visible');
    } else {
        badgeArea.classList.remove('visible');
    }
}

function loadBadge() {
    chrome.runtime.sendMessage({ action: 'getClosedTabCount' }, function (res) {
        renderBadge(res?.count ?? 0);
    });
}
function applySettings(data) {
    document.getElementById('q-warcraftlogsEnabled').checked = data.warcraftlogsEnabled !== false;
    document.getElementById('q-parseThreshold').value = data.parseThreshold ?? 50;
    document.getElementById('q-bestParseThreshold').value = data.bestParseThreshold ?? 60;

    document.getElementById('q-scoutPreflight').checked = data.scoutPreflight !== false;
    document.getElementById('q-scoutOpenInBackground').checked = !!data.scoutOpenInBackground;

    document.getElementById('q-wclSearchParseThreshold').value = data.wclSearchParseThreshold || '';

    const savedWclRegions = data.wclSelectedRegions ?? [];
    document.querySelectorAll('.q-wclRegionFilter').forEach(cb => {
        cb.checked = savedWclRegions.includes(cb.value);
    });
    document.getElementById('q-wclMinMythicKills').value = data.wclMinMythicKills || '';
    document.getElementById('q-wclMaxMythicKills').value = data.wclMaxMythicKills || '';

    document.getElementById('q-wowprogressEnabled').checked = data.wowprogressEnabled !== false;
    document.getElementById('q-minIlvl').value = data.minIlvl || '';
    document.getElementById('q-maxIlvl').value = data.maxIlvl || '';
    document.getElementById('q-guildFilter').value = data.guildFilter ?? 'any';
    setListedDays('q-wpMaxListedDays', data.wpMaxListedDays);
    document.getElementById('q-openWarcraftLogsTab').checked = data.openWarcraftLogsTab !== false;
    document.getElementById('q-wpWclEnabled').checked = !!data.wpWclEnabled;

    const savedRegions = data.selectedRegions ?? ['EU'];
    document.querySelectorAll('.q-regionFilter').forEach(cb => {
        cb.checked = savedRegions.includes(cb.value);
    });

    document.getElementById('q-raiderioEnabled').checked = data.raiderioEnabled !== false;
    document.getElementById('q-openWarcraftLogsFromRaiderIO').checked = data.openWarcraftLogsFromRaiderIO !== false;
    document.getElementById('q-hideRaiderIoAds').checked = data.hideRaiderIoAds !== false;
    document.getElementById('q-rioWclEnabled').checked = !!data.rioWclEnabled;
    document.getElementById('q-rioMinIlvl').value = data.rioMinIlvl || '';
    setListedDays('q-rioMaxListedDays', data.rioMaxListedDays);

    const savedRioRegions = data.rioSelectedRegions ?? [];
    document.querySelectorAll('.q-rioRegionFilter').forEach(cb => {
        cb.checked = savedRioRegions.includes(cb.value);
    });

    const savedRioRoles = data.rioSelectedRoles ?? [];
    document.querySelectorAll('.q-rioRoleFilter').forEach(cb => {
        cb.checked = savedRioRoles.includes(cb.value);
    });

    document.getElementById('q-guildsofwowEnabled').checked = data.guildsofwowEnabled !== false;
    document.getElementById('q-gowWclEnabled').checked = !!data.gowWclEnabled;
    document.getElementById('q-gowMinIlvl').value = data.gowMinIlvl || '';
    document.getElementById('q-gowMinMythicKills').value = data.gowMinMythicKills || '';
    document.getElementById('q-gowMaxMythicKills').value = data.gowMaxMythicKills || '';
    document.getElementById('q-gowMinMythicPlusScore').value = data.gowMinMythicPlusScore || '';
    setListedDays('q-gowMaxListedDays', data.gowMaxListedDays);

    const savedRoles = data.gowSelectedRoles ?? [];
    document.querySelectorAll('.q-roleFilter').forEach(cb => {
        cb.checked = savedRoles.includes(cb.value);
    });
}

// A stored day count that is not one of the offered choices (written by a
// future version, or by hand) would leave the <select> blank and then be saved
// back as 0 — so fall back to "any age" explicitly rather than by accident.
function setListedDays(id, value) {
    const select = document.getElementById(id);
    const wanted = String(parseInt(value, 10) || '');
    select.value = Array.from(select.options).some(o => o.value === wanted) ? wanted : '';
}

let saveTimer = null;
let savedFadeTimer = null;

function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveAll, 400);
}

function intOr(raw, fallback) {
    const n = parseInt(raw);
    return Number.isNaN(n) ? fallback : n;
}

function saveAll() {
    const wclSelectedRegions = Array.from(document.querySelectorAll('.q-wclRegionFilter:checked')).map(cb => cb.value);
    const selectedRegions = Array.from(document.querySelectorAll('.q-regionFilter:checked')).map(cb => cb.value);
    const gowSelectedRoles = Array.from(document.querySelectorAll('.q-roleFilter:checked')).map(cb => cb.value);
    const rioSelectedRegions = Array.from(document.querySelectorAll('.q-rioRegionFilter:checked')).map(cb => cb.value);
    const rioSelectedRoles = Array.from(document.querySelectorAll('.q-rioRoleFilter:checked')).map(cb => cb.value);

    chrome.storage.sync.set({
        warcraftlogsEnabled: document.getElementById('q-warcraftlogsEnabled').checked,
        // 0 is a valid threshold ("no minimum"); only a blank field falls
        // back to the default. `|| 50` turned a typed 0 back into 50.
        parseThreshold: intOr(document.getElementById('q-parseThreshold').value, 50),
        bestParseThreshold: intOr(document.getElementById('q-bestParseThreshold').value, 60),
        wclSearchParseThreshold: parseInt(document.getElementById('q-wclSearchParseThreshold').value) || 0,
        wclSelectedRegions,
        wclMinMythicKills: parseInt(document.getElementById('q-wclMinMythicKills').value) || 0,
        wclMaxMythicKills: parseInt(document.getElementById('q-wclMaxMythicKills').value) || 0,
        scoutPreflight: document.getElementById('q-scoutPreflight').checked,
        scoutOpenInBackground: document.getElementById('q-scoutOpenInBackground').checked,

        wowprogressEnabled: document.getElementById('q-wowprogressEnabled').checked,
        openWarcraftLogsTab: document.getElementById('q-openWarcraftLogsTab').checked,
        wpWclEnabled: document.getElementById('q-wpWclEnabled').checked,
        minIlvl: parseFloat(document.getElementById('q-minIlvl').value) || 0,
        maxIlvl: parseFloat(document.getElementById('q-maxIlvl').value) || 0,
        selectedRegions,
        guildFilter: document.getElementById('q-guildFilter').value,
        wpMaxListedDays: parseInt(document.getElementById('q-wpMaxListedDays').value) || 0,

        raiderioEnabled: document.getElementById('q-raiderioEnabled').checked,
        openWarcraftLogsFromRaiderIO: document.getElementById('q-openWarcraftLogsFromRaiderIO').checked,
        hideRaiderIoAds: document.getElementById('q-hideRaiderIoAds').checked,
        rioMinIlvl: parseFloat(document.getElementById('q-rioMinIlvl').value) || 0,
        rioSelectedRegions,
        rioSelectedRoles,
        rioMaxListedDays: parseInt(document.getElementById('q-rioMaxListedDays').value) || 0,
        rioWclEnabled: document.getElementById('q-rioWclEnabled').checked,

        guildsofwowEnabled: document.getElementById('q-guildsofwowEnabled').checked,
        gowMinIlvl: parseFloat(document.getElementById('q-gowMinIlvl').value) || 0,
        gowMinMythicKills: parseInt(document.getElementById('q-gowMinMythicKills').value) || 0,
        gowMaxMythicKills: parseInt(document.getElementById('q-gowMaxMythicKills').value) || 0,
        gowMinMythicPlusScore: parseInt(document.getElementById('q-gowMinMythicPlusScore').value) || 0,
        gowSelectedRoles,
        gowMaxListedDays: parseInt(document.getElementById('q-gowMaxListedDays').value) || 0,
        gowWclEnabled: document.getElementById('q-gowWclEnabled').checked,
    }, showSaved);
}

let backoffTimer = null;

function startBackoffCountdown(bar, state, remainingMs) {
    clearInterval(backoffTimer);
    const label = state === 'cloudflare'
        ? 'WarcraftLogs Cloudflare check — open warcraftlogs.com to clear it'
        : 'WarcraftLogs API rate limited';
    let secs = Math.ceil(remainingMs / 1000);
    const render = () => { bar.textContent = `${label} — ${secs}s`; };
    render();
    bar.style.display = 'block';
    backoffTimer = setInterval(() => {
        secs--;
        if (secs <= 0) {
            clearInterval(backoffTimer);
            bar.style.display = 'none';
            return;
        }
        render();
    }, 1000);
}

// With pre-flight scouting there is no tab flashing open and shut, so show the
// most recent skip to make the filtering visible.
function renderLastSkip(skip) {
    const bar = document.getElementById('lastSkipBar');
    if (!bar) return;
    if (!skip || !skip.name) { bar.style.display = 'none'; return; }
    const fmt = v => (typeof v === 'number' ? Math.round(v) + '%' : '?');
    bar.textContent = `Last skipped: ${skip.name} — ${fmt(skip.best)} best / ${fmt(skip.median)} median`;
    bar.style.display = 'block';
}

function showSaved() {
    const indicator = document.getElementById('savedIndicator');
    indicator.innerHTML = '<svg class="icon"><use href="#i-check"/></svg>Saved';
    indicator.classList.add('visible');
    clearTimeout(savedFadeTimer);
    savedFadeTimer = setTimeout(() => indicator.classList.remove('visible'), 1600);
}

document.addEventListener('DOMContentLoaded', function () {
    chrome.storage.sync.get(SETTINGS_KEYS, applySettings);
    loadBadge();

    // API backoff indicator (rate limit / Cloudflare) — counts down, hides at zero
    chrome.runtime.sendMessage({ action: 'getApiStatus' }, function (status) {
        const bar = document.getElementById('wclStatusBar');
        if (bar && status && status.state !== 'ok') {
            startBackoffCountdown(bar, status.state, status.remainingMs);
        }
    });

    chrome.runtime.sendMessage({ action: 'getLastScoutSkip' }, function (res) {
        renderLastSkip(res?.skip);
    });

    // Detect current tab's site and expand its panel
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        const site = getSiteFromUrl(tabs[0]?.url);
        if (site) {
            document.getElementById('panel-' + site)?.classList.add('open');
        }
    });

    // Accordion — click panel header to expand/collapse
    document.querySelectorAll('.panel-header').forEach(header => {
        header.addEventListener('click', function (e) {
            // Clicks on the toggle switch should not collapse the panel
            if (e.target.closest('.toggle-switch')) return;
            this.closest('.site-panel').classList.toggle('open');
        });
    });

    // Auto-save on any input change
    document.querySelectorAll('input, select').forEach(el => {
        el.addEventListener('change', scheduleSave);
        if (el.type === 'number') el.addEventListener('input', scheduleSave);
    });

    // Clear badge counter
    document.getElementById('clearBadge').addEventListener('click', function () {
        chrome.runtime.sendMessage({ action: 'clearBadge' });
        renderBadge(0);
        renderLastSkip(null);
    });

    // Live-update the closed-tab count while the popup is open
    chrome.runtime.onMessage.addListener(function (message) {
        if (message.action === 'badgeUpdated') {
            renderBadge(message.count ?? 0);
            chrome.runtime.sendMessage({ action: 'getLastScoutSkip' }, function (res) {
                renderLastSkip(res?.skip);
            });
        }
    });

    // Open the Scout aggregator page. Reuses an already-open Scout tab rather
    // than stacking duplicates, since it auto-runs a harvest on load.
    document.getElementById('openScout').addEventListener('click', function () {
        const scoutUrl = chrome.runtime.getURL('src/scout/scout.html');
        chrome.tabs.query({ url: scoutUrl }, function (tabs) {
            if (tabs && tabs.length > 0) {
                chrome.tabs.update(tabs[0].id, { active: true });
                chrome.tabs.reload(tabs[0].id);
            } else {
                chrome.tabs.create({ url: scoutUrl });
            }
            window.close();
        });
    });

    // Open full settings page
    document.getElementById('openSettings').addEventListener('click', function () {
        chrome.runtime.openOptionsPage();
    });
});
