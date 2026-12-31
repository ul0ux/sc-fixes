// ==UserScript==
// @name         SoundCloud Likes & Long Lists
// @namespace    local.soundcloud.likes-long-lists
// @version      1.27.0
// @description  Sort Likes with SoundCloud Layout 1.15+, cache Likes and playlist metadata, show saved lists at once, add new likes, shuffle all your Likes, keep Play working on long lists, start songs faster, and get the next song ready before the current one ends, and let list filters find songs by the artist SoundCloud shows.
// @match        https://soundcloud.com/*
// @match        https://www.soundcloud.com/*
// @run-at       document-start
// @sandbox      raw
// @grant        none
// @noframes
// @license      MIT
// ==/UserScript==

// Replaces "SoundCloud Metadata Cache" and "SoundCloud Long List Helper".
// Turn those two off; this script keeps using the same saved data.

(() => {
  'use strict';

  const KEY = '__scLikesLongListsV1';
  if (window[KEY]) return;
  window[KEY] = true;

  // Startup steps that change the browser's own functions run one at a time:
  // if one fails (e.g. another extension changed the same function in a way
  // that cannot be changed again), only that feature is off, everything else
  // starts as usual, and the panel says what failed.
  const startupProblems = [];
  function startStep(name, step) {
    try { step(); } catch (error) { startupProblems.push(`${name}: ${String(error?.message || error).slice(0, 140)}`); }
  }

  // ===========================================================================
  // The two older scripts
  // ===========================================================================

  const OLD_SCRIPTS = [['__scMetadataCacheV1', 'SoundCloud Metadata Cache'], ['__scLongListQueueFixV2', 'SoundCloud Long List Helper']];
  const conflicts = OLD_SCRIPTS.filter(([key]) => window[key]).map(([, name]) => name);
  // If the old scripts run after this one, this makes them stop immediately.
  for (const [key] of OLD_SCRIPTS) window[key] = true;
  if (conflicts.length) {
    // They already patched SoundCloud. Patching it again would stack two caches.
    whenReady(() => {
      const element = makeBadge();
      element.textContent = 'SoundCloud scripts: conflict';
      element.addEventListener('click', () => openPanel([
        'SoundCloud Likes & Long Lists is paused',
        '',
        `These older scripts are still turned on: ${conflicts.join(' and ')}.`,
        'This script replaces them. Turn them off in Tampermonkey, then reload SoundCloud. Your saved lists are kept.',
      ].join('\n'), [['Close', panel => panel.remove()]]));
    });
    return;
  }

  // ===========================================================================
  // Settings
  // ===========================================================================

  const DB_NAME = 'sc-userscript-metadata-v1';
  const LISTS = new Set(['userLikes', 'userTrackLikes', 'userPlaylists', 'userPlaylistsWithoutAlbums', 'userAlbums', 'playlist']);
  const OMIT = new Set(['media', 'track_authorization', 'stream_url', 'stream_urls', 'download_url', 'authorization', 'oauth_token', 'access_token']);
  const TRANSIENT = ['client_id', 'app_version', 'oauth_token', 'access_token', 'track_authorization'];
  // Query parameters that do not say which page of a list a URL points to.
  // SoundCloud adds some of these to requests but not to the next_href cursors
  // it returns, so they must not stop saved pages from being joined together.
  const PAGE_NOISE = new Set([...TRANSIENT, 'app_locale', 'linked_partitioning', 'limit', '_']);
  const PREVIEW_MAX = 10;      // Lists capped at this many items are previews or sidebars. Never enlarge them.
  const LIVE_WAIT = 1000;      // Longest an opened Likes list waits for the new-likes check (run alongside loading).
  const STALE_OK_MS = 5 * 60 * 1000; // After a recent check, open at once and check in the background.
  const RENDER_FIRST = 48;     // Saved items drawn immediately when a list opens or switches view.
  const RENDER_BUDGET = 8;     // Milliseconds of drawing per frame while the rest of a saved list fills in.
  const RENDER_AHEAD = 3;      // Screens of songs kept drawn below what you can see.
  const RENDER_CHUNK = 60;     // Songs added at a time when you scroll towards the end of what is drawn.
  const WINDOW_MIN = 60;       // Lists at least this long are drawn as a window.
  const KEEP_SCREENS = 1.25;   // Songs kept drawn above and below what you can see, in screens.
  const DROP_SCREENS = 3;      // Songs further away than this are removed from the page.
  const WINDOW_BUDGET = 6;     // Milliseconds of drawing per frame while the window fills in.
  const WINDOW_URGENT = 12;    // ... while part of the screen is still empty.
  const WINDOW_LANDING = 60;   // ... right after one long jump: the whole screen at once, then the rest later.
  const LANDING_GAP = 250;     // Jumps closer together than this (dragging the rail) keep to the usual budget.
  const OPEN_FIRST = 150;      // Songs of a long Likes list handed over at once; the rest follows right after.
  const FILL_MS = 12;          // Longest stretch of adding the rest, per frame.
  const EARLY_MS = 30000;      // What was asked for while the page loaded is used within this time.
  const RECHECK_MS = 60000;    // Check the same Likes list at most once a minute.
  const MAX_LIVE_PAGES = 5;    // Server pages read while lining new likes up with the saved list.
  const REMOVED_MAX = 1000;    // Unliked songs remembered for saved pages beyond the first.
  const QUEUE_SLICE_MS = 12;   // Longest stretch of queue loading on the way to playback before a pause.
  const FILL_SLICE_MS = 5;     // Same, for filling the rest of the queue in the background.
  const PLAYBACK_TTL = 10 * 60 * 1000; // How long fresh playback details from SoundCloud are reused.
  const PREFETCH_AHEAD = 3;    // Upcoming songs whose playback details are fetched while one plays.
  const OFFSCREEN_MARGIN = '900px 0px'; // List items further than this from the screen are not rendered.
  const ITEM_SELECTOR = '.soundList__item, .trackList__item, .badgeList__item';
  const CATALOG_PAGE = 200;    // Songs per request while saving the rest of your Likes.
  const CATALOG_PAUSE = 400;   // Pause between those requests, to stay gentle on SoundCloud.
  const CATALOG_DELAY = 3000;  // Wait this long after Likes opens before starting.
  const CATALOG_MAX = 25000;   // Stop saving beyond this many songs.
  const SHUFFLE_SELECTOR = '.shuffleControl, .playControls__shuffle button, button[aria-label*="huffle"], button[title*="huffle"]';
  const DRAIN_IDLE = 4000;     // A queue fill ends after this long without SoundCloud handing over a song.
  const DRAIN_MAX = 90000;     // ... and never runs longer than this.
  const DB_OPEN_TIMEOUT = 8000;               // Longest wait for saved data to open (a large store can be slow at browser start).
  const STORAGE_RETRY_MS = 60000;             // After a storage error, saved data is tried again after this long.
  const REVALIDATE_MS = 15 * 60 * 1000;       // Saved lists other than your Likes older than this are checked again in the background ...
  const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000; // ... and are not used at all once this old.
  const STORE_MAX_BYTES = 150 * 1024 * 1024;  // Saved data is trimmed, oldest first (your Likes kept), once over this ...
  const STORE_TRIM_TO = 0.8;                  // ... back down to this share of it.
  const SONG_SCAN_GAP = 5 * 60 * 1000;        // Saved lists are searched for songs whose pages you opened at most this often.
  const SIGNATURES = [
    ['queue', ['audibleAt', 'getQueueMetadataAt', 'isFullyPopulated', 'resume', 'pause', 'dispose']],
    ['api', ['endpoints:', 'services:', 'includeCredentials', 'listenToAbortSignal']],
    ['backbone', ['getRequestEquivalencyUrl', 'getEndpointForMethod', '.sync=', 'forceCredentials']],
    ['list', ['getInitialDesiredLength', 'checkScrollPositionDebounced', 'addPagesUntilModelRendered', 'afterFetch']],
    ['track', ['getTrackAuthorization', 'resource_type:"sound"', 'getMediaPayload']],
    ['filter', ['makeFilterGenerator:function', 'regexpEscape']],
    ['player', ['setInitialHistorySource', 'createBackfillSourceReader', 'attachSourceReaders', 'globalPlayLock']],
  ];
  const QUEUE_SHORT = { waiting: 'waiting', found: 'ready', active: 'on', failed: 'failed', missing: 'not found' };

  // Detailed diagnostics (what moved the page, SoundCloud's shuffle functions)
  // cost time on every scroll and wrap some of SoundCloud's own code, so they
  // are on only when turned on in the panel.
  const DEBUG_KEY = 'sc-likes-long-lists-debug';
  const DEBUG = (() => { try { return localStorage.getItem(DEBUG_KEY) === '1'; } catch { return false; } })();

  // Getting the next song ready and ordering your playlists by last played
  // are set in the SoundCloud Layout script when it runs (it marks
  // <html data-scl="...">). Without it, they are set in this script's panel:
  // getting the next song ready is on, and ordering your playlists (a change
  // to SoundCloud's own page) is off until you turn it on.
  const OWN_SETTINGS_KEY = 'sc-likes-long-lists-settings';
  const OWN_DEFAULTS = { preloadNext: true, playlistsByPlayed: false };
  function loadOwnSettings() {
    try { return { ...OWN_DEFAULTS, ...JSON.parse(localStorage.getItem(OWN_SETTINGS_KEY) || '{}') }; } catch { return { ...OWN_DEFAULTS }; }
  }
  let ownSettings = loadOwnSettings();
  function setOwnSetting(key, value) {
    ownSettings = { ...ownSettings, [key]: value };
    try { localStorage.setItem(OWN_SETTINGS_KEY, JSON.stringify(ownSettings)); } catch { /* Kept until the page closes. */ }
  }
  window.addEventListener('storage', event => { if (event.key === OWN_SETTINGS_KEY) ownSettings = loadOwnSettings(); });
  const layoutRunning = () => Boolean(document.documentElement?.hasAttribute('data-scl'));

  // ===========================================================================
  // State
  // ===========================================================================

  const patched = new WeakSet();
  const inspected = new WeakSet();
  const expandedModels = new WeakSet();
  const expandedURLs = new Set();
  const servedItems = new Set();
  let servedVersion = 0;               // Changes whenever servedItems gains songs.
  const lengthCache = new WeakMap();   // List view -> its cached cachedLength result.
  const applied = new WeakMap();
  const trackedViews = new WeakSet();
  const liveViews = new Set();
  const likeChecks = new Map();
  const likesCheckedAt = new Map();  // Cache key -> when its last check finished.
  const pageIndexes = new Map();     // Owner -> Map(page identity -> cache key), built from keys only.
  const deepIndexed = new Set();     // Owners whose rows were also read once for their saved page URLs.
  const progressive = new WeakMap(); // List view -> drawing task.
  const redrawsAll = new WeakSet();  // List views that redraw every item on each change.
  const windows = new WeakMap();     // List view -> its window (see "Windowed long lists").
  const windowQueued = new WeakSet();
  // Your own Likes lists: list identity -> { owner, next, count, lastId, collections, delivered, catalog }.
  // `next` is where the list SoundCloud is showing stops; null once it has every song.
  const likesLists = new Map();
  const readerControls = new Set();   // WeakRefs to the queue readers' fill controls.
  const likesEndpoints = new Map();   // 'likes' | 'track_likes' -> SoundCloud's endpoint name for it.
  const recentErrors = [];
  const drains = [];
  const readerLog = [];               // The last few queue readers, for diagnostics.
  const shuffleCalls = new Map();     // SoundCloud functions named *shuffle*: label -> { count, last }.
  const probedFunctions = new WeakSet();
  let readerSeq = 0;
  const likesHeads = new Set();       // First few song IDs of your Likes, to recognize a queue built from them.
  let seenClientId = null;
  const guardedReaders = new WeakSet();
  const controlsByReader = new WeakMap(); // Queue reader -> its fill control (keeps the control alive).
  const factoryWrappers = new WeakSet();
  const stats = {
    hits: 0, misses: 0, writes: 0, invalidations: 0, songUpdates: 0, viewsExpanded: 0, lastList: null,
    likes: null, newLikes: 0,
    instantStarts: 0, extraFetches: 0, prepared: 0, offscreen: 0,
    listsCompleted: 0, reshuffles: 0,
    windowedLists: 0, windowDrawn: 0, windowTotal: 0, windowRemoved: 0, windowRebuilds: 0, windowSkip: null,
    forgotten: 0, topUps: 0, lastTopUp: null, topUpsByPosition: 0, topUpsDirect: 0, topUpSkip: '', topUpRoute: '', topUpRequests: [],
    readers: 0, unguarded: 0, deferred: 0, stackErrors: 0,
    revalidated: 0, trimmed: 0, filterArtist: false, filterLists: 0,
    playerGuarded: false, startsRescued: 0, repeatsIgnored: 0,
  };
  let config, deferred, loader, liveAPI, rawByUrl, dbPromise;
  let playbackSafe = false, apiActive = false, listViewActive = false, storageFailed = false;
  const playbackFields = new Map();  // Track ID -> { fields, at }, from live responses only. Never stored.
  const pendingFields = new Map();   // Track ID -> request already fetching its playback details.
  const pathToId = new Map();        // "artist/song" -> track ID, from lists handed to SoundCloud.
  const waveformHints = [];
  let playOrders = [];
  let lastPlanned = null, planned = new Set(), predictionMisses = 0;
  let visit = 0, lastVisit = null, expanding = false, sweepTimers = [];
  let queueStatus = 'waiting';

  // ===========================================================================
  // Staying out of the way of clicks
  // ===========================================================================

  let lastInputAt = 0;
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    window.addEventListener(type, () => { lastInputAt = performance.now(); }, { capture: true, passive: true });
  }
  // True while you are clicking, typing or scrolling: background work waits.
  function userBusy() {
    try { if (navigator.scheduling?.isInputPending?.()) return true; } catch { /* Not supported. */ }
    return performance.now() - lastInputAt < 250;
  }
  // A text field or other place you type into.
  const isEditable = element => Boolean(element instanceof Element
    && element.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'));
  // Run a task at low priority, after input and rendering. Returns a cancel function.
  function background(task) {
    if (globalThis.scheduler?.postTask && typeof AbortController === 'function') {
      const controller = new AbortController();
      globalThis.scheduler.postTask(task, { priority: 'background', signal: controller.signal }).catch(() => {});
      return () => controller.abort();
    }
    const timer = setTimeout(task, 0);
    return () => clearTimeout(timer);
  }
  function whenIdle(task, timeout = 3000) {
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => task(), { timeout });
    else setTimeout(task, 300);
  }

  // ===========================================================================
  // Storage
  // ===========================================================================

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  function database() {
    if (dbPromise) return dbPromise;
    if (storageFailed) return Promise.reject(new Error('Storage unavailable'));
    dbPromise = new Promise((resolve, reject) => {
      let expired = false;
      const timer = setTimeout(() => { expired = true; reject(new Error('Storage open timed out')); }, DB_OPEN_TIMEOUT);
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        db.createObjectStore('entries', { keyPath: 'key' }).createIndex('saved', 'saved');
        db.createObjectStore('control');
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        if (expired) { request.result.close(); return; }
        request.result.onversionchange = () => request.result.close();
        resolve(request.result);
      };
      request.onerror = () => { clearTimeout(timer); reject(request.error); };
    }).catch(error => {
      // Open again next time, instead of keeping this failure for the whole visit.
      dbPromise = null;
      throw error;
    });
    return dbPromise;
  }
  async function transaction(mode, operation) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['entries', 'control'], mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('Storage transaction failed'));
      Promise.resolve(operation(tx.objectStore('entries'), tx.objectStore('control')))
        .then(value => { result = value; }, error => { try { tx.abort(); } catch {} reject(error); });
    });
  }
  const initial = () => ({ generation: 0, clears: 0, bytes: 0, count: 0 });
  async function lookup(key) {
    return transaction('readonly', async (entries, control) => {
      const [entry, meta] = await Promise.all([requestResult(entries.get(key)), requestResult(control.get('meta'))]);
      return { entry: entry || null, generation: (meta || initial()).generation, clears: meta?.clears || 0 };
    });
  }
  async function save(key, body, generation, url) {
    const bytes = new TextEncoder().encode(body).length;
    let total = 0;
    // Remember which page this is, so later visits can join the pages without
    // having to rebuild the URL from the cache key.
    let source = null;
    try { if (url) source = cleanURL(url); } catch { /* Save without a page URL. */ }
    await transaction('readwrite', async (entries, control) => {
      const meta = await requestResult(control.get('meta')) || initial();
      if (meta.generation !== generation) return; // A mutation/clear overtook this GET.
      const old = await requestResult(entries.get(key));
      const saved = Date.now();
      meta.bytes += bytes - (old?.bytes || 0);
      if (!old) meta.count++;
      const entry = { key, body, bytes, saved };
      if (source) entry.url = source;
      entries.put(entry);
      control.put(meta, 'meta');
      stats.writes++;
      total = meta.bytes;
    });
    maybeTrim(total);
    const index = pageIndexes.get(key.slice(0, key.indexOf('|')));
    const id = source ? pageId(source) : null;
    if (index && id && !key.includes('|trackBatch|')) index.set(id, key);
  }
  // Replace the body of an existing row, unless the cache was cleared meanwhile.
  async function rewrite(key, body, clears) {
    const serialized = serialize(body);
    const bytes = new TextEncoder().encode(serialized).length;
    await transaction('readwrite', async (entries, control) => {
      const meta = await requestResult(control.get('meta')) || initial();
      if ((meta.clears || 0) !== clears) return;
      const old = await requestResult(entries.get(key));
      if (!old) return;
      meta.bytes += bytes - (old.bytes || 0);
      entries.put({ ...old, body: serialized, bytes, saved: Date.now() });
      control.put(meta, 'meta');
      stats.writes++;
    });
  }
  async function invalidate() {
    // The clearing itself has to reach the saved data, even after a storage error.
    storageFailed = false;
    clearTimeout(storageRetry);
    try {
      await transaction('readwrite', async (entries, control) => {
        const meta = await requestResult(control.get('meta')) || initial();
        entries.clear();
        control.put({ generation: meta.generation + 1, clears: (meta.clears || 0) + 1, count: 0, bytes: 0 }, 'meta');
      });
    } catch (error) {
      storageError();
      throw error;
    }
    stats.invalidations++;
    stats.lastList = null;
    stats.likes = null;
    servedItems.clear();
    expandedURLs.clear();
    likeChecks.clear();
    likesCheckedAt.clear();
    pageIndexes.clear();
    deepIndexed.clear();
    likesLists.clear();
    early = held = null;
    try { localStorage.removeItem(EARLY_KEY); } catch { /* Not available. */ }
    // Copies kept in memory during this visit go too.
    knownTracks.clear();
    topUpEnds.clear();
    songRefreshes.clear();
    playOrders = [];
    planned = new Set();
    lastPlanned = null;
    playlistsMemo = null;
    historyMemo = null;
  }
  // A storage error turns saved data off for a while; then it is tried again.
  let storageRetry = 0;
  function storageError() {
    storageFailed = true;
    clearTimeout(storageRetry);
    storageRetry = setTimeout(() => { storageFailed = false; }, STORAGE_RETRY_MS);
  }

  // ---- Keeping saved data within bounds ----
  // Once the store passes STORE_MAX_BYTES, rows are dropped oldest first. The
  // pages of your own Likes are kept: they are what lets the whole list show
  // at once, and the new-likes check keeps them current.
  let trimming = false, trimmedAt = 0;
  function maybeTrim(bytes) {
    if (trimming || !(bytes > STORE_MAX_BYTES) || Date.now() - trimmedAt < 60000) return;
    trimming = true;
    whenIdle(() => {
      trimStore().catch(error => noteError('trimming saved data', error))
        .finally(() => { trimming = false; trimmedAt = Date.now(); });
    }, 10000);
  }
  function ownLikesRow(row) {
    const split = row.key.indexOf('|');
    const owner = row.key.slice(0, split);
    const rest = row.key.slice(split + 1);
    const name = rest.slice(0, rest.indexOf('|'));
    const args = rest.slice(name.length + 1);
    const source = row.url || (args.startsWith('https://') ? args : null);
    if (source) {
      try {
        const match = new URL(source).pathname.match(/^\/users\/(?:soundcloud:users:)?([^/]+)\/(?:likes|track_likes)\/?$/);
        return Boolean(match && match[1] === owner);
      } catch { return false; }
    }
    return name === 'userLikes' || name === 'userTrackLikes';
  }
  async function trimStore() {
    let removed = 0;
    await transaction('readwrite', async (entries, control) => {
      const meta = await requestResult(control.get('meta')) || initial();
      const target = STORE_MAX_BYTES * STORE_TRIM_TO;
      let keptBytes = 0, keptCount = 0;
      const sawEverything = await new Promise((resolve, reject) => {
        const cursor = entries.index('saved').openCursor();
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (!item) { resolve(true); return; }
          if (meta.bytes <= target) { resolve(false); return; }
          const row = item.value;
          if (ownLikesRow(row)) {
            keptBytes += row.bytes || 0;
            keptCount++;
          } else {
            item.delete();
            meta.bytes -= row.bytes || 0;
            meta.count = Math.max(0, meta.count - 1);
            removed++;
          }
          item.continue();
        };
      });
      // Every row was looked at: set the totals exactly (they may have drifted).
      if (sawEverything) { meta.bytes = keptBytes; meta.count = keptCount; }
      control.put(meta, 'meta');
    });
    if (removed) {
      stats.trimmed += removed;
      pageIndexes.clear();
      deepIndexed.clear();
      knownTracks.clear();
    }
  }

  // ===========================================================================
  // URLs and saved bodies
  // ===========================================================================

  function cleanURL(value) {
    const url = new URL(value, location.origin);
    for (const name of TRANSIENT) url.searchParams.delete(name);
    url.searchParams.sort();
    return url.href;
  }
  // A looser identity than cleanURL, used only to decide whether two URLs are
  // the same page of the same list.
  function pageId(value) {
    try {
      const url = new URL(value, location.origin);
      const params = [...url.searchParams].filter(([name]) => !PAGE_NOISE.has(name))
        .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
      const query = new URLSearchParams(params).toString();
      return `${url.hostname.toLowerCase()}${url.pathname.replace(/\/+$/, '')}${query ? `?${query}` : ''}`;
    } catch { return null; }
  }
  function stable(value) {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
      .filter(key => !TRANSIENT.includes(key)).map(key => [key, stable(value[key])]));
    return value;
  }
  function serialize(body) {
    return JSON.stringify(body, (key, value) => {
      if (OMIT.has(key.toLowerCase())) return undefined;
      if (key === 'next_href' && typeof value === 'string') return cleanURL(value);
      return value;
    });
  }
  function withClientId(value) {
    const url = new URL(value);
    const clientId = config?.get('client_id');
    if (clientId) url.searchParams.set('client_id', clientId);
    return url.href;
  }
  function fixNextHrefs(value) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) { for (const item of value) fixNextHrefs(item); return; }
    for (const key of Object.keys(value)) {
      if (key === 'next_href' && typeof value[key] === 'string') value[key] = withClientId(value[key]);
      else fixNextHrefs(value[key]);
    }
  }
  // JSON.parse with a reviver calls back into JavaScript for every value in a
  // list of thousands of songs. Parse plainly, then fix the paging link.
  function restore(body) {
    const value = JSON.parse(body);
    const first = body.indexOf('"next_href"');
    if (first < 0) return value;
    if (first === body.lastIndexOf('"next_href"') && value && typeof value === 'object' && typeof value.next_href === 'string') {
      value.next_href = withClientId(value.next_href);
    } else {
      fixNextHrefs(value);
    }
    return value;
  }
  // Bookkeeping fields stored with a list are never handed to SoundCloud.
  function withoutInternal(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || !('__scRemoved' in body)) return body;
    const { __scRemoved, ...rest } = body;
    return rest;
  }
  function account() {
    const me = config?.get('me');
    return me?.id ? String(me.id) : null;
  }
  function eligible(name) { return LISTS.has(name) || (name === 'trackBatch' && playbackSafe); }
  function cacheKey(method, args, owner) {
    const [name, path, query] = args;
    if (method === 'callEndpointByUrl') return `${owner}|${name}|${cleanURL(path)}`;
    return `${owner}|${name}|${JSON.stringify(stable([path || {}, query || {}]))}`;
  }
  function listURL(value) {
    try {
      const url = new URL(value, location.origin);
      if (url.protocol !== 'https:' || !['api-v2.soundcloud.com', 'api.soundcloud.com'].includes(url.hostname)) return false;
      return /^\/(?:users\/[^/]+\/(?:likes|track_likes|playlists|playlists_without_albums|albums)|playlists\/[^/]+)\/?$/.test(url.pathname);
    } catch { return false; }
  }
  // The first page of a Likes list, where new likes would appear.
  function isLikesFirstPage(url, name, byURL) {
    if (url) {
      try {
        const parsed = new URL(url, location.origin);
        const offset = parsed.searchParams.get('offset');
        return listURL(parsed.href) && /^\/users\/[^/]+\/(?:likes|track_likes)\/?$/.test(parsed.pathname)
          && (!offset || offset === '0') && !parsed.searchParams.has('cursor');
      } catch { return false; }
    }
    return !byURL && (name === 'userLikes' || name === 'userTrackLikes');
  }

  // ===========================================================================
  // List items
  // ===========================================================================

  // Read a field from either a raw API object or a Backbone model.
  function field(value, key) {
    try { return typeof value?.get === 'function' ? value.get(key) : (value?.attributes || value)?.[key]; }
    catch { return undefined; }
  }
  // The same identity for a raw list item and the model SoundCloud builds from it.
  function itemId(item) {
    if (!item || typeof item !== 'object') return null;
    const kind = field(item, 'kind'), id = field(item, 'id');
    if (id != null && ['track', 'playlist', 'system-playlist', 'user'].includes(kind)) return `${kind}:${id}`;
    for (const type of ['track', 'playlist']) {
      const inner = field(item, type);
      const innerId = inner && typeof inner === 'object' ? field(inner, 'id') : inner;
      if (innerId != null && innerId !== '' && typeof innerId !== 'boolean') return `${type}:${innerId}`;
    }
    if (id == null) return null;
    if (!kind && field(item, 'title') != null) return `${field(item, 'tracks') || field(item, 'track_count') != null ? 'playlist' : 'track'}:${id}`;
    return `${kind || 'item'}:${id}`;
  }
  // Playlist responses list most songs as bare IDs until they are fetched.
  function isStub(item) {
    if (!item || typeof item !== 'object') return false;
    if (field(item, 'title') || field(item, 'track') || field(item, 'playlist') || field(item, 'user')) return false;
    const kind = field(item, 'kind');
    return field(item, 'id') != null && (!kind || kind === 'track');
  }
  function rememberServed(body) {
    servedVersion++;
    if (servedItems.size > 100000) servedItems.clear();
    const add = item => { if (!isStub(item)) { const id = itemId(item); if (id) servedItems.add(id); } };
    if (Array.isArray(body)) for (const item of body) add(item);
    if (Array.isArray(body?.collection)) for (const item of body.collection) add(item);
    if (Array.isArray(body?.tracks)) for (const item of body.tracks) add(item);
    rememberPaths(Array.isArray(body) ? body : body?.collection);
    rememberPaths(body?.tracks);
  }

  // ===========================================================================
  // Joining saved pages
  // ===========================================================================

  function rowURL(key, owner) {
    const prefix = `${owner}|`;
    if (!key.startsWith(prefix)) return null;
    const rest = key.slice(prefix.length), split = rest.indexOf('|');
    const name = rest.slice(0, split), args = rest.slice(split + 1);
    try {
      if (args.startsWith('https://')) return cleanURL(args);
      if (!LISTS.has(name) || !liveAPI?.getUrlForEndpoint) return null;
      const [path, query] = JSON.parse(args);
      return cleanURL(liveAPI.getUrlForEndpoint(name, path, query));
    } catch { return null; }
  }
  const pageBreaks = new Map(); // First page -> the last song and next address of each saved page joined to it.
  function combinePages(body, url, pages) {
    if (!Array.isArray(body?.collection)) return { body, stitched: 0 };
    const combined = { ...body, collection: body.collection.slice() };
    delete combined.__scRemoved;
    // Songs unliked since the later pages were saved.
    const removed = new Set(Array.isArray(body.__scRemoved) ? body.__scRemoved : []);
    const seenPages = new Set();
    const own = url && pageId(url);
    if (own) seenPages.add(own);
    const seenItems = new Set(combined.collection.map(itemId).filter(Boolean));
    let stitched = 0;
    const breaks = [];
    while (typeof combined.next_href === 'string' && listURL(combined.next_href)) {
      const next = pageId(combined.next_href);
      if (!next || seenPages.has(next)) { combined.next_href = null; break; }
      seenPages.add(next);
      const page = pages.get(next);
      if (!Array.isArray(page?.collection)) break;
      breaks.push({ id: itemId(combined.collection[combined.collection.length - 1]), next: combined.next_href });
      for (const item of page.collection) {
        // Pages saved at different times can overlap. Show each item once.
        const id = itemId(item);
        if (id && (seenItems.has(id) || removed.has(id))) continue;
        if (id) seenItems.add(id);
        combined.collection.push(item);
      }
      combined.next_href = page.next_href ?? null;
      stitched++;
    }
    if (own) pageBreaks.set(own, breaks);
    // Keep the first uncached cursor so ordinary infinite scrolling can continue.
    return { body: combined, stitched };
  }
  // Playlists list most songs as bare IDs. They sit in `tracks` of the body or
  // of a list item, so there is no need to walk every field of every song.
  function hasStubs(body) {
    const stubbed = tracks => Array.isArray(tracks) && tracks.some(track => track && typeof track === 'object' && !track.title);
    if (stubbed(body?.tracks)) return true;
    return Array.isArray(body?.collection) && body.collection.some(item => stubbed(item?.tracks) || stubbed(item?.playlist?.tracks));
  }
  // Page identity -> cache key, from the keys alone (no saved bodies are read).
  async function pageIndex(owner) {
    let index = pageIndexes.get(owner);
    if (index) return index;
    const keys = await transaction('readonly', entries => requestResult(entries.getAllKeys(
      IDBKeyRange.bound(`${owner}|`, `${owner}|\uffff`))));
    index = new Map();
    for (const key of keys) {
      if (key.includes('|trackBatch|')) continue;
      const source = rowURL(key, owner);
      const id = source ? pageId(source) : null;
      if (id) index.set(id, key);
    }
    pageIndexes.set(owner, index);
    return index;
  }
  // Some saved pages can only be matched by the URL stored with them. Read
  // those once per visit, and only if a page is missing from the key index.
  async function deepIndex(owner, index) {
    if (deepIndexed.has(owner)) return;
    deepIndexed.add(owner);
    await transaction('readonly', entries => new Promise((resolve, reject) => {
      const cursor = entries.openCursor(IDBKeyRange.bound(`${owner}|`, `${owner}|\uffff`));
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const item = cursor.result;
        if (!item) return resolve();
        const row = item.value;
        const id = row.url && !row.key.includes('|trackBatch|') ? pageId(row.url) : null;
        if (id && !index.has(id)) index.set(id, row.key);
        item.continue();
      };
    }));
  }
  // ---- Your Likes, asked for while the page is still loading ----
  // Opening the Likes page, SoundCloud needs a moment to start before it asks
  // for the list, longer on a slow computer. What will be needed is known from
  // last time: the newest likes are asked for and the saved pages read
  // meanwhile, so that neither is waited for afterwards.
  const EARLY_KEY = 'sc-likes-long-lists-early';
  const chainKeys = new Map(); // First page -> the keys of the saved pages after it.
  let early = null;
  function startEarly() {
    try {
      if (!/\/likes\/?$/.test(location.pathname)) return;
      const note = JSON.parse(localStorage.getItem(EARLY_KEY) || 'null');
      if (!note?.owner || !listURL(note.url) || !oauthToken()) return;
      if (note.clientId) seenClientId ??= note.clientId;
      const live = apiJSON(note.url, { direct: true });
      live.catch(() => {});
      early = { owner: note.owner, page: pageId(note.url), at: Date.now(), live, pages: new Map() };
      const keys = Array.isArray(note.keys) ? note.keys : [];
      const rows = transaction('readonly', entries => Promise.all(keys.map(key => requestResult(entries.get(key)))));
      let turn = rows;
      keys.forEach((key, index) => {
        // One at a time, with room for SoundCloud's own start in between.
        turn = turn.then(() => new Promise(resolve => setTimeout(resolve, 0))).then(async () => {
          const row = (await rows)[index];
          return row ? { row, page: restore(row.body) } : null;
        }).catch(() => null);
        early.pages.set(key, turn);
      });
    } catch { early = null; }
  }
  async function earlyPage(owner, key) {
    if (!early || early.owner !== owner || Date.now() - early.at > EARLY_MS) return null;
    const page = early.pages.get(key);
    early.pages.delete(key);
    return page ? await page : null;
  }
  async function earlyAnswer(owner, url) {
    if (!early?.live || early.owner !== owner || early.page !== pageId(url) || Date.now() - early.at > EARLY_MS) return null;
    const { live } = early;
    early.live = null;
    try {
      const body = await live;
      return Array.isArray(body?.collection) ? body : null;
    } catch { return null; } // Then it is asked for as usual.
  }
  function noteEarly(owner, url) {
    if (!url || !isLikesFirstPage(url) || !isOwnLikes(url)) return;
    whenIdle(() => {
      try {
        const clientId = config?.get('client_id') || seenClientId || null;
        localStorage.setItem(EARLY_KEY, JSON.stringify({ owner, url: cleanURL(url), clientId, count: likesLists.get(listIdentity(url))?.count || 0, keys: (chainKeys.get(pageId(url)) || []).slice(0, 150) }));
      } catch { /* Then the next visit starts as usual. */ }
    }, 5000);
  }

  // ---- A long Likes list opens with its first songs ----
  // Handing SoundCloud thousands of songs at once freezes the page until it has
  // made all of them. It gets the first ones, which is what you see, and the
  // rest a few at a time right after (see completeDirectly). Should that not
  // work, SoundCloud's own "load more" is answered with everything that is left.
  let held = null; // { owner, list, cursor, next, body, cut, at, state }
  function openingPart(owner, url, body) {
    if (!url || !isLikesFirstPage(url) || !isOwnLikes(url) || !/\/likes\/?$/.test(location.pathname)) return body;
    const songs = body?.collection;
    if (!Array.isArray(songs) || songs.length < OPEN_FIRST * 3) return body;
    // Sorted in another way, the first songs can be from anywhere in it.
    try {
      const sort = JSON.parse(sessionStorage.getItem('sc-layout-likes-sort-v1') || 'null');
      if (sort && (sort.key !== 'liked' || sort.descending === false)) return body;
    } catch { /* The usual order. */ }
    // Going back to a place further down needs the whole list at once.
    if (placeGuard || performance.now() - lastBackAt < 5000 || places.get(location.pathname)?.index > 20) return body;
    let cut = 0, next = null;
    for (const each of pageBreaks.get(pageId(url)) || []) {
      const at = each.id ? songs.findIndex(item => itemId(item) === each.id) + 1 : 0;
      if (at >= OPEN_FIRST) { cut = at; next = each.next; break; }
    }
    if (!cut || cut > songs.length - OPEN_FIRST || typeof next !== 'string') return body;
    next = withClientId(next);
    const mine = held = { owner, list: listIdentity(url), cursor: pageId(next), next, body, songs, cut, at: Date.now(), state: 'waiting', rush: false };
    setTimeout(() => { mine.songs = null; }, 30000);
    setTimeout(() => { if (held === mine && mine.state === 'waiting') askForHeld(); }, 4000);
    return { ...body, collection: songs.slice(0, cut), next_href: next };
  }
  function heldRest(owner, url) {
    if (!held || held.owner !== owner || typeof url !== 'string' || pageId(url) !== held.cursor) return null;
    if (held.state !== 'waiting') return { collection: [], next_href: null }; // It has them, or is getting them.
    const { body, cut } = held;
    held.state = 'given';
    held.body = null;
    return { collection: body.collection.slice(cut), next_href: body.next_href ?? null };
  }
  // No list took the rest by now: let SoundCloud ask for it.
  function askForHeld() {
    for (const ref of liveViews) {
      const view = ref.deref();
      if (!view || view.disposed || typeof view.fetchNextPage !== 'function' || !likesAddress(view.collection, view.options)) continue;
      Promise.resolve(view.fetchNextPage()).catch(() => {}).finally(scheduleSweep);
      return;
    }
  }
  async function fillGently(target, mine, from) {
    const songs = mine.body.collection, breath = () => new Promise(resolve => nextFrame(() => setTimeout(resolve, 0)));
    await breath(); // The first songs come on screen before anything else.
    await breath();
    for (let next = from, size = 30; next < songs.length;) {
      if (!mine.rush && userBusy()) await wait(60);
      const end = Math.min(songs.length, next + size), before = target.models.length, started = performance.now();
      target.set({ collection: songs.slice(next, end), next_href: end === songs.length ? mine.body.next_href ?? null : mine.next }, { parse: true, remove: false, merge: false });
      if (next === from && target.models.length <= before) return false;
      mine.cut = end;
      const spent = performance.now() - started;
      size = Math.max(10, Math.min(1000, Math.round((end - next) * (mine.rush ? FILL_MS * 5 : FILL_MS) / Math.max(0.5, spent))));
      next = end;
      await breath();
    }
    return true;
  }
  // Follow the saved list's paging links and load just those pages.
  async function loadChain(body, url, owner) {
    const pages = new Map();
    if (!Array.isArray(body?.collection)) return pages;
    // Pages of lists other than your Likes are joined only while fresh enough;
    // older ones are left for SoundCloud to load as you scroll.
    const maxAge = url && !isOwnLikes(url) ? MAX_AGE_MS : Infinity;
    const index = await pageIndex(owner);
    const seen = new Set();
    const own = url && pageId(url);
    if (own) seen.add(own);
    const keys = [];
    if (own) chainKeys.set(own, keys);
    let next = body.next_href;
    while (typeof next === 'string' && listURL(next)) {
      const id = pageId(next);
      if (!id || seen.has(id)) break;
      seen.add(id);
      if (!index.has(id)) await deepIndex(owner, index);
      const key = index.get(id);
      if (!key) break;
      const ready = await earlyPage(owner, key);
      const row = ready?.row ?? await transaction('readonly', entries => requestResult(entries.get(key)));
      if (!row || Date.now() - (row.saved || 0) > maxAge) break;
      keys.push(key);
      let page = ready?.page ?? null;
      if (page) { if (typeof page.next_href === 'string') page.next_href = withClientId(page.next_href); }
      else try { page = restore(row.body); } catch { /* Ignore damaged cache entries. */ }
      if (!Array.isArray(page?.collection)) break;
      pages.set(id, page);
      next = page.next_href;
    }
    return pages;
  }
  async function expandCached(body, owner, url) {
    const started = performance.now();
    const pages = await loadChain(body, url, owner);
    const { body: expanded, stitched } = combinePages(body, url, pages);
    // Playlist responses can contain ID-only stubs after their first few
    // tracks. For a single playlist, they are filled from saved songs before
    // SoundCloud creates the models, so every track shows at once. Lists of
    // playlists (your library, someone's playlists) are left as SoundCloud
    // sent them: they only show each playlist's first few tracks, which come
    // in full, and filling them once meant reading the whole cache for every
    // page of the list (seconds of work and gigabytes of memory).
    let filled = null;
    if (Array.isArray(expanded?.tracks) && hasStubs({ tracks: expanded.tracks })) {
      filled = await fillStubs(owner, expanded.tracks);
      expanded.tracks = filled.tracks;
    }
    const id = url ? pageId(url) : null;
    if (id) expandedURLs.add(`${owner}|${id}`);
    stats.lastList = {
      pages: 1 + stitched,
      items: Array.isArray(expanded?.collection) ? expanded.collection.length
        : Array.isArray(expanded?.tracks) ? expanded.tracks.filter(track => !isStub(track)).length : 0,
      ms: Math.round(performance.now() - started),
      filled: filled ? `${filled.found} of ${filled.wanted} bare tracks filled in ${filled.ms} ms` : null,
    };
    return expanded;
  }

  // Songs found in the cache while filling playlists, kept for the session
  // (at most KNOWN_TRACKS_MAX) so reopening a playlist needs no search.
  const KNOWN_TRACKS_MAX = 5000;
  const FILL_BUDGET_MS = 300;    // A playlist waits at most this long for its bare tracks; SoundCloud fetches the rest.
  const knownTracks = new Map();
  function rememberTrack(track) {
    const id = String(track.id);
    knownTracks.delete(id);
    knownTracks.set(id, track);
    if (knownTracks.size > KNOWN_TRACKS_MAX) knownTracks.delete(knownTracks.keys().next().value);
  }
  async function fillStubs(owner, tracks) {
    const started = performance.now();
    const bare = tracks.filter(track => track && typeof track === 'object' && !track.title && track.id != null);
    const needed = new Set(bare.map(track => String(track.id)).filter(id => !knownTracks.has(id)));
    if (needed.size) {
      try { await findSavedTracks(owner, needed, started); } catch (error) { noteError('Filling playlist tracks', error); }
    }
    let found = 0;
    const result = tracks.map(track => {
      const saved = track && !track.title && track.id != null ? knownTracks.get(String(track.id)) : null;
      if (!saved) return track;
      found++;
      return { ...saved, ...track };
    });
    return { tracks: result, wanted: bare.length, found, ms: Math.round(performance.now() - started) };
  }
  // Looks through saved rows one at a time, SoundCloud's track batches first
  // (where a playlist's songs usually are), and parses only rows whose text
  // mentions a wanted song. Stops once all are found or the time is up. Only
  // one row is in memory at a time.
  async function findSavedTracks(owner, needed, started) {
    const ranges = [
      IDBKeyRange.bound(`${owner}|trackBatch|`, `${owner}|trackBatch|\uffff`),
      IDBKeyRange.bound(`${owner}|`, `${owner}|\uffff`),
    ];
    const seen = new Set();
    for (const range of ranges) {
      if (!needed.size || performance.now() - started > FILL_BUDGET_MS) return;
      await transaction('readonly', entries => new Promise((resolve, reject) => {
        const cursor = entries.openCursor(range);
        cursor.onerror = () => reject(cursor.error);
        cursor.onsuccess = () => {
          const item = cursor.result;
          if (!item || !needed.size || performance.now() - started > FILL_BUDGET_MS) { resolve(); return; }
          if (!seen.has(item.key)) {
            seen.add(item.key);
            const body = item.value?.body;
            if (typeof body === 'string' && mentionsAny(body, needed)) {
              try { harvestTracks(JSON.parse(body), item.key.includes('|trackBatch|'), needed); } catch { /* Ignore damaged cache entries. */ }
            }
          }
          item.continue();
        };
      }));
    }
  }
  function mentionsAny(body, needed) {
    if (needed.size <= 16) {
      for (const id of needed) if (body.includes(`"id":${id},`) || body.includes(`"id":${id}}`)) return true;
      return false;
    }
    for (const match of body.matchAll(/"id":(\d+)[,}]/g)) if (needed.has(match[1])) return true;
    return false;
  }
  function harvestTracks(value, context, needed) {
    if (!value || typeof value !== 'object' || !needed.size) return;
    if (Array.isArray(value)) { for (const item of value) harvestTracks(item, context, needed); return; }
    if ((value.kind === 'track' || context) && value.id != null && value.title && value.duration != null) {
      const id = String(value.id);
      if (needed.delete(id)) rememberTrack(value);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (child && typeof child === 'object') harvestTracks(child, key === 'track' || key === 'tracks', needed);
    }
  }

  // ===========================================================================
  // New likes
  // ===========================================================================

  // SoundCloud's own sign-in token, sent only to SoundCloud's API hosts (listURL).
  function oauthToken() {
    const match = document.cookie.match(/(?:^|;\s*)oauth_token=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }
  // A request to SoundCloud's API, made the way SoundCloud's own pages make it.
  // `direct`: skip this script's own request interception (used by requests
  // made while answering one of SoundCloud's, so they are not caught again).
  async function apiJSON(value, { direct = false } = {}) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !['api-v2.soundcloud.com', 'api.soundcloud.com'].includes(url.hostname)) {
      throw new Error('Not a SoundCloud API URL');
    }
    const clientId = config?.get('client_id') || seenClientId;
    if (clientId) url.searchParams.set('client_id', clientId);
    const token = oauthToken();
    const fetcher = direct && typeof nativeFetch === 'function' ? nativeFetch : fetch;
    const response = await Reflect.apply(fetcher, window, [url.href, { credentials: 'omit', headers: token ? { Authorization: `OAuth ${token}` } : {} }]);
    if (!response.ok) throw new Error(`SoundCloud request failed (${response.status})`);
    return response.json();
  }
  async function fetchJSON(value) {
    if (!listURL(value)) throw new Error('Not a SoundCloud list URL');
    return apiJSON(value);
  }
  function responseBody(response) {
    if (response?.status !== 200 || !response.body) throw new Error(`SoundCloud request failed (${response?.status ?? 'no answer'})`);
    return response.body;
  }
  async function livePage(name, url) {
    if (rawByUrl && liveAPI) return responseBody(await Reflect.apply(rawByUrl, liveAPI, [name, url]));
    return fetchJSON(url);
  }
  function raceTimeout(promise, ms) {
    let timer;
    return Promise.race([
      promise.then(value => ({ value, timedOut: false })),
      new Promise(resolve => { timer = setTimeout(() => resolve({ value: null, timedOut: true }), ms); }),
    ]).finally(() => clearTimeout(timer));
  }
  // Lines the newest likes on SoundCloud up with the saved list. Returns the
  // list to show (or null if nothing changed) and saves the update.
  async function runLikesCheck({ key, page1, stitched: loading, clears, first, next }) {
    // Ask SoundCloud while the saved list is still being loaded, not after.
    let [page, stitched] = await Promise.all([first(), Promise.resolve(loading)]);
    capturePlayback(page);
    const saved = stitched?.collection;
    if (!Array.isArray(saved) || !Array.isArray(page1?.collection)) return null;
    const position = new Map();
    saved.forEach((item, index) => {
      const id = itemId(item);
      if (id && !position.has(id)) position.set(id, index);
    });
    if (saved.length && !position.size) return null; // Never rewrite items that cannot be matched.
    const live = [];
    let liveNext = null;
    let overlap = -1;
    for (let pages = 1; ; pages++) {
      if (!Array.isArray(page?.collection)) return null;
      const start = live.length;
      live.push(...page.collection);
      liveNext = typeof page.next_href === 'string' ? page.next_href : null;
      // The oldest server item that is also saved marks where the saved list continues.
      for (let index = live.length - 1; index >= start && overlap < 0; index--) {
        const at = position.get(itemId(live[index]));
        if (at !== undefined) overlap = at;
      }
      if (overlap >= 0 || pages >= MAX_LIVE_PAGES || !liveNext || !listURL(liveNext)) break;
      page = await next(liveNext);
      capturePlayback(page);
    }
    const liveIds = live.map(itemId);
    if (liveIds.some(id => !id)) return null;
    const inLive = new Set(liveIds);
    const added = live.filter(item => !position.has(itemId(item))).length;
    // Only the songs from SoundCloud need playback fields stripped; the saved
    // ones already have none, so the whole list is not copied again.
    const clean = item => JSON.parse(serialize(item));
    let display, stored, removed = 0;
    if (overlap < 0) {
      if (!live.length) return null;
      // Too many changes to line up with the saved list: restart it from the server's copy.
      stored = { ...page1, collection: live, next_href: liveNext };
      delete stored.__scRemoved;
      display = { ...stored, collection: live.map(clean), next_href: liveNext ? withClientId(cleanURL(liveNext)) : null };
      stats.likes = `restarted from the newest ${live.length} likes; older pages refill as you scroll`;
    } else {
      if (overlap === live.length - 1 && liveIds.every((id, index) => id === itemId(saved[index]))) {
        stats.likes = 'up to date';
        return null;
      }
      const own = page1.collection;
      const tail = saved.slice(overlap + 1).filter(item => !inLive.has(itemId(item)));
      display = { ...stitched, collection: [...live.map(clean), ...tail] };
      // Saved likes newer than the overlap that SoundCloud no longer lists were unliked.
      const gone = new Set(Array.isArray(page1.__scRemoved) ? page1.__scRemoved : []);
      for (const item of saved.slice(0, overlap + 1)) {
        const id = itemId(item);
        if (!id || inLive.has(id)) continue;
        removed++;
        // Those on the first page are simply dropped; later pages need a note.
        if (position.get(id) >= own.length) gone.add(id);
      }
      for (const id of inLive) gone.delete(id);
      stored = { ...page1, collection: [...live, ...own.slice(overlap + 1).filter(item => !inLive.has(itemId(item)))] };
      if (gone.size) stored.__scRemoved = [...gone].slice(-REMOVED_MAX);
      else delete stored.__scRemoved;
      const parts = [];
      if (added) parts.push(`${added} new`);
      if (removed) parts.push(`${removed} removed`);
      stats.likes = parts.length ? parts.join(', ') : 'order updated';
    }
    await rewrite(key, stored, clears);
    stats.newLikes += added;
    return withoutInternal(display);
  }
  function checkLikes(task) {
    const previous = likeChecks.get(task.key);
    if (previous && Date.now() - previous.at < RECHECK_MS) return previous.done ? Promise.resolve(null) : previous.promise;
    const record = { at: Date.now(), done: false, promise: null };
    record.promise = runLikesCheck(task)
      .then(value => { likesCheckedAt.set(task.key, Date.now()); return value; })
      .catch(error => { stats.likes = 'could not reach SoundCloud; showing saved likes'; noteError('Likes check', error); return null; })
      .finally(() => { record.done = true; });
    likeChecks.set(task.key, record);
    return record.promise;
  }
  // Start the new-likes check alongside loading the saved list. Wait for it
  // (up to LIVE_WAIT) only if no check finished in the last few minutes;
  // otherwise open at once and let it update the saved list for next time.
  function startLikesCheck(task) {
    const recent = Date.now() - (likesCheckedAt.get(task.key) || 0) < STALE_OK_MS;
    const deadline = Date.now() + LIVE_WAIT;
    const promise = checkLikes(task);
    return async body => {
      if (recent) return body;
      const outcome = await raceTimeout(promise, Math.max(0, deadline - Date.now()));
      if (outcome.timedOut) stats.likes = 'still checking; any new likes appear next time you open the list';
      return outcome.value || body;
    };
  }

  // ===========================================================================
  // Showing saved lists at once
  // ===========================================================================

  function markedList(collection) {
    const owner = account();
    for (const model of [collection, collection?.playlist]) {
      if (!model || typeof model !== 'object') continue;
      if (expandedModels.has(model)) return true;
      try {
        const url = typeof model.url === 'function' ? model.url() : model.url;
        const id = typeof url === 'string' ? pageId(url) : null;
        if (id && expandedURLs.has(`${owner}|${id}`)) return true;
      } catch { /* A view without a list URL keeps its normal behavior. */ }
    }
    return false;
  }
  function listModels(view) {
    const all = Array.isArray(view.collection?.models) ? view.collection.models : [];
    let rendered;
    try { rendered = view.getModelsToRender?.(); } catch { /* Use the collection itself. */ }
    if (!Array.isArray(rendered)) return all;
    // Some list views only return the part that is already on screen.
    const shown = typeof view._desiredLength === 'number' ? view._desiredLength : -1;
    return all.length > rendered.length && rendered.length === shown ? all : rendered;
  }
  function cachedLength(view) {
    if (!view?.collection) return 0;
    // Walking thousands of songs on every scroll frame adds up: reuse the
    // answer until the list, the served songs or the marked lists change.
    const signature = `${view.collection.models?.length}:${servedVersion}:${expandedURLs.size}:${shownLength(view)}`;
    const memo = lengthCache.get(view);
    if (memo?.signature === signature) return memo.value;
    const value = computeCachedLength(view);
    lengthCache.set(view, { signature, value });
    return value;
  }
  function computeCachedLength(view) {
    const models = listModels(view);
    if (!models.length) return 0;
    // Leading items that this script handed to SoundCloud from the cache.
    let prefix = 0;
    while (prefix < models.length && !isStub(models[prefix]) && servedItems.has(itemId(models[prefix]))) prefix++;
    if (!markedList(view.collection)) return prefix;
    // Stop at unknown playlist stubs rather than fetching uncached songs en masse.
    const firstStub = models.findIndex(isStub);
    return Math.max(prefix, firstStub < 0 ? models.length : firstStub);
  }
  function targetLength(view) {
    let count = cachedLength(view);
    const max = view.options?.maxDisplay;
    if (count && max) {
      if (max <= PREVIEW_MAX) count = Math.min(count, max);
      else if (count > max) view.options.maxDisplay = count;
    }
    return count;
  }
  function shownLength(view) {
    return typeof view._desiredLength === 'number' ? view._desiredLength : (applied.get(view) || 0);
  }
  function showItems(view, count) {
    expanding = true;
    try {
      applied.set(view, count);
      view.setDisplayedItems(count);
    } finally { expanding = false; }
  }
  const nextFrame = callback => (document.hidden || typeof requestAnimationFrame !== 'function'
    ? setTimeout(callback, 0) : requestAnimationFrame(callback));
  // How many more songs to draw so that drawn songs reach a few screens below
  // the window: 0 when far enough already. A big jump (e.g. the End key) asks
  // for enough to catch up at once. Lists that cannot be measured get a chunk.
  function songsWanted(view, shownNow) {
    const element = view._listElement?.[0] || view.el;
    if (!element || typeof element.getBoundingClientRect !== 'function') return RENDER_CHUNK;
    if (element.isConnected === false) return 0;
    const rect = element.getBoundingClientRect();
    if (!rect.width && !rect.height) return 0; // Hidden (e.g. another tab of the page).
    const missing = innerHeight * (1 + RENDER_AHEAD) - rect.bottom;
    if (missing <= 0) return 0;
    const perSong = shownNow > 0 && rect.height > 0 ? rect.height / shownNow : 80;
    return Math.max(RENDER_CHUNK, Math.min(600, Math.ceil(missing / perSong) + 10));
  }
  // The whole saved list stays loaded (for Play, shuffle and the queue), but
  // only the songs near where you are scrolled are drawn: a few screens
  // ahead, topped up as you scroll, straight from memory. Drawing all 2,000+
  // likes at once cost several hundred MB and made every click slower.
  // ---- Likes opened from another page ----
  // Opening Likes with Ctrl+R makes SoundCloud ask for the first page, which
  // the saved copy answers with your whole list. Arriving from another page
  // (Home -> Likes), SoundCloud often starts from songs it already had in
  // memory and never asks, so only those show. When a Likes list appears
  // holding part of your Likes, ask SoundCloud for "the next page" right away:
  // that request goes through the saved copy, which answers with the rest.
  const toppedUp = new WeakSet();
  const LIKES_PATH = /\/users\/[^/?#]+\/(?:likes|track_likes)(?:[/?#]|$)/;
  // Your Likes list being completed: your account -> the last song SoundCloud
  // already has. If no saved page matches SoundCloud's "next page" request
  // (a list loaded a few songs at a time, e.g. for the Home sidebar, stops
  // where no saved page starts), the request is answered from the saved full
  // list with every song after that one.
  const topUpEnds = new Map();
  // The address of your Likes behind a list, if it is your Likes. Arriving
  // from another page, SoundCloud shows Likes through a wrapper list that has
  // no address of its own and pulls songs from a "source" list; it is known
  // by its source's address, its own endpoint, or its options (type "likes"
  // of your account).
  function likesAddress(collection, options) {
    const addressOf = list => {
      try {
        const value = typeof list?.url === 'function' ? list.url() : list?.url;
        return typeof value === 'string' && LIKES_PATH.test(value) ? value : null;
      } catch { return null; }
    };
    const direct = addressOf(collection);
    if (direct) return direct;
    for (const source of Array.isArray(collection.sources) ? collection.sources : []) {
      for (const candidate of [source, source?.collection, source?.source]) {
        const found = candidate && typeof candidate === 'object' ? addressOf(candidate) : null;
        if (found) return found;
      }
    }
    try {
      const endpoint = typeof collection.getEndpointUrl === 'function' ? collection.getEndpointUrl() : null;
      if (typeof endpoint === 'string' && LIKES_PATH.test(endpoint)) return endpoint;
    } catch { /* Not available. */ }
    const me = account();
    if (me && options?.type === 'likes' && (options.resource_type ?? 'user') === 'user' && String(options.resource_id) === me) {
      return `https://api-v2.soundcloud.com/users/${me}/track_likes`;
    }
    return null;
  }
  // The list SoundCloud itself fills when it loads a page of your Likes: the
  // wrapper's source list (arriving from another page), or the list itself.
  // Only when there is exactly one.
  function fillableList(collection) {
    const isList = value => value && typeof value === 'object' && Array.isArray(value.models) && typeof value.set === 'function';
    if (!Array.isArray(collection.sources)) return isList(collection) ? collection : null;
    const found = [];
    for (const source of collection.sources) {
      const list = [source, source?.collection, source?.source].find(isList);
      if (list) found.push(list);
    }
    return found.length === 1 ? found[0] : null;
  }
  // Adds every song after the ones SoundCloud has, from your saved Likes,
  // straight into the list SoundCloud fills, the same way a page loaded from
  // its server would arrive. Returns null when done, or why it could not.
  const completing = new WeakSet();
  async function completeDirectly(collection, url) {
    const target = fillableList(collection);
    if (!account()) return 'not signed in';
    if (!target?.models?.length) return 'no list to fill found behind the Likes list';
    if (completing.has(target)) return null; // On its way.
    completing.add(target);
    try { return await completeList(collection, target, url); } finally { completing.delete(target); }
  }
  async function completeList(collection, target, url) {
    const owner = account();
    // Coming back, the list behind the page's own often has everything already.
    let whole = false;
    try { whole = target.models.length >= likesKnown(owner, url) && target.isFullyPopulated?.() === true; } catch { /* Not known. */ }
    if (whole) return drawFromSource(collection, target);
    let mine = held?.state === 'waiting' && held.owner === owner && held.list === listIdentity(url) ? held : null;
    const full = mine ? mine.body : await savedLikesList(owner, url);
    if (!full) return 'no saved copy of your Likes to complete the list from';
    const songs = full.collection, position = new Map(songs.map((item, index) => [itemId(item), index]));
    // The last of them may have been unliked meanwhile: then from the one before it.
    let from = 0;
    for (let index = target.models.length - 1; index >= 0 && !from; index--) from = (position.get(itemId(target.models[index])) ?? -1) + 1;
    if (!from) return 'the songs SoundCloud showed are not in the saved Likes (it will be brought up to date next time Likes opens)';
    if (from < songs.length) {
      if (!mine) {
        const next = (pageBreaks.get(pageId(url)) || []).map(each => each.next).find(Boolean) ?? full.next_href ?? null;
        mine = held = { owner, list: listIdentity(url), cursor: next ? pageId(next) : '', next, body: full, songs, cut: from, at: Date.now(), state: 'waiting', rush: false };
        const kept = mine;
        setTimeout(() => { kept.songs = null; }, 30000);
      }
      mine.state = 'filling';
      let done = false;
      try { done = await fillGently(target, mine, from); } finally { if (!done) mine.state = 'waiting'; }
      if (!done) return 'SoundCloud did not take the songs';
      mine.state = 'given';
      mine.body = null;
    }
    const more = full.next_href ?? null;
    try { target.trigger?.('sync', target, { collection: [], next_href: more }, {}); } catch { /* Only a notice. */ }
    if (!more) {
      try { target.setToFullyPopulated?.(); } catch { /* Not available. */ }
      if (collection !== target) { try { collection.setToFullyPopulated?.(); } catch { /* Not available. */ } }
    }
    stats.topUpsDirect++;
    return drawFromSource(collection, target);
  }
  // Coming from another page, the page's list is one in front of the real one.
  // It takes over the songs a batch (24) at a time, each time it is asked for
  // more, as when you scroll to the end. Ask until it has them all, with
  // batches as big as fit in a frame.
  const taken = collection => { try { return collection.getNumSourceModels?.() ?? collection.length; } catch { return collection.length; } };
  async function drawFromSource(collection, target) {
    if (collection === target) return null;
    if (typeof collection.setLimit !== 'function' || typeof collection.fetch !== 'function' || !collection.options) return 'the list on the page cannot be asked for more';
    const breath = () => new Promise(resolve => nextFrame(() => setTimeout(resolve, 0)));
    for (let size = 48; taken(collection) < target.models.length;) {
      if (!liveCollection(collection)) return null; // You went to another page.
      if (!rushing.has(collection) && userBusy()) await wait(60);
      const before = taken(collection), usual = collection.options.limit, started = performance.now();
      collection.setLimit(Math.min(size, target.models.length - before));
      try { collection.fetch({}); } finally { collection.setLimit(usual); }
      const added = taken(collection) - before;
      if (added <= 0) return 'the list on the page did not take the songs';
      size = Math.max(10, Math.min(600, Math.round(added * (rushing.has(collection) ? FILL_MS * 5 : FILL_MS) / Math.max(0.5, performance.now() - started))));
      await breath();
    }
    rushing.delete(collection);
    return null;
  }
  const rushing = new WeakSet(); // Lists you are already far down in.
  function liveCollection(collection) {
    for (const ref of liveViews) { const view = ref.deref(); if (view && !view.disposed && view.collection === collection) return true; }
    return false;
  }
  // ---- Making sure your Likes are all there ----
  // Coming from another page, SoundCloud can show a short list it still had in
  // memory without asking for anything, and can even take it for the whole
  // list. Nothing would notice until you scroll. So while your Likes are on
  // screen, their number is compared with what is saved, and what is missing is
  // added, again a little later if it did not work the first time.
  const KEEP_WAITS = [400, 1000, 2500, 5000, 10000];
  const likesWatch = new WeakMap(); // View -> how that went so far.
  function likesKnown(owner, url) {
    const id = listIdentity(url), list = likesLists.get(id);
    if (list?.owner === owner && list.count) return list.count;
    try {
      const note = JSON.parse(localStorage.getItem(EARLY_KEY) || 'null');
      if (note?.owner === owner && note.count && listIdentity(note.url) === id) return note.count;
    } catch { /* Not known. */ }
    return Infinity;
  }
  function keepLikesComplete() {
    if (document.hidden || storageFailed || !/\/likes\/?$/.test(location.pathname)) return;
    const owner = account();
    if (!owner) return;
    for (const ref of liveViews) {
      const view = ref.deref(), list = view?._listElement?.[0], size = view?.collection?.models?.length;
      if (!size || view.disposed || !list?.isConnected || (view.options?.maxDisplay && view.options.maxDisplay <= PREVIEW_MAX)) continue;
      let watch = likesWatch.get(view);
      if (watch?.settled === size || watch?.busy) continue;
      const url = likesAddress(view.collection, view.options);
      if (!url || !isOwnLikes(url)) continue;
      // What the filter shows is not meant to be complete.
      if (list.closest('.collection__likesSection')?.querySelector('.collectionSection__filters input')?.value) continue;
      const now = performance.now();
      if (!watch) {
        likesWatch.set(view, watch = { tries: 0, next: now + KEEP_WAITS[0], size, settled: 0, busy: false });
        try { expandView(view); } catch (error) { noteError('completing Likes', error); }
        continue;
      }
      if (size > watch.size) { watch.next = Math.max(watch.next, now + KEEP_WAITS[0]); watch.size = size; continue; } // Still arriving.
      if (now < watch.next) continue;
      let whole = null;
      try { whole = view.collection.isFullyPopulated?.() ?? null; } catch { /* Not known. */ }
      if (whole !== false && size >= likesKnown(owner, url)) { watch.settled = size; continue; }
      if (watch.tries >= KEEP_WAITS.length) { watch.settled = size; continue; }
      watch.next = now + KEEP_WAITS[watch.tries++];
      watch.busy = true;
      addMissingLikes(view, url, watch).catch(error => noteError('completing Likes', error)).finally(() => {
        watch.busy = false;
        watch.next = Math.max(watch.next, performance.now() + KEEP_WAITS[0]);
        scheduleSweep();
      });
    }
  }
  async function addMissingLikes(view, url, watch) {
    const before = view.collection.models.length, owner = account();
    const problem = await completeDirectly(view.collection, url);
    const now = view.collection.models.length;
    if (now > before) { stats.lastTopUp = `${before} → ${now} songs, added while you were on the page`; watch.size = now; watch.tries = 0; return; }
    const behind = fillableList(view.collection);
    if (!problem) { if (!completing.has(behind) && taken(view.collection) >= (behind?.models.length ?? 0)) watch.settled = before; return; } // Nothing was missing.
    stats.topUpRoute = problem;
    // Otherwise the way SoundCloud loads more itself, answered from the saved copy.
    const lastId = itemId(view.collection.models[before - 1]);
    if (lastId) topUpEnds.set(owner, { lastId, at: Date.now() });
    if (typeof view.fetchNextPage === 'function') await raceTimeout(Promise.resolve(view.fetchNextPage()).catch(() => {}), 15000);
    if (view.collection.models.length <= before && watch.tries === 3) rebuildLikes();
  }
  // As if you clicked the Likes tab again. Once per page load at most.
  function rebuildLikes() {
    const history = liveBackbone?.history;
    if (hooks.rebuilt || window.scrollY > 300 || typeof history?.loadUrl !== 'function') return;
    hooks.rebuilt = 'page shown again because songs were missing';
    history.loadUrl(history.fragment ?? history.getFragment?.());
  }
  setInterval(() => { try { keepLikesComplete(); } catch (error) { noteError('checking your Likes', error); } }, 300);
  // The addresses requested shortly after a top-up asks SoundCloud for more
  // (for the diagnostics, when the songs did not come from the saved copy).
  let topUpWatch = null;
  function noteTopUpRequest(url) {
    if (!topUpWatch || performance.now() > topUpWatch.until || typeof url !== 'string' || !url.includes('api-v2.soundcloud.com')) return;
    try { const parsed = new URL(url); topUpWatch.paths.push(`${parsed.pathname}?${[...parsed.searchParams.keys()].filter(key => key !== 'client_id').join('&')}`); } catch { /* Not an address. */ }
  }
  function topUpLikes(view) {
    if (toppedUp.has(view)) return;
    const collection = view.collection;
    const options = view.options || {};
    if (options.fullPageList === false || (options.maxDisplay && options.maxDisplay <= PREVIEW_MAX)) return; // Sidebars and shelves.
    // On a Likes page, say why the main list was not completed (for the diagnostics).
    const onLikesPage = /\/likes\/?$/.test(location.pathname);
    const skip = reason => { if (onLikesPage) stats.topUpSkip = `${new Date().toLocaleTimeString()}: ${reason}`; };
    if (!collection || typeof view.fetchNextPage !== 'function') { skip('the list has no way to load more'); return; }
    if (!collection.models?.length) return;
    const url = likesAddress(collection, options);
    if (!url) {
      let own;
      try { own = typeof collection.url === 'function' ? collection.url() : collection.url; } catch { own = null; }
      try { skip(`list not recognized as your Likes (address ${new URL(own, location.origin).pathname}, type ${options.type ?? '-'})`); } catch { skip('list not recognized as your Likes'); }
      return;
    }
    toppedUp.add(view);
    if (typeof collection.isFullyPopulated === 'function' && collection.isFullyPopulated()) {
      skip(`SoundCloud considers its ${collection.models.length} songs complete`);
      return;
    }
    // Opened from the saved copy (e.g. after a reload): the list already ends
    // where the saved songs end, so joining them all again would add nothing.
    const served = likesLists.get(listIdentity(url));
    if (served?.lastId && served.owner === account() && itemId(collection.models[collection.models.length - 1]) === served.lastId) {
      skip(`it already shows all ${collection.models.length} saved songs`);
      return;
    }
    const before = collection.models.length;
    stats.topUps++;
    completeDirectly(collection, url).catch(error => `error: ${String(error?.message || error).slice(0, 80)}`).then(problem => {
      if (!problem) {
        stats.lastTopUp = `${before} → ${collection.models?.length ?? '?'} songs, added from the saved copy`;
        scheduleSweep();
        return;
      }
      // Otherwise ask SoundCloud for the next page, answered from the saved
      // copy when the request is recognized.
      stats.topUpRoute = problem;
      const lastId = itemId(collection.models[collection.models.length - 1]);
      if (lastId && account()) topUpEnds.set(account(), { lastId, at: Date.now() });
      topUpWatch = { until: performance.now() + 4000, paths: [] };
      stats.topUpRequests = topUpWatch.paths;
      Promise.resolve(view.fetchNextPage()).catch(() => {}).finally(() => {
        stats.lastTopUp = `${before} → ${collection.models?.length ?? '?'} songs, by asking SoundCloud`;
        scheduleSweep();
      });
    });
  }
  function expandView(view) {
    if (expanding || !view || view.disposed || typeof view.setDisplayedItems !== 'function') return;
    try { topUpLikes(view); } catch (error) { noteError('completing Likes', error); }
    // Long saved lists are drawn as a window instead (below).
    if (windows.has(view)) { scheduleWindow(view); return; }
    if (canWindow(view)) { startWindow(view); return; }
    if (progressive.get(view)) return; // A chunk is being drawn; it checks again when done.
    // Already showing every loaded item: nothing to work out.
    const shownNow = shownLength(view);
    const loaded = view.collection?.models?.length;
    if (typeof loaded === 'number' && shownNow >= loaded) return;
    const available = targetLength(view);
    if (available <= shownNow) return;
    const wanted = songsWanted(view, shownNow);
    if (!wanted) return;
    // A list that redraws everything on each change is drawn in bigger chunks.
    const target = Math.min(available, shownNow + (redrawsAll.has(view) ? Math.max(wanted, RENDER_CHUNK * 5) : wanted));
    const task = { target, chunk: redrawsAll.has(view) ? target : RENDER_FIRST, done: 0 };
    progressive.set(view, task);
    stats.viewsExpanded++;
    const step = () => {
      if (windows.has(view)) { progressive.delete(view); return; }
      // task.done guarantees progress even if SoundCloud reports its length differently.
      const now = Math.max(shownLength(view), task.done);
      if (view.disposed || view.el?.isConnected === false || now >= task.target) {
        progressive.delete(view);
        // Still close to the end of what is drawn? Add the next chunk.
        if (!view.disposed && now >= task.target) nextFrame(() => { try { expandView(view); } catch {} });
        return;
      }
      // Let a click or scroll be handled first; draw more on a later frame.
      if (userBusy()) { nextFrame(step); return; }
      const next = Math.min(task.target, now + task.chunk);
      const started = performance.now();
      try { showItems(view, next); } catch { progressive.delete(view); return; }
      task.done = next;
      const elapsed = performance.now() - started;
      const added = next - now;
      if (task.unit === undefined) task.unit = Math.max(0.01, elapsed / added);
      else if (elapsed > 2 * added * task.unit + 16) {
        // Each step costs far more than the items it adds: SoundCloud redraws
        // the whole list every time, so steps only add work. Finish in one go.
        redrawsAll.add(view);
        try { showItems(view, task.target); } catch { /* Keep what is shown. */ }
        progressive.delete(view);
        nextFrame(() => { try { expandView(view); } catch {} });
        return;
      }
      // Size the next step to fit the per-frame budget.
      if (elapsed > 0.5) task.chunk = Math.max(8, Math.min(400, Math.round(added * RENDER_BUDGET / elapsed)));
      else task.chunk = Math.min(400, task.chunk * 2);
      nextFrame(step);
    };
    nextFrame(step);
  }
  function trackView(view) {
    if (typeof WeakRef !== 'function' || !view || trackedViews.has(view)) return;
    trackedViews.add(view);
    liveViews.add(new WeakRef(view));
  }
  function sweep(scrolling = false, stamp) {
    for (const ref of liveViews) {
      const view = ref.deref();
      if (!view || view.disposed) { liveViews.delete(ref); continue; }
      // The scroll callback already runs on a frame. Draw now instead of
      // queuing another frame, unless a pending draw owns this update.
      if (scrolling && windows.has(view)) {
        if (!windowQueued.has(view)) drawWindow(view, stamp);
        continue;
      }
      try { expandView(view); } catch { /* Leave this list as SoundCloud rendered it. */ }
    }
  }
  // Cached data can reach a list after its own fetch callbacks have run, so
  // check the open lists again shortly after every cache hit.
  function scheduleSweep() {
    for (const timer of sweepTimers) clearTimeout(timer);
    sweepTimers = [0, 250, 1000].map(delay => setTimeout(sweep, delay));
  }
  // ===========================================================================
  // Windowed long lists
  // ===========================================================================

  // A long saved list is drawn as a window: only the songs on screen plus a
  // little either side exist on the page. Space above and below stands in for
  // the rest, sized from the songs' real height, so the scrollbar covers the
  // whole list and you can drag anywhere. Songs that leave the window are
  // disposed by SoundCloud's own code (freeing their memory) and rebuilt if
  // you come back. Play, the queue and shuffle use SoundCloud's full list of
  // songs, which is never touched; only what is drawn changes.
  //
  // Built from SoundCloud's own list parts: addListItemSubview + render +
  // addListItemToDOM (at the top or bottom) to draw a song, and removeSubview
  // + _dispose to remove one. Its "load more near the bottom" (preloadAt) is
  // switched off for these lists so the two do not fight.
  // Any long SoundCloud list can be windowed, wherever its songs came from
  // (1.8.0 also required the list to come from the saved copy, and that
  // check failed on the real Likes page, so the window never switched on).
  // Lists the window stepped aside for (drawing kept failing): SoundCloud draws them.
  const windowGaveUp = new WeakSet();
  const WINDOW_MAX_FAILURES = 30;
  function windowBlocker(view, minimum = WINDOW_MIN) {
    if (windowGaveUp.has(view)) return 'drawing kept failing, so SoundCloud draws this list';
    const models = view.collection?.models;
    const options = view.options;
    if (!Array.isArray(models)) return 'no song list';
    if (models.length < minimum) return `only ${models.length} songs`;
    if (!view._listElement?.[0]) return 'no list element';
    if (!options) return 'no list options';
    if (options.fullPageList === false) return 'list scrolls inside a box';
    if (options.inverted) return 'list is upside down';
    if (options.maxDisplay && options.maxDisplay <= PREVIEW_MAX) return 'preview list';
    const missing = ['addListItemSubview', 'addListItemToDOM', 'getSubviewWrapper', 'removeSubview', 'getListItemViews']
      .find(name => typeof view[name] !== 'function');
    return missing ? `list has no ${missing}` : null;
  }
  function canWindow(view) {
    const reason = windowBlocker(view);
    // Remember why a long list was not windowed, for the panel and diagnostics.
    if (reason && (view.collection?.models?.length || 0) >= WINDOW_MIN) stats.windowSkip = reason;
    return !reason;
  }
  // A song's element on the page. SoundCloud's own lookup fails for songs it
  // has disposed (e.g. when it clears the list while you filter): those are
  // simply not on the page.
  const wrapperOf = (view, sub) => {
    try { return view.getSubviewWrapper(sub)?.[0] || null; } catch { return null; }
  };
  function equivalent(view, sub, model) {
    const key = value => value?.getEquivalencyKey?.() ?? value?.cid ?? value;
    const target = typeof view.getSubviewModel === 'function' ? view.getSubviewModel(model) : model;
    return key(sub?.model) === key(target);
  }
  function drawSong(view, model, atTop) {
    const sub = view.addListItemSubview(model);
    sub.render();
    view.addListItemToDOM(sub, atTop ? 0 : -1);
    if (windows.get(view)?.perRow === 1) {
      try { warmSong(model, wrapperOf(view, sub)); } catch { /* SoundCloud loads it when it comes on screen. */ }
    }
    return sub;
  }

  // ---- Songs ready before you reach them (list view) ----
  // SoundCloud fetches a row's cover and waveform only once that row is on
  // screen, so when you scroll fast both always come in late, however early
  // the row itself was drawn. Rows are drawn well ahead here, so both can be
  // under way by then. A small copy of the cover (about 5 KB) goes underneath,
  // and SoundCloud's own fades in on top of it. The waveform's data goes into
  // the browser's cache, where SoundCloud finds it a moment later; the row also
  // says where it is, so that the Bottom Player Waveform script can draw from
  // it before the row is on screen.
  const LOOK_AHEAD = 14; // Songs beyond the drawn ones, in the direction you are going.
  const thrifty = () => navigator.connection?.saveData === true;
  // Loads addresses, a few at a time. The last asked for goes first: when you
  // race through a list, what you have passed no longer matters.
  function warmer(atOnce, load) {
    const known = new Map(), waiting = []; // Address -> { ready, uses }.
    let busy = 0;
    const next = () => {
      while (busy < atOnce && waiting.length) {
        const address = waiting.pop(), entry = known.get(address);
        if (!entry || entry.asked) continue;
        entry.asked = true;
        busy++;
        load(address).then(() => {
          entry.ready = true;
          for (const use of entry.uses.splice(0)) use();
        }, () => { known.delete(address); }).finally(() => { busy--; next(); });
      }
    };
    return (address, use, later) => {
      let entry = known.get(address);
      if (entry?.ready) { use?.(); return; }
      if (!entry) {
        entry = { ready: false, asked: false, uses: [] };
        known.set(address, entry);
        if (later) waiting.unshift(address); else waiting.push(address);
        if (waiting.length > 48) known.delete(waiting.shift());
        if (known.size > 3000) known.delete(known.keys().next().value);
      } else if (!entry.asked && !later) waiting.push(address); // Needed sooner than thought.
      if (use) entry.uses.push(use);
      next();
    };
  }
  const warmCover = warmer(6, address => new Promise((done, failed) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = done;
    image.onerror = failed;
    image.src = address;
  }));
  const warmWave = warmer(4, address => fetch(address, { credentials: 'omit', priority: 'low' })
    .then(response => (response.ok ? response.arrayBuffer() : Promise.reject(new Error(String(response.status))))));
  function coverOf(sound) {
    const address = field(sound, 'artwork_url') || field(field(sound, 'user'), 'avatar_url');
    return typeof address === 'string' && /^https:\/\/[a-z0-9]+\.sndcdn\.com\/.+-large\.\w+/.test(address) ? address.replace('-large.', '-t120x120.') : null;
  }
  function waveOf(sound) {
    const address = field(sound, 'waveform_url');
    return typeof address === 'string' && address.startsWith('https://wave.sndcdn.com/') ? address.replace(/\.png$/, '.json') : null;
  }
  // With a row: for that row. Without: only into the cache, after everything else.
  function warmSong(model, row) {
    if (!model || (!row && thrifty())) return;
    const inner = field(model, 'track') || field(model, 'playlist'), sound = inner && typeof inner === 'object' ? inner : model;
    const cover = coverOf(sound), wave = waveOf(sound);
    if (wave) {
      row?.setAttribute('data-sc-wave', wave);
      if (!thrifty()) warmWave(wave, null, !row);
    }
    if (!cover) return;
    const holder = row?.querySelector('.sound__artwork .image');
    warmCover(cover, holder && (() => {
      const full = holder.querySelector('span');
      if (full?.style.opacity === '1') return; // SoundCloud's own is already there.
      holder.style.backgroundImage = `url("${cover}")`;
      holder.style.backgroundSize = 'cover';
      // Once the full cover has faded in over it, the small one goes.
      holder.addEventListener('transitionend', event => {
        if (event.target !== full || full.style.opacity !== '1') return;
        holder.style.backgroundImage = holder.style.backgroundSize = '';
      });
    }), !row);
  }
  function lookAhead(models, state, top) {
    if (state.perRow !== 1) return;
    const down = top >= (state.lastTop ?? 0);
    state.lastTop = top;
    const from = down ? state.end : state.start - 1;
    if (state.aheadFrom === from && state.aheadDown === down) return;
    state.aheadFrom = from;
    state.aheadDown = down;
    for (let step = 0; step < LOOK_AHEAD; step++) {
      const model = models[down ? from + step : from - step];
      if (!model) break;
      try { warmSong(model, null); } catch { return; }
    }
  }

  // ---- Where songs are not drawn yet, the outline of one ----
  // Racing through a list, or jumping, can outrun the drawing for a moment.
  // The empty space then shows what is about to be there, in exactly the
  // places it will take, so that rows fill in instead of appearing.
  let ghostStyle = null;
  function ghostRows(view, state) {
    const { list } = state, row = wrapperOf(view, state.views[state.views.length >> 1]);
    const cover = state.perRow === 1 && row?.querySelector('.sound__artwork .image');
    if (!cover) { list.classList.remove('sc-ghosts'); return; }
    const topOf = sub => wrapperOf(view, sub).getBoundingClientRect().top, count = state.views.length;
    const step = count > 1 ? (topOf(state.views[count - 1]) - topOf(state.views[0])) / (count - 1) : 0;
    if (step < 20 || topOf(state.views[1]) - topOf(state.views[0]) < 20) return; // Nothing to go by yet, or several per row.
    const frame = list.getBoundingClientRect(), top = row.getBoundingClientRect().top, ink = getComputedStyle(row).color;
    const width = Math.round(frame.width), height = Math.round(step * 100) / 100;
    const areas = [cover, row.querySelector('.soundTitle__username'), row.querySelector('.soundTitle__title'), row.querySelector('.sound__waveform .waveform')]
      .map(part => part?.getBoundingClientRect()).map(area => area && area.width > 0 && { x: Math.round(area.left - frame.left), y: Math.round(area.top - top), w: Math.round(area.width), h: Math.round(area.height) });
    const [art, artist, title, wave] = areas;
    const key = [width, height, ink, JSON.stringify([art, artist && [artist.x, artist.y], title && [title.x, title.y], wave])].join();
    if (!art || state.ghost === key) return;
    state.ghost = key;
    const block = (x, y, w, h, strength, round = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${round}" fill-opacity="${strength}"/>`;
    const corner = getComputedStyle(cover).borderTopLeftRadius, round = Math.min(art.w / 2, (parseFloat(corner) || 0) * (corner.includes('%') ? art.w / 100 : 1));
    const picture = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" fill="${ink}">${block(art.x, art.y, art.w, art.h, 0.07, round)}${
      artist ? block(artist.x, artist.y + artist.h / 2 - 2, 74, 4, 0.1, 2) : ''}${title ? block(title.x, title.y + title.h / 2 - 3, 168, 5, 0.17, 2.5) : ''}${
      wave ? block(wave.x, wave.y + wave.h * 0.67, wave.w, 1, 0.22) : ''}</svg>`;
    if (!ghostStyle?.isConnected) {
      ghostStyle = document.createElement('style');
      // These two change while scrolling: not inherited, or every change would
      // restyle every row in the list.
      ghostStyle.textContent = `
        @property --sc-ghosts-above { syntax: "<length>"; inherits: false; initial-value: 0px; }
        @property --sc-ghosts-below { syntax: "<length>"; inherits: false; initial-value: 0px; }
        .sc-ghosts { position: relative; }
        .sc-ghosts::before, .sc-ghosts::after {
          content: "" !important; display: block !important; position: absolute; left: 0; right: 0; pointer-events: none;
          background: var(--sc-ghost) 0 0 / var(--sc-ghost-size) repeat-y;
        }
        .sc-ghosts::before { top: 0; --sc-ghosts-above: inherit; height: var(--sc-ghosts-above); background-position: 0 100%; } .sc-ghosts::after { bottom: 0; --sc-ghosts-below: inherit; height: var(--sc-ghosts-below); }`;
      (document.head || document.documentElement).append(ghostStyle);
    }
    list.style.setProperty('--sc-ghost', `url("data:image/svg+xml,${encodeURIComponent(picture)}")`);
    list.style.setProperty('--sc-ghost-size', `${width}px ${height}px`);
    list.classList.add('sc-ghosts');
  }
  // One song, or null if it cannot be drawn right now (e.g. the list is
  // changing under the window while you type in the filter).
  function drawSafely(view, model, atTop) {
    if (!model) return null;
    try { return drawSong(view, model, atTop); } catch (error) { noteError('drawing a long list', error); return null; }
  }
  // Something went wrong drawing: start over on the next frame from the list as
  // it is then; if it keeps going wrong (30 times in a row, or 8 times within
  // 4 seconds), step aside and let SoundCloud draw the list.
  function windowFailed(view) {
    const state = windows.get(view);
    if (!state) return;
    state.failures = (state.failures || 0) + 1;
    const now = performance.now();
    state.failTimes = [...(state.failTimes || []).filter(at => now - at < 4000), now];
    if (state.failures >= WINDOW_MAX_FAILURES || state.failTimes.length >= 8) {
      stopWindow(view, 'drawing kept failing, so SoundCloud draws this list');
      return;
    }
    state.dirty = true;
    scheduleWindow(view);
  }
  function stopWindow(view, reason) {
    const state = windows.get(view);
    if (!state) return;
    windows.delete(view);
    windowGaveUp.add(view);
    stats.windowSkip = reason;
    for (const sub of view.getListItemViews?.() || []) removeSong(view, sub);
    state.list.style.paddingTop = state.list.style.paddingBottom = '';
    state.list.style.overflowAnchor = '';
    state.list.classList.remove('sc-ghosts');
    // SoundCloud's own "load more near the bottom" back on.
    if (view.options && state.preloadAt !== -1e9) view.options.preloadAt = state.preloadAt;
    view._desiredLength = 0;
    try { view.setDisplayedItems?.(Math.min(view.collection?.models?.length || 0, 48)); } catch { /* SoundCloud redraws on its own. */ }
  }
  function removeSong(view, sub) {
    try {
      const wrapper = view.getSubviewWrapper(sub);
      view.removeSubview(sub);
      if (wrapper?.detach) wrapper.detach(); else wrapper?.[0]?.remove();
      sub._dispose?.();
      stats.windowRemoved++;
      // Its waveform pictures are about half a megabyte a song, and would stay
      // until the browser next tidies up: let go of them now.
      for (const canvas of wrapper?.[0]?.querySelectorAll('canvas') || []) canvas.width = canvas.height = 0;
    } catch { /* Already gone. */ }
  }
  // Songs per row (1 in list view, several in grid view) and the height of a row.
  // Kept for the next time the same kind of list is shown at the same width.
  const rowSizes = new Map();
  const sizeKey = list => `${list.className}|${list.parentElement?.className}|${Math.round(list.getBoundingClientRect().width)}`;
  function measureWindow(view, state) {
    const views = state.views;
    if (!views.length) return;
    // Only songs still on the page can be measured: removed ones measure as
    // zero-sized at the top (and would look like one long row). If any are
    // gone (e.g. SoundCloud cleared them while filtering), keep the last
    // measurements.
    if (!views.every(sub => wrapperOf(view, sub)?.parentNode === state.list)) return;
    // A vertical list needs just two reads to establish one item per row.
    const first = wrapperOf(view, views[0]).getBoundingClientRect().top;
    let perRow = 1;
    while (perRow < Math.min(25, views.length)) {
      const top = wrapperOf(view, views[perRow]).getBoundingClientRect().top;
      if (Math.abs(top - first) >= 2) break;
      perRow++;
    }
    const rows = Math.ceil(views.length / perRow);
    const lastRowFirst = wrapperOf(view, views[(rows - 1) * perRow]);
    const lastElement = wrapperOf(view, views[views.length - 1]);
    let rowH = 0;
    if (rows > 1 && lastRowFirst) rowH = (lastRowFirst.getBoundingClientRect().top - first) / (rows - 1);
    else if (lastElement) rowH = lastElement.getBoundingClientRect().bottom - first;
    state.perRow = perRow;
    if (rowH > 0) state.rowH = rowH;
    state.sized = rows > 1;
    if (state.sized) rowSizes.set(sizeKey(state.list), { perRow, rowH: state.rowH });
    try { ghostRows(view, state); } catch { /* Only for looks. */ }
  }
  function startWindow(view) {
    const list = view._listElement[0];
    progressive.delete(view);
    const state = {
      list, start: 0, end: 0, views: [], topPad: 0, bottomPad: 0, perRow: 1, rowH: 150,
      dirty: true, remeasure: false, fetching: false, preloadAt: view.options.preloadAt,
    };
    windows.set(view, state);
    stats.windowedLists++;
    // SoundCloud's own "load more near the bottom" is replaced by the window.
    view.options.preloadAt = -1e9;
    // The browser's scroll anchoring would fight the window's own adjustments.
    list.style.overflowAnchor = 'none';
    // Keep what SoundCloud already drew if it is simply the top of the list.
    const models = view.collection.models;
    const byWrapper = new Map(view.getListItemViews().map(sub => [wrapperOf(view, sub), sub]));
    const ordered = [...list.children].map(child => byWrapper.get(child)).filter(Boolean);
    if (ordered.length && ordered.length === byWrapper.size && ordered.every((sub, index) => equivalent(view, sub, models[index]))) {
      state.views = ordered;
      state.end = ordered.length;
      state.dirty = false;
      measureWindow(view, state);
    }
    try {
      // A change anywhere in the list redraws the window (SoundCloud's own
      // handling of it is switched off above).
      view.listenTo?.(view.collection, 'remove reset sort filter', () => markWindowDirty(view));
      view.listenTo?.(view.collection, 'change:track change:playlist change:title change:playback_count change:likes_count change:duration change:created_at', () => {
        monthCache.delete(view);
        if (windows.get(view)?.likesSort) markWindowDirty(view);
      });
    } catch { /* The window still redraws when SoundCloud rebuilds the list. */ }
    scheduleWindow(view);
  }
  function markWindowDirty(view) {
    const state = windows.get(view);
    if (!state) return;
    monthCache.delete(view);
    if (state.likesSort) state.likesSort.result = null;
    state.dirty = true;
    scheduleWindow(view);
  }
  // Songs added after the window only lengthen the space below it.
  function windowAdded(view, model, collection) {
    const state = windows.get(view);
    if (!state) return;
    // A newly loaded song can sort ahead of any existing row.
    if (state.likesSort) { markWindowDirty(view); return; }
    const index = (collection || view.collection)?.indexOf?.(model);
    if (!(index >= state.end)) state.dirty = true;
    scheduleWindow(view);
  }
  function scheduleWindow(view) {
    if (windowQueued.has(view)) return;
    windowQueued.add(view);
    nextFrame(stamp => {
      windowQueued.delete(view);
      drawWindow(view, stamp);
    });
  }
  function drawWindow(view, stamp, landing = false) {
    const state = windows.get(view);
    if (!state || (stamp != null && state.lastDraw === stamp)) return;
    state.lastDraw = stamp;
    try { updateWindow(view, landing); } catch (error) { noteError('drawing a long list', error); windowFailed(view); }
  }
  function setPads(state) {
    const style = state.list.style;
    const top = `${Math.max(0, Math.round(state.topPad))}px`;
    const bottom = `${Math.max(0, Math.round(state.bottomPad))}px`;
    if (style.paddingTop !== top) { style.paddingTop = top; style.setProperty('--sc-ghosts-above', top); }
    if (style.paddingBottom !== bottom) { style.paddingBottom = bottom; style.setProperty('--sc-ghosts-below', bottom); }
  }
  function updateWindow(view, landing = false) {
    const state = windows.get(view);
    if (!state) return;
    if (view.disposed) { windows.delete(view); return; }
    const list = view._listElement?.[0];
    if (!list) return;
    if (list !== state.list) {
      // SoundCloud rebuilt the list (e.g. after a reset): start the window again.
      state.list = list;
      state.ghost = null;
      state.outlined = false;
      list.style.overflowAnchor = 'none';
      state.dirty = true;
    }
    if (state.remeasure) {
      const perRow = state.perRow;
      measureWindow(view, state);
      state.remeasure = false;
      if (state.perRow !== perRow) state.dirty = true;
    } else if (!state.sized && !state.dirty && state.views.length > 1) {
      // Measured when there was no second row yet, as right after a switch to
      // the grid: that tells too few songs per row. Measure until there is one.
      measureWindow(view, state);
      if (state.start % state.perRow) state.dirty = true;
    }
    const models = displayModels(view);
    const total = models.length, ready = readySongs(view, models);
    // The list's contents may have been replaced without any event (e.g. the
    // filter): if the songs drawn are no longer the songs at those places,
    // draw again from the current contents.
    // SoundCloud may also have cleared the drawn songs off the page and drawn
    // some itself (the filter does): then the window's songs are no longer
    // in the list, and it draws again.
    const onPage = sub => wrapperOf(view, sub)?.parentNode === list;
    if (!state.dirty && state.views.length && (state.end > total
      || !equivalent(view, state.views[0], models[state.start])
      || !equivalent(view, state.views[state.views.length - 1], models[state.end - 1])
      || !onPage(state.views[0]) || !onPage(state.views[state.views.length - 1])
      || !onPage(state.views[state.views.length >> 1])
      || list.children.length < state.views.length)) {
      state.dirty = true;
    }
    const perRow = state.perRow;
    const rowH = state.rowH;
    const totalRows = Math.ceil(total / perRow);
    const rect = list.getBoundingClientRect();
    if (!rect.width && !rect.height) return; // Hidden (another tab of the page).
    const screen = innerHeight;
    const top = -rect.top;          // The window's top, measured from the top of the list.
    const bottom = screen - rect.top;
    let startRow = state.start / perRow;
    let endRow = Math.ceil(state.end / perRow);
    const drawnHeight = Math.max(0, rect.height - state.topPad - state.bottomPad);
    const clampRow = row => Math.max(0, Math.min(totalRows, row));

    // Jumped somewhere nothing is drawn (or the list changed): draw from there.
    const drawnTop = state.topPad, drawnBottom = state.topPad + drawnHeight;
    const overlaps = state.views.length && bottom + screen > drawnTop && top - screen < drawnBottom;
    if (state.dirty || !overlaps) {
      if (state.views.length) measureWindow(view, state);
      // One jump (the scrollbar, the End key): fill the screen before it is
      // shown, instead of a song or two per frame.
      const now = performance.now();
      if (now - (state.rebuiltAt ?? -Infinity) > LANDING_GAP) landing = true;
      state.rebuiltAt = now;
      // Start from the first song on screen, so the songs you can see are drawn
      // first; the margin above is added afterwards. (1.8.0/1.8.1 started a
      // screen above, and when SoundCloud's songs took longer to build than a
      // frame allowed, it kept starting over without ever reaching the screen.)
      const row = clampRow(Math.floor(Math.max(0, top) / state.rowH));
      for (const sub of view.getListItemViews()) removeSong(view, sub);
      for (const stray of [...list.children]) stray.remove();
      state.views = [];
      state.start = state.end = Math.min(row * state.perRow, total);
      state.topPad = (state.start / state.perRow) * state.rowH;
      state.bottomPad = (totalRows - state.start / state.perRow) * state.rowH;
      // Keep the page its full height right away, so the browser never shortens
      // it (and moves you) while songs are being drawn.
      setPads(state);
      state.dirty = false;
      stats.windowRebuilds++;
      startRow = endRow = state.start / state.perRow;
    }

    // Where the screen is, in rows: real heights where songs are drawn,
    // estimated heights in the space above and below.
    const drawnRowH = endRow > startRow && drawnHeight > 0 ? drawnHeight / (endRow - startRow) : rowH;
    const aboveRowH = startRow > 0 && state.topPad > 0 ? state.topPad / startRow : rowH;
    const rowAt = y => {
      if (y < state.topPad) return y / aboveRowH;
      if (y < state.topPad + (endRow - startRow) * drawnRowH) return startRow + (y - state.topPad) / drawnRowH;
      return endRow + (y - state.topPad - (endRow - startRow) * drawnRowH) / rowH;
    };
    const wantFrom = clampRow(Math.floor(rowAt(top - screen * KEEP_SCREENS)));
    const wantTo = clampRow(Math.ceil(rowAt(bottom + screen * KEEP_SCREENS)));
    const dropAbove = Math.floor(rowAt(top - screen * DROP_SCREENS));
    const dropBelow = Math.ceil(rowAt(bottom + screen * DROP_SCREENS));
    const started = performance.now();
    // Spend the larger budget only while visible songs are missing.
    const visibleEnd = Math.min(totalRows, Math.ceil(rowAt(bottom)));
    const visibleStart = Math.max(0, Math.floor(rowAt(top)));
    const budget = () => (Math.ceil(state.end / perRow) < visibleEnd ||
      state.start / perRow > visibleStart) ? (landing ? WINDOW_LANDING : WINDOW_URGENT) : (landing ? 0 : WINDOW_BUDGET);
    const budgetLeft = () => performance.now() - started < budget();
    let more = false;

    // Remove songs far above, keeping everything below exactly in place.
    if (startRow < dropAbove && state.views.length) {
      const rows = Math.min(dropAbove - startRow, endRow - startRow - 1);
      const count = Math.min(rows * perRow, state.views.length - 1);
      if (count > 0) {
        const first = wrapperOf(view, state.views[0]);
        const keep = wrapperOf(view, state.views[count]);
        const removed = first && keep ? keep.getBoundingClientRect().top - first.getBoundingClientRect().top : (count / perRow) * rowH;
        for (const sub of state.views.splice(0, count)) removeSong(view, sub);
        state.start += count;
        state.topPad += Math.max(0, removed);
        setPads(state);
      }
    }
    // Remove songs far below.
    if (endRow > dropBelow && endRow - startRow > 1) {
      const keepRows = Math.max(1, dropBelow - state.start / perRow);
      const newEnd = Math.min(state.end, state.start + keepRows * perRow);
      for (const sub of state.views.splice(newEnd - state.start)) removeSong(view, sub);
      state.end = newEnd;
    }
    // Draw songs coming into view below.
    let failed = false;
    while (!failed && (Math.ceil(state.end / perRow) < wantTo || state.end % perRow) && state.end < ready) {
      if (!budgetLeft()) { more = true; break; }
      const until = Math.min(ready, (Math.floor(state.end / perRow) + 1) * perRow);
      while (state.end < until) {
        const sub = drawSafely(view, models[state.end], false);
        if (!sub) { failed = true; break; }
        state.views.push(sub);
        state.end++;
      }
    }
    // Draw songs coming into view above, keeping what is on screen in place.
    if (state.start / perRow > wantFrom && state.views.length && !more && !failed) {
      const anchorElement = wrapperOf(view, state.views[0]);
      const before = anchorElement?.getBoundingClientRect().top;
      const prepended = [];
      while (!failed && state.start / perRow > wantFrom) {
        if (!budgetLeft()) { more = true; break; }
        const from = Math.max(0, state.start - perRow);
        while (state.start > from) {
          const sub = drawSafely(view, models[state.start - 1], true);
          if (!sub) { failed = true; break; }
          prepended.push(sub);
          state.start--;
        }
      }
      if (prepended.length) state.views = prepended.reverse().concat(state.views);
      const added = anchorElement && prepended.length ? anchorElement.getBoundingClientRect().top - before : 0;
      state.topPad -= added;
      setPads(state);
      if (state.start === 0 || state.topPad < 0) {
        // The estimate above was off: settle it and move the page by the same
        // amount so nothing on screen jumps.
        const correction = state.topPad;
        state.topPad = 0;
        if (correction) window.scrollBy(0, -correction);
      }
    }
    state.bottomPad = (totalRows - Math.ceil(state.end / perRow)) * state.rowH;
    setPads(state);
    // Keep SoundCloud's own count in step with what is drawn.
    view._desiredLength = state.views.length;
    stats.windowDrawn = state.views.length;
    stats.windowTotal = total;
    lookAhead(models, state, top);
    if (!state.outlined && !more && state.views.length > 2) {
      state.outlined = true;
      try { ghostRows(view, state); } catch { /* Only for looks. */ }
    }
    // At the end of what is loaded: ask SoundCloud for more (served from the
    // saved copy when there is one). Lists that cannot say whether they are
    // complete keep asking until a request adds nothing.
    const knowsIfComplete = typeof view.collection.isFullyPopulated === 'function';
    if (ready < total) {
      if (visibleEnd * perRow > ready) { if (held) held.rush = true; rushing.add(view.collection); } // You are there already: the rest at once.
    } else if (state.end >= total && !state.fetching && typeof view.fetchNextPage === 'function' &&
        (knowsIfComplete ? !view.collection.isFullyPopulated() : state.moreAvailable !== false)) {
      state.fetching = true;
      const before = total;
      Promise.resolve(view.fetchNextPage()).catch(() => {}).finally(() => {
        state.fetching = false;
        if (view.collection && view.collection.models.length <= before) state.moreAvailable = false;
        scheduleWindow(view);
      });
    }
    // A song could not be drawn: start over on the next frame from the list as
    // it is then; if it keeps failing, step aside and let SoundCloud draw.
    if (failed) { windowFailed(view); return; }
    state.failures = 0;
    if (more) scheduleWindow(view);
  }
  // A few times a second, windowed lists are checked against their contents,
  // which can be replaced without any signal (e.g. typing fast in the filter).
  // Only a cheap look, with no layout: the full check runs when it finds a change.
  function sameMembers(snapshot, models) {
    if (snapshot.length !== models.length) return false;
    for (let i = 0; i < models.length; i++) if (snapshot[i] !== models[i]) return false;
    return true;
  }
  function windowChanged(view, state) {
    const source = view.collection?.models;
    const list = view._listElement?.[0];
    if (!source || !list) return false;
    // The filter can replace only the middle of the array, without a signal.
    // Check references on this slow path, never in the scroll handler.
    const order = state.likesSort;
    if (order && (!order.result || !sameMembers(order.input, source))) {
      order.result = null;
      state.dirty = true;
      return true;
    }
    const models = order ? order.result : source;
    if (state.dirty || list !== state.list || state.end > models.length || list.children.length < state.views.length) return true;
    if (!state.views.length) return state.end < models.length;
    const onPage = sub => wrapperOf(view, sub)?.parentNode === list;
    const first = state.views[0], last = state.views[state.views.length - 1];
    return !equivalent(view, first, models[state.start]) || !equivalent(view, last, models[state.end - 1])
      || !onPage(first) || !onPage(last);
  }
  setInterval(() => {
    if (document.hidden) return;
    for (const ref of liveViews) {
      const view = ref.deref();
      const state = view && windows.get(view);
      if (!view || view.disposed) { liveViews.delete(ref); continue; }
      if (state && view._listElement?.[0]?.isConnected && windowChanged(view, state)) scheduleWindow(view);
    }
  }, 300);
  addEventListener('resize', () => {
    for (const ref of liveViews) {
      const view = ref.deref();
      const state = view && windows.get(view);
      if (state) { state.remeasure = true; scheduleWindow(view); }
    }
  }, { passive: true });

  let scrollQueued = false;
  function onScroll() {
    if (scrollQueued || !liveViews.size) return;
    scrollQueued = true;
    nextFrame(stamp => { scrollQueued = false; sweep(true, stamp); });
  }
  window.addEventListener('scroll', onScroll, { passive: true, capture: true });
  window.addEventListener('resize', onScroll, { passive: true });

  // ===========================================================================
  // Bridge for the Layout script
  // ===========================================================================

  // The SoundCloud Layout script's list bar (song position, jump to a song,
  // jump to the playing song) needs to know where songs are, which only this
  // script knows once a list is drawn as a window. Lists are found by an
  // element that contains them, so the bar asks about the list it sits on.
  function viewIn(container) {
    let best = null;
    for (const ref of liveViews) {
      const view = ref.deref();
      if (!view || view.disposed) continue;
      const list = view._listElement?.[0];
      if (!list?.isConnected || (container && !container.contains(list))) continue;
      if (view.options?.maxDisplay && view.options.maxDisplay <= PREVIEW_MAX) continue;
      if ((view.collection?.models?.length || 0) > (best?.collection?.models?.length || 0)) best = view;
    }
    return best;
  }
  // The element of the song at an index, if it is drawn.
  function drawnAt(view, index) {
    const state = windows.get(view);
    const list = view._listElement?.[0];
    if (!list) return null;
    const offset = state ? state.start : 0;
    const element = list.children[index - offset];
    if (state && index >= state.end) return null;
    return element || null;
  }
  // The first song whose bottom is below `edge` (a distance from the top of the screen).
  const visibleHints = new WeakMap();
  function firstVisible(view, edge) {
    const list = view._listElement?.[0];
    const children = list?.children;
    if (!children?.length) return 0;
    const offset = windows.get(view)?.start || 0;
    let low = 0, high = children.length - 1;
    const hint = visibleHints.get(view) - offset;
    if (hint >= 0 && hint <= high && high > 3) {
      if (children[hint].getBoundingClientRect().bottom <= edge) {
        low = Math.min(high, hint + 1);
      } else if (hint === 0 || children[hint - 1].getBoundingClientRect().bottom <= edge) {
        return offset + hint;
      } else high = hint - 1;
    }
    while (low < high) {
      const middle = (low + high) >> 1;
      if (children[middle].getBoundingClientRect().bottom <= edge) low = middle + 1; else high = middle;
    }
    visibleHints.set(view, offset + low);
    return offset + low;
  }
  function pathOf(url) {
    try { return new URL(url, 'https://soundcloud.com').pathname.replace(/\/+$/, '').toLowerCase(); } catch { return null; }
  }
  // Only cache normalization. Re-read the current URL on mutable models.
  const normalizedPaths = new WeakMap();
  function modelPath(item) {
    for (let i = 0; i < 3; i++) {
      const target = i === 0 ? item : field(item, i === 1 ? 'track' : 'playlist');
      if (!target || typeof target !== 'object') continue;
      const url = field(target, 'permalink_url');
      if (typeof url !== 'string') continue;
      const cached = normalizedPaths.get(target);
      if (cached?.url === url) return cached.path;
      const path = pathOf(url);
      normalizedPaths.set(target, { url, path });
      return path;
    }
    return null;
  }
  // A list item is either a song (or playlist) or, in Likes, a like that
  // holds one; only a like's own date says when you liked it.
  function describeItem(model) {
    let inner = null;
    for (const key of ['track', 'playlist']) {
      const value = field(model, key);
      if (value && typeof value === 'object') { inner = value; break; }
    }
    const sound = inner || model;
    const liked = inner ? modelTime(model) : null;
    return {
      title: field(sound, 'title') ?? null,
      artist: displayArtist(sound),
      likedAt: Number.isFinite(liked) ? liked : null,
    };
  }
  function displayArtist(sound) {
    return field(field(sound, 'publisher_metadata'), 'artist')?.trim?.() ||
      field(field(sound, 'user'), 'username') || null;
  }

  // Sort a display copy only. SoundCloud's collection order belongs to its
  // queue, filter, and pagination. All of those keep their original models.
  const likeSortKeys = new Set(['liked', 'uploaded', 'plays', 'likes', 'title', 'artist', 'duration']);
  const textOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  let displayRevision = 0;
  const dateValues = new WeakMap();
  function modelTime(target) {
    const raw = field(target, 'created_at');
    if (typeof raw === 'number') return Number.isFinite(raw) ? (raw < 1e12 ? raw * 1000 : raw) : null;
    if (typeof raw !== 'string' || !target || typeof target !== 'object') {
      const time = Date.parse(raw);
      return Number.isFinite(time) ? time : null;
    }
    const cached = dateValues.get(target);
    if (cached?.raw === raw) return cached.value;
    const time = Date.parse(raw), value = Number.isFinite(time) ? time : null;
    dateValues.set(target, { raw, value });
    return value;
  }
  function sortValue(model, key) {
    const track = field(model, 'track');
    const playlist = field(model, 'playlist');
    const sound = track && typeof track === 'object' ? track
      : playlist && typeof playlist === 'object' ? playlist : model;
    if (key === 'title' || key === 'artist') {
      const name = key === 'title' ? field(sound, 'title') : displayArtist(sound);
      return typeof name === 'string' ? name.trim() || null : null;
    }
    if (key === 'liked' || key === 'uploaded') {
      // A bare track's created_at is its upload time, never its like time.
      if (key === 'liked' && sound === model) return null;
      return modelTime(key === 'liked' ? model : sound);
    }
    const raw = key === 'plays' ? field(sound, 'playback_count')
      : key === 'likes' ? field(sound, 'likes_count') ?? field(sound, 'favoritings_count')
      : field(sound, 'full_duration') ?? field(sound, 'duration');
    if (typeof raw !== 'number' && !(typeof raw === 'string' && raw.trim())) return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  function orderedLikes(source, key, descending) {
    // Sort indices, retaining original positions for ties without one
    // temporary object per model or changing SoundCloud's collection.
    const values = source.map(model => sortValue(model, key));
    // Some filtered collections give us only bare tracks in native Likes order.
    if (key === 'liked' && values.every(value => value == null)) {
      return descending ? source.slice() : source.slice().reverse();
    }
    const indices = new Array(source.length);
    for (let i = 0; i < indices.length; i++) indices[i] = i;
    const compareText = textOrder.compare;
    indices.sort((i, j) => {
      const a = values[i], b = values[j];
      if (a == null || b == null) return (a == null) - (b == null) || i - j;
      const cmp = typeof a === 'string' ? compareText(a, b) : a - b;
      return (descending ? -cmp : cmp) || i - j;
    });
    for (let i = 0; i < indices.length; i++) indices[i] = source[indices[i]];
    return indices;
  }
  // While a long list is still being filled in, the rest is already known from
  // the saved copy. For the timeline, the dates and the length of the page those
  // songs count too, as plain data; only drawing one takes the real thing.
  const expectedLists = new WeakMap(); // View -> the last answer.
  function expected(view, source) {
    const collection = view?.collection;
    let songs = held?.songs;
    if (Array.isArray(collection?.sources) && !Object.keys(collection.filters || {}).length) {
      const behind = fillableList(collection)?.models;
      if (behind && behind.length >= (songs?.length || 0)) songs = behind;
    }
    if (!songs || !source.length || source.length >= songs.length) return source;
    const known = expectedLists.get(view), last = source[source.length - 1];
    if (known && known.songs === songs && known.total === songs.length && known.size === source.length && known.last === last && known.first === source[0]) return known.result;
    // Not for another list, nor while the filter shows some of the songs.
    const same = itemId(source[0]) === itemId(songs[0]) && itemId(last) === itemId(songs[source.length - 1]);
    const result = same ? source.concat(songs.slice(source.length)) : source;
    expectedLists.set(view, { songs, total: songs.length, size: source.length, first: source[0], last, result });
    return result;
  }
  // How many of the songs from displayModels can be drawn by now.
  const readySongs = (view, models) => (windows.get(view)?.likesSort ? models.length : Math.min(models.length, view.collection?.models?.length || 0));
  function displayModels(view) {
    const source = view?.collection?.models || [];
    const state = windows.get(view);
    const order = state?.likesSort;
    if (!order) return expected(view, source);
    const last = source.length - 1;
    if (!order.result || order.source !== source || order.input.length !== source.length ||
        order.input[0] !== source[0] || order.input[last] !== source[last]) {
      order.source = source;
      order.input = source.slice();
      order.result = orderedLikes(source, order.key, order.descending);
      order.revision = ++displayRevision;
      state.dirty = true;
      monthCache.delete(view);
    }
    return order.result;
  }
  function setLikesSort(container, key, descending) {
    if (!container?.closest?.('.collection__likesSection') ||
        !likeSortKeys.has(key) || typeof descending !== 'boolean') return false;
    const view = viewIn(container);
    if (!view) return false;
    // Newest likes first is the native list. No custom drawing is needed.
    const native = key === 'liked' && descending;
    const current = windows.get(view)?.likesSort;
    if (native ? !current : current?.key === key && current.descending === descending) return true;
    if (!windows.has(view)) {
      // Short search results can use the very same renderer as long lists.
      if (windowBlocker(view, 1)) return false;
      startWindow(view);
    }
    const state = windows.get(view);
    state.likesSort = native ? null : { key, descending, result: null };
    monthCache.delete(view);
    markWindowDirty(view);
    return true;
  }
  const monthCache = new WeakMap();
  const waitFrames = count => new Promise(resolve => {
    const step = () => (--count <= 0 ? resolve() : nextFrame(step));
    nextFrame(step);
  });
  // Goes to a song in one step: the page is moved and the songs you will see
  // are drawn before the browser shows anything, so there is one cut from the
  // old place to the new one. The song ends up `edge` pixels from the top of
  // the screen or, with `middle`, centered on that height.
  function landOn(view, index, { edge = 0, middle = null } = {}) {
    const list = view._listElement?.[0];
    if (!list?.isConnected) return null;
    const state = windows.get(view);
    const goBy = distance => {
      if (Math.abs(distance) < 1) return false;
      window.scrollBy({ top: distance, behavior: 'instant' });
      return true;
    };
    for (let attempt = 0; state && attempt < 3 && !drawnAt(view, index); attempt++) {
      if (!state.sized) probeSizes(view, state, index);
      const { perRow, rowH } = state;
      const at = middle == null ? edge : middle - rowH / 2;
      goBy(list.getBoundingClientRect().top + Math.floor(index / perRow) * rowH - at);
      drawWindow(view, null, true);
      if (windows.get(view) !== state) break;
      if (attempt) continue;
      // The number per row remembered from before may no longer be right: then once more.
      measureWindow(view, state);
      if (state.perRow !== perRow) { state.dirty = true; drawWindow(view, null, true); }
    }
    const element = drawnAt(view, index);
    if (!element) return null;
    const box = element.getBoundingClientRect();
    // Rows are not all equally tall: line it up exactly, and fill what that uncovers.
    if (goBy(middle == null ? box.top - edge : box.top + box.height / 2 - middle) && state) drawWindow(view, null, true);
    return element;
  }
  // A list just made, of a kind not seen yet: draw songs until a second row
  // starts, and measure those.
  function probeSizes(view, state, index) {
    const known = rowSizes.get(sizeKey(state.list));
    if (known) { state.perRow = known.perRow; state.rowH = known.rowH; state.sized = true; state.dirty = true; return; }
    const models = displayModels(view);
    for (const sub of view.getListItemViews()) removeSong(view, sub);
    state.views = [];
    const ready = readySongs(view, models);
    state.start = Math.max(0, Math.min(index, ready - 26));
    state.end = state.start;
    let first = null;
    while (state.views.length < 26 && state.end < ready) {
      const sub = drawSafely(view, models[state.end], false);
      if (!sub) break;
      state.views.push(sub);
      state.end++;
      const top = wrapperOf(view, sub)?.getBoundingClientRect().top;
      if (first === null) first = top; else if (top - first >= 2) break;
    }
    measureWindow(view, state);
    state.sized = true;
    state.dirty = true;
  }
  // Scroll to the song at `index`, then look again a moment later: songs that
  // are taller than the others can shift it. Your own scrolling or clicking
  // meanwhile ends that.
  async function scrollToIndex(view, index, edge, middle = null) {
    const list = view._listElement?.[0];
    const total = view.collection ? displayModels(view).length : 0;
    if (!list || !total) return null;
    const coming = () => { const models = displayModels(view); return index >= readySongs(view, models) && index < models.length; };
    index = Math.max(0, Math.min(total - 1, Math.floor(index)));
    const started = performance.now();
    for (let attempt = 0; attempt < 12 || (coming() && performance.now() - started < 8000); attempt++) {
      const before = scrollY, element = landOn(view, index, { edge, middle });
      if (element && attempt && Math.abs(scrollY - before) < 2) return element;
      await waitFrames(3);
      if (placeInputAt > started) break;
    }
    return drawnAt(view, index);
  }

  // ---- Switching between grid and list ----
  // SoundCloud throws the list away and makes another one, starting at the
  // top. The Layout script says beforehand where to go; the new list is then
  // begun at that song and drawn before the browser shows it, rather than
  // drawing the top of the list first and moving afterwards.
  let switchPlan = null;
  let lastSwitch = null; // The song the last switch went by, and where it was put.
  // Returns where the new list will start: { index, edge, middle }, or null.
  function expectSwitch(container, { index = -1, middle = null } = {}) {
    switchPlan = null;
    const view = viewIn(container), state = view && windows.get(view);
    if (!state) return null;
    const models = displayModels(view);
    let edge = 0;
    // Not scrolled since the last switch: go by the same song again, so that
    // switching there and back ends exactly where you started (a row of the
    // grid starts with another song than the one you came from).
    const kept = lastSwitch?.view === view ? indexOfItem(view, lastSwitch.id, lastSwitch.index) : -1;
    const keptTop = kept >= 0 ? drawnAt(view, kept)?.getBoundingClientRect().top : null;
    if (keptTop != null && Math.abs(keptTop - lastSwitch.top) < 4) {
      edge = lastSwitch.home;
      middle = null;
      index = kept;
    } else if (index < 0) {
      // No song given: the first one on screen stays where it is.
      const place = placeNow(view);
      if (!place) return null;
      index = place.index;
      edge = place.top;
      middle = null;
    }
    const id = models[index] ? itemId(models[index]) : null;
    if (!id) return null;
    const home = drawnAt(view, index)?.getBoundingClientRect().top ?? edge; // Where it is now, for the way back.
    switchPlan = { from: view, view: null, id, index, edge, middle, home, sort: state.likesSort, until: performance.now() + 2000 };
    return { index, edge, middle };
  }
  // The list SoundCloud is making now is the other view of that one.
  function isSwitch(view) {
    if (!switchPlan) return false;
    if (performance.now() > switchPlan.until) { switchPlan = null; return false; }
    const models = view.collection?.models, options = view.options;
    if (view === switchPlan.from || !Array.isArray(models) || models.length < WINDOW_MIN || !options || windowGaveUp.has(view)
      || options.fullPageList === false || options.inverted || (options.maxDisplay && options.maxDisplay <= PREVIEW_MAX)) return false;
    return models.some(model => itemId(model) === switchPlan.id);
  }
  function finishSwitch() {
    const plan = switchPlan, view = plan?.view;
    if (!view) return;
    const list = view._listElement?.[0];
    if (performance.now() > plan.until || view.disposed) { switchPlan = null; return; }
    if (!list?.isConnected || !list.getBoundingClientRect().width) return; // Not on the page yet.
    switchPlan = null;
    if (!windows.has(view)) { if (!canWindow(view)) return; startWindow(view); }
    const state = windows.get(view);
    if (plan.sort) state.likesSort = plan.sort;
    state.sized = false;
    state.dirty = true;
    const index = indexOfItem(view, plan.id, plan.index);
    const element = index >= 0 ? landOn(view, index, plan) : null;
    lastSwitch = element ? { view, id: plan.id, index, home: plan.home, top: element.getBoundingClientRect().top } : null;
  }
  startStep('bridge for the Layout script', () => {
    Object.defineProperty(window, 'scLikesLongLists', {
      configurable: false,
      value: Object.freeze({
        version: 2,
        setLikesSort,
        // { total, first, complete, windowed, perRow, orderRevision } for the list inside `container`.
        listInfo(container, edge = 0) {
          const view = viewIn(container);
          if (!view) return null;
          const complete = typeof view.collection.isFullyPopulated === 'function' ? view.collection.isFullyPopulated() : null;
          return {
            total: displayModels(view).length, first: firstVisible(view, edge), complete,
            windowed: windows.has(view), perRow: windows.get(view)?.perRow || 1,
            orderRevision: windows.get(view)?.likesSort?.revision || 0,
          };
        },
        // { title, artist, likedAt } of the song at an index (likedAt in ms, or null).
        itemAt(container, index) {
          const model = displayModels(viewIn(container))[index];
          return model ? describeItem(model) : null;
        },
        // The month each song was liked in (year * 12 + month, or -1), for the
        // fast-scroll rail's year markers. Worked out once per list version.
        likedMonths(container) {
          const view = viewIn(container);
          if (!view) return null;
          const models = displayModels(view);
          const cached = monthCache.get(view);
          if (cached && cached.total === models.length && cached.head === models[0] && cached.tail === models[models.length - 1]) return cached.months;
          const months = new Int32Array(models.length);
          const date = new Date(0);
          for (let index = 0; index < models.length; index++) {
            const likedAt = sortValue(models[index], 'liked');
            if (likedAt == null) { months[index] = -1; continue; }
            date.setTime(likedAt);
            months[index] = date.getFullYear() * 12 + date.getMonth();
          }
          monthCache.set(view, { total: models.length, head: models[0], tail: models[models.length - 1], months });
          return months;
        },
        // Index of a song (by its page address) in the list, or -1.
        indexOf(container, url) {
          const view = viewIn(container);
          const wanted = pathOf(url);
          if (!view || !wanted) return -1;
          return displayModels(view).findIndex(model => modelPath(model) === wanted);
        },
        // Scrolls to a song; resolves with its element once drawn (or null).
        // With `middle`, it is centered on that height instead.
        async scrollTo(container, index, edge = 0, middle = null) {
          const view = viewIn(container);
          return view ? scrollToIndex(view, index, edge, middle) : null;
        },
        // The view is about to change between grid and list: where to go in the new one.
        expectSwitch,
        // The page's layout changed (e.g. compact rows): measure songs again.
        relayout() {
          for (const ref of liveViews) {
            const view = ref.deref();
            const state = view && windows.get(view);
            if (state) { state.remeasure = true; state.dirty = true; scheduleWindow(view); }
          }
        },
      }),
    });
  });

  // ===========================================================================
  // Keeping your place when you go back
  // ===========================================================================

  // Going back to a long list sometimes landed far from where you were (even
  // at the very bottom). Whatever moves the page, the fix is the same: while a
  // list is on screen, the song at the top of the screen and where it sits are
  // noted for that page. Going back (or forward) to the page, the place is
  // watched for a few seconds, and if the page ends up somewhere else, that
  // song is put back where it was. It stops as soon as you scroll, click or
  // type, so it never fights you; if the place is already right, it does
  // nothing. With detailed diagnostics on, large jumps of the page are also
  // logged, with what caused them.
  const PLACE_GUARD_MS = 4000;    // How long after going back the place is watched.
  const PLACE_SETTLE_MS = 1200;   // Watching ends once the place has held this long.
  const places = new Map();       // Page path -> { id, top, index }.
  const viewPaths = new WeakMap(); // List view -> the page path it belongs to.
  let placeGuard = null;
  let placeInputAt = -Infinity;
  let lastBackAt = -Infinity;
  const placeStats = { kept: 0, corrected: 0, last: '' };
  const isNavigationInput = event =>
    (event.type === 'pointerdown' && (event.button === 3 || event.button === 4))
    || (event.type === 'keydown' && ((event.altKey && /^Arrow(Left|Right)$/.test(event.key)) || /^Browser(Back|Forward)$/.test(event.key)));
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    window.addEventListener(type, event => {
      // The mouse's back/forward buttons and Alt+arrows are how you go back, not you taking over.
      if (isNavigationInput(event)) return;
      placeInputAt = performance.now();
      // A click that opens another page: note the place right now.
      if (type === 'pointerdown' || type === 'keydown') notePlace();
    }, { capture: true, passive: true });
  }
  const headerBottom = () => Math.max(0, document.querySelector('header.header')?.getBoundingClientRect().bottom || 0);
  // The top of what you can see: below SoundCloud's header and, while it is
  // pinned there, the Layout script's filter bar (songs under it are hidden).
  function visibleTop() {
    let top = headerBottom();
    const bar = document.querySelector('.collection__likesSection .collectionSection__top');
    const box = bar?.getBoundingClientRect();
    if (box?.height && box.top <= top + 2 && box.bottom > top) top = box.bottom;
    return top;
  }
  // The song at the top of the screen in the page's main list.
  function placeNow(view = viewIn(null)) {
    const list = view?._listElement?.[0];
    if (!list?.isConnected || view.disposed) return null;
    const rect = list.getBoundingClientRect();
    const edgeTop = visibleTop();
    if (!rect.height || rect.bottom < edgeTop || rect.top > innerHeight) return null;
    let index = firstVisible(view, edgeTop);
    let element = drawnAt(view, index);
    if (!element) return null;
    // The first song fully in view, not one mostly scrolled off above it
    // (in a grid, the first tile of the first whole row).
    let box = element.getBoundingClientRect();
    if (box.top < edgeTop - 1) {
      let firstStep = 1;
      const columns = windows.get(view)?.perRow;
      if (columns > 2 && columns <= 12) {
        const lastInRow = drawnAt(view, index + columns - 1);
        if (lastInRow && lastInRow.getBoundingClientRect().top < edgeTop - 1) firstStep = columns;
      }
      for (let step = firstStep; step <= 12; step++) {
        const next = drawnAt(view, index + step);
        if (!next) break;
        const area = next.getBoundingClientRect();
        if (area.top >= edgeTop - 1) { index += step; box = area; break; }
      }
    }
    const model = displayModels(view)[index];
    const id = model ? itemId(model) : null;
    if (!id) return null;
    // Only a song actually on screen (after a jump, the drawn songs may all be elsewhere).
    if (box.bottom <= edgeTop || box.top >= innerHeight) return null;
    return { view, index, id, top: box.top };
  }
  function notePlace() {
    if (placeGuard) return;
    const place = placeNow();
    if (!place) return;
    // A list belongs to the page it was first seen on. Once the address has
    // moved on (you opened something), its place is no longer updated.
    if (!viewPaths.has(place.view)) viewPaths.set(place.view, location.pathname);
    if (viewPaths.get(place.view) !== location.pathname) return;
    places.set(location.pathname, { id: place.id, top: place.top, index: place.index });
  }
  let placeQueued = false;
  window.addEventListener('scroll', () => {
    // Only places you scrolled to yourself: not where code moved the page
    // (e.g. SoundCloud going to the top for the page you are opening).
    if (placeQueued || placeGuard || performance.now() - placeInputAt > 1500) return;
    if (lastScrollCall && performance.now() - lastScrollCall.at < 250) return;
    placeQueued = true;
    nextFrame(() => { placeQueued = false; notePlace(); });
  }, { passive: true });
  let lastPlaceEvent = { at: -Infinity, reason: '' };
  function startPlaceGuard(saved, reason) {
    lastPlaceEvent = { at: performance.now(), reason };
    if (!saved) { placeGuard = null; return; }
    placeGuard = { saved, reason, path: location.pathname, started: performance.now(), stableSince: 0, busy: false, index: -1, view: null };
    nextFrame(stepPlaceGuard);
  }
  window.addEventListener('popstate', () => {
    lastBackAt = performance.now();
    startPlaceGuard(places.get(location.pathname), 'going back');
  });
  // (Switching between grid and list: see expectSwitch.)
  function indexOfItem(view, id, hint) {
    const models = displayModels(view);
    if (hint >= 0 && hint < models.length && itemId(models[hint]) === id) return hint;
    return models.findIndex(model => itemId(model) === id);
  }
  function stepPlaceGuard() {
    const guard = placeGuard;
    if (!guard) return;
    const now = performance.now();
    if (location.pathname !== guard.path || placeInputAt > guard.started || now - guard.started > PLACE_GUARD_MS) {
      placeGuard = null;
      return;
    }
    const view = viewIn(null);
    const list = view?._listElement?.[0];
    if (view && list?.isConnected && list.getBoundingClientRect().height && !guard.busy) {
      if (guard.view !== view) { guard.view = view; guard.index = -1; }
      guard.index = indexOfItem(view, guard.saved.id, guard.index >= 0 ? guard.index : guard.saved.index);
      if (guard.index >= 0) {
        const here = placeNow(view);
        // Right when that song is drawn at the same height (in a grid it may not be the first one on screen).
        const box = drawnAt(view, guard.index)?.getBoundingClientRect();
        const right = Boolean(box?.height) && Math.abs(box.top - guard.saved.top) < 40;
        if (right) {
          if (!guard.stableSince) guard.stableSince = now;
          else if (now - guard.stableSince > PLACE_SETTLE_MS) {
            if (!guard.fixed) placeStats.kept++;
            placeGuard = null;
            return;
          }
        } else {
          guard.stableSince = 0;
          guard.busy = true;
          const from = here ? `at song ${here.index + 1}` : 'away from the songs drawn';
          scrollToIndex(view, guard.index, guard.saved.top).then(element => {
            if (!element) return;
            guard.fixed = true;
            placeStats.corrected++;
            placeStats.last = `${new Date().toLocaleTimeString()}: back to song ${guard.index + 1} (the page was ${from}, ${Math.round(performance.now() - guard.started)} ms after ${guard.reason})`;
          }).catch(() => {}).finally(() => { guard.busy = false; });
        }
      }
    }
    nextFrame(stepPlaceGuard);
  }

  // ---- Telling code-made scrolling apart from yours ----
  const scrollJumps = [];
  let lastScrollCall = null;
  let lastScrollY = window.scrollY;
  function callerOf() {
    // Skip this function, noteScrollCall and the wrapper around the scroll call itself.
    const frames = String(new Error().stack || '').split('\n').slice(4, 8);
    return frames.map(line => line.trim().replace(/^at\s+/, '')
      .replace(/\(?(?:https?|chrome-extension|blob):[^\s)]*?([^/\s)?#]+?)(?:\?[^\s):]*)?:(\d+):\d+\)?/, '$1:$2')).join(' < ');
  }
  // When code (not you) last moved the page: keeping your place needs to tell
  // the two apart. What moved it, and from where, is noted only with detailed
  // diagnostics on (reading the call stack on every scroll call is slow).
  function noteScrollCall(describe) {
    lastScrollCall = DEBUG ? { at: performance.now(), how: describe(), by: callerOf() } : { at: performance.now(), how: '', by: '' };
  }
  startStep('noting code-made scrolling', () => {
    for (const name of ['scrollTo', 'scroll', 'scrollBy']) {
      const original = window[name];
      if (typeof original !== 'function') continue;
      window[name] = function (...args) {
        try { noteScrollCall(() => `${name}(${args.map(value => (typeof value === 'object' ? JSON.stringify(value) : Math.round(value))).join(', ')})`); } catch { /* Logging only. */ }
        return Reflect.apply(original, this, args);
      };
    }
    const intoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (...args) {
      try { noteScrollCall(() => `scrollIntoView on ${this.className || this.tagName}`.slice(0, 80)); } catch { /* Logging only. */ }
      return Reflect.apply(intoView, this, args);
    };
    const scrollTopProperty = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop');
    if (scrollTopProperty?.set) {
      Object.defineProperty(Element.prototype, 'scrollTop', {
        ...scrollTopProperty,
        set(value) {
          if (this === document.scrollingElement || this === document.documentElement || this === document.body) {
            try { noteScrollCall(() => `scrollTop = ${Math.round(value)}`); } catch { /* Logging only. */ }
          }
          return scrollTopProperty.set.call(this, value);
        },
      });
    }
  });
  // ---- Logging large jumps of the page (detailed diagnostics only) ----
  if (DEBUG) window.addEventListener('scroll', () => {
    const y = window.scrollY;
    const moved = y - lastScrollY;
    const from = lastScrollY;
    lastScrollY = y;
    if (Math.abs(moved) < innerHeight * 2) return;
    const now = performance.now();
    const call = lastScrollCall && now - lastScrollCall.at < 250 ? lastScrollCall : null;
    const height = document.documentElement.scrollHeight;
    scrollJumps.push({
      time: new Date().toLocaleTimeString(),
      path: maskPath(location.pathname),
      from: Math.round(from), to: Math.round(y), height,
      atBottom: y + innerHeight >= height - 4,
      after: now - lastPlaceEvent.at < 15000 ? `${Math.round(now - lastPlaceEvent.at)} ms after ${lastPlaceEvent.reason}` : null,
      cause: call ? `${call.how} from ${call.by}` : now - placeInputAt < 400 ? 'your scrolling' : 'no script asked (the browser: page height changed, scroll restored, or the scrollbar dragged)',
    });
    while (scrollJumps.length > 6) scrollJumps.shift();
  }, { passive: true, capture: true });
  // ---- What each list on the page is made of (for the diagnostics) ----
  function shortURL(value) {
    if (typeof value !== 'string') return value === undefined ? 'none' : typeof value;
    try { const url = new URL(value, location.origin); return `${url.hostname === location.hostname ? '' : url.hostname}${url.pathname}${url.search ? `?${[...url.searchParams.keys()].filter(key => !['client_id', 'app_version', 'app_locale'].includes(key)).join('&')}` : ''}`; }
    catch { return String(value).slice(0, 60); }
  }
  function describeValue(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return `array(${value.length})`;
    if (Array.isArray(value?.models)) return `list(${value.models.length})`;
    if (typeof value === 'function') return 'fn';
    if (typeof value === 'object') return 'object';
    return String(value).slice(0, 40);
  }
  function methodNames(object, pattern) {
    const names = new Set();
    for (let proto = Object.getPrototypeOf(object), depth = 0; proto && proto !== Object.prototype && depth < 6; proto = Object.getPrototypeOf(proto), depth++) {
      for (const name of Object.getOwnPropertyNames(proto)) {
        try { if (pattern.test(name) && typeof Object.getOwnPropertyDescriptor(proto, name)?.value === 'function') names.add(name); } catch { /* Skip. */ }
      }
    }
    return [...names];
  }
  function describeList(view) {
    const collection = view.collection;
    const element = view._listElement?.[0];
    const holder = element?.closest?.('section[class], aside, .sidebarModule, [class*="sidebar"], [class*="Section"]');
    const where = holder ? String(holder.className).split(/\s+/).slice(0, 2).join('.') : element?.isConnected ? 'page' : 'not on the page';
    let url;
    try { url = typeof collection?.url === 'function' ? collection.url() : collection?.url; } catch (error) { url = `error ${error?.message}`; }
    let complete;
    try { complete = typeof collection?.isFullyPopulated === 'function' ? collection.isFullyPopulated() : 'unknown'; } catch { complete = 'error'; }
    const options = view.options ? Object.keys(view.options).slice(0, 24).map(key => `${key}=${describeValue(view.options[key])}`).join(', ') : 'none';
    const own = collection ? Object.keys(collection).slice(0, 30).map(key => `${key}:${describeValue(collection[key])}`).join(', ') : 'none';
    const methods = collection ? methodNames(collection, /fetch|next|page|populat|more|load|source|parent|url|sync|limit/i).slice(0, 30).join(',') : '';
    return `${where}: ${collection?.models?.length ?? '?'} songs, ${element?.children?.length ?? '?'} drawn (desired ${view._desiredLength ?? '-'}), address ${shortURL(url)}, complete ${complete}, `
      + `window ${windows.has(view) ? 'yes' : windowBlocker(view) || 'eligible'}, view methods [${methodNames(view, /fetch|next|page|more|load/i).slice(0, 12).join(',')}]; `
      + `options {${options}}; list fields {${own}}; list methods [${methods}]`;
  }
  function listsDiagnostics() {
    const lines = [];
    const tracked = new Set();
    for (const ref of liveViews) {
      const view = ref.deref();
      const element = view?._listElement?.[0];
      if (!view || view.disposed || !element?.isConnected) continue;
      tracked.add(element);
      lines.push(`list ${lines.length + 1}: ${describeList(view)}`);
    }
    // Lists on the page that this script never saw (a kind of list it does not know).
    for (const element of document.querySelectorAll('.lazyLoadingList__list')) {
      if (tracked.has(element)) continue;
      const holder = element.closest('section[class], aside, .sidebarModule');
      lines.push(`untracked list in ${holder ? String(holder.className).split(/\s+/).slice(0, 2).join('.') : 'page'}: ${element.children.length} drawn`);
    }
    return lines.length ? lines : ['lists on this page: none'];
  }
  function placeDiagnostics() {
    return [
      `keeping your place when going back: kept ${placeStats.kept}, corrected ${placeStats.corrected}${placeStats.last ? ` (last ${placeStats.last})` : ''}; places noted for ${places.size} page(s)`,
      `big scroll jumps: ${!DEBUG ? 'not logged (detailed diagnostics are off)' : scrollJumps.map(jump => `${jump.time} ${jump.path} ${jump.from}→${jump.to} of ${jump.height}${jump.atBottom ? ' (bottom)' : ''}${jump.after ? `, ${jump.after}` : ''}: ${jump.cause}`).join(' | ') || 'none'}`,
    ];
  }

  function patchListView(View) {
    const prototype = View?.prototype;
    if (!prototype || patched.has(prototype) || typeof prototype.getInitialDesiredLength !== 'function') return;
    patched.add(prototype);
    // A list SoundCloud made before this script could set up (a late start)
    // registers the first time it checks its scroll position.
    for (const name of ['checkScrollPosition', 'checkScrollPositionDebounced']) {
      const check = prototype[name];
      if (typeof check !== 'function') continue;
      prototype[name] = function (...args) {
        if (!trackedViews.has(this)) { try { trackView(this); scheduleSweep(); } catch { /* Keep SoundCloud's behaviour. */ } }
        return Reflect.apply(check, this, args);
      };
    }
    const initialLength = prototype.getInitialDesiredLength;
    prototype.getInitialDesiredLength = function (...args) {
      const base = Reflect.apply(initialLength, this, args);
      let count = 0;
      try { trackView(this); count = targetLength(this); } catch { /* Keep SoundCloud's length. */ }
      for (const delay of [0, 60]) setTimeout(() => { try { keepLikesComplete(); } catch { /* Looked at again soon. */ } }, delay);
      // The other view of the list you are in: its songs are drawn where you are (see finishSwitch).
      try {
        if (isSwitch(this)) {
          switchPlan.view = this;
          applied.set(this, 1);
          nextFrame(() => { try { finishSwitch(); expandView(this); } catch {} });
          return 1;
        }
      } catch { /* Drawn from the top, as usual. */ }
      // Start with a screenful; the rest is drawn over the next frames.
      const first = Math.max(base, Math.min(count, RENDER_FIRST));
      if (first > base) applied.set(this, first);
      if (count > first) nextFrame(() => { try { expandView(this); } catch {} });
      return first;
    };
    const afterFetch = prototype.afterFetch;
    if (typeof afterFetch === 'function') {
      prototype.afterFetch = function (...args) {
        const result = Reflect.apply(afterFetch, this, args);
        // Expand after SoundCloud's own handling, so its bookkeeping cannot
        // shrink the list back to a single page.
        try { trackView(this); expandView(this); } catch { /* Keep SoundCloud's rendering. */ }
        if (result && typeof result.then === 'function') {
          result.then(() => { try { expandView(this); } catch {} }, () => {});
        }
        return result;
      };
    }
    // In a windowed list, the window decides which songs exist on the page.
    // SoundCloud's own "show N songs", "song added" and "song removed"
    // handling would put songs in the wrong place, so for those lists they
    // only tell the window to redraw.
    for (const name of ['setDisplayedItems', 'onAdd', 'onRemove']) {
      const original = prototype[name];
      if (typeof original !== 'function') continue;
      prototype[name] = function (...args) {
        if (!windows.has(this)) return Reflect.apply(original, this, args);
        if (name === 'onAdd') windowAdded(this, args[0], args[1]);
        else if (name === 'onRemove') markWindowDirty(this);
        // SoundCloud asking to show a number of songs (e.g. after the filter
        // changed): the window checks the list and redraws if it changed.
        else scheduleWindow(this);
        return undefined;
      };
    }
    listViewActive = true;
    scheduleSweep();
    return true;
  }

  // ===========================================================================
  // Serving saved lists
  // ===========================================================================

  let liveBackbone = null;
  function patchBackbone(Backbone) {
    if (!Backbone || patched.has(Backbone) || typeof Backbone.sync !== 'function' || !deferred || !config) return;
    patched.add(Backbone);
    liveBackbone = Backbone;
    const original = Backbone.sync;
    Backbone.sync = function (method, model, options = {}) {
      options = options || {};
      const owner = account();
      queueMicrotask(checkSongPage);
      let value;
      try { value = options.url || (typeof model.url === 'function' ? model.url() : model.url); }
      catch { return Reflect.apply(original, this, arguments); }
      if (method !== 'read' || storageFailed || !owner || !listURL(value) || options.headers || options.beforeSend || options.xhr || options.jqAjax) {
        return Reflect.apply(original, this, arguments);
      }
      const self = this;
      const result = deferred.defer();
      const promise = result.promise();
      let aborted = false, started = false, native;
      promise.abort = () => {
        if (result.state() !== 'pending') return promise;
        aborted = true;
        if (started) native?.abort?.();
        options.error?.(promise, 'abort', 'abort');
        result.reject(promise, 'abort', 'abort');
        options.complete?.(promise, 'abort');
        return promise;
      };
      const key = `${owner}|backbone|${cleanURL(value)}`;
      noteRequest(null, value);
      (async () => {
        let cached, body = heldRest(owner, value) ?? undefined;
        if (body) cached = null;
        else if (alreadyDelivered(value)) body = { collection: [], next_href: null };
        else {
          try {
            cached = await lookup(key);
            // A page saved another way (e.g. while saving your full Likes) also counts.
            if (cached && !cached.entry) cached = { ...cached, entry: await savedPageFor(owner, value) };
            if (cached?.entry && !servable(null, value, cached.entry)) cached = { ...cached, entry: null };
          } catch { storageError(); }
        }
        if (aborted) return;
        if (body === undefined && !cached?.entry && account() === owner) {
          try { body = (await restOfSavedLikes(owner, value)) ?? undefined; } catch { /* Ask SoundCloud. */ }
          if (aborted) return;
        }
        if (body === undefined && cached?.entry && account() === owner) {
          try {
            const page1 = restore(cached.entry.body);
            body = page1;
            if (!isLikesFirstPage(value) && !ownLikesRequest(null, value)) {
              revalidate(cached.entry.key || key, cached.entry, cached.generation, value, () => apiJSON(value, { direct: true }));
            }
            const expansion = expandCached(page1, owner, value).catch(() => page1);
            const finish = isLikesFirstPage(value)
              ? startLikesCheck({ key: cached.entry.key || key, page1, stitched: expansion, clears: cached.clears, first: async () => (await earlyAnswer(owner, value)) ?? likesPage(value), next: likesPage })
              : null;
            body = await expansion;
            if (finish) body = await finish(body);
          } catch { /* Fetch corrupt entries again. */ }
        }
        if (aborted) return;
        if (body !== undefined && account() === owner) {
          body = withoutInternal(body);
          expandedModels.add(model);
          rememberServed(body);
          rememberOrder(body);
          noteLikesList(owner, value, body, model);
          noteEarly(owner, value);
          body = openingPart(owner, value, body);
          stats.hits++;
          Object.assign(promise, { status: 200, statusText: 'OK', readyState: 4, responseJSON: body });
          options.success?.(body, 'success', promise);
          result.resolve(body, 'success', promise);
          options.complete?.(promise, 'success');
          scheduleSweep();
          return;
        }
        stats.misses++;
        started = true;
        const networkOptions = { ...options };
        for (const callback of ['success', 'error', 'complete']) {
          networkOptions[callback] = function (...args) {
            if (!aborted && options[callback]) return Reflect.apply(options[callback], this, args);
          };
        }
        native = Reflect.apply(original, self, [method, model, networkOptions]);
        native.done((...args) => {
          if (aborted) return;
          if (cached && account() === owner && args[0] && (!native.status || native.status === 200)) {
            void save(key, serialize(args[0]), cached.generation, value).catch(storageError);
          }
          capturePlayback(args[0]);
          if (account() === owner) noteLikesList(owner, value, args[0], model);
          result.resolve(...args);
        }).fail((...args) => {
          if (aborted) return;
          result.reject(...args);
        });
      })().catch(error => result.reject(error));
      return promise;
    };
    return true;
  }

  function patchAPI(api) {
    if (!api || patched.has(api) || !deferred || !config) return;
    patched.add(api);
    if (typeof api.callEndpointByUrl === 'function') rawByUrl = api.callEndpointByUrl;
    for (const method of ['callEndpoint', 'callEndpointByUrl']) {
      const original = api[method];
      if (typeof original !== 'function') continue;
      api[method] = function (...args) {
        const name = args[0];
        const owner = account();
        const byURL = method === 'callEndpointByUrl';
        const headers = args[byURL ? 2 : 3];
        const data = args[byURL ? 3 : 4];
        const extras = args[byURL ? 4 : 5];
        queueMicrotask(checkSongPage);
        if (storageFailed || !owner || !eligible(name) || extras?.abort || data || (headers && Object.keys(headers).length)) {
          return Reflect.apply(original, this, args);
        }
        const self = this;
        const result = deferred.defer();
        // Return SoundCloud's own Deferred type so .done/.fail callers keep working.
        (async () => {
          let cached, key, url;
          try {
            key = cacheKey(method, args, owner);
            try { url = byURL ? args[1] : api.getUrlForEndpoint?.(name, args[1], args[2]); } catch { /* Save without a page URL. */ }
            noteRequest(name, url);
            const rest = LISTS.has(name) && url ? heldRest(owner, url) : null;
            if (rest) { stats.hits++; rememberServed(rest); scheduleSweep(); return { body: rest, status: 200, headers: {} }; }
            if (LISTS.has(name) && url && alreadyDelivered(url)) return { body: { collection: [], next_href: null }, status: 200, headers: {} };
            cached = await lookup(key);
            // A page saved another way (e.g. while saving your full Likes) also counts.
            if (!cached.entry && LISTS.has(name) && url) cached = { ...cached, entry: await savedPageFor(owner, url) };
            if (cached.entry && !servable(name, url, cached.entry)) cached = { ...cached, entry: null };
          } catch { storageError(); return await Reflect.apply(original, self, args); }
          if (!cached.entry && LISTS.has(name) && url && account() === owner) {
            try {
              const rest = await restOfSavedLikes(owner, url);
              if (rest) {
                stats.hits++;
                rememberServed(rest);
                scheduleSweep();
                return { body: rest, status: 200, headers: {} };
              }
            } catch { /* Ask SoundCloud. */ }
          }
          if (cached.entry && account() === owner) {
            try {
              const page1 = restore(cached.entry.body);
              let body = page1;
              if (LISTS.has(name)) {
                if (!isLikesFirstPage(url, name, byURL) && !ownLikesRequest(name, url)) {
                  revalidate(cached.entry.key || key, cached.entry, cached.generation, url,
                    async () => responseBody(await Reflect.apply(original, self, args)));
                }
                const expansion = expandCached(page1, owner, url).catch(() => page1);
                const finish = isLikesFirstPage(url, name, byURL)
                  ? startLikesCheck({
                    key: cached.entry.key || key, page1, stitched: expansion, clears: cached.clears,
                    first: async () => (await earlyAnswer(owner, url)) ?? responseBody(await Reflect.apply(original, self, args)),
                    next: nextURL => livePage(name, nextURL),
                  })
                  : null;
                body = await expansion;
                if (finish) body = await finish(body);
              }
              body = withoutInternal(body);
              stats.hits++;
              rememberServed(body);
              if (LISTS.has(name)) {
                rememberOrder(body);
                if (url) { noteLikesList(owner, url, body, null); noteEarly(owner, url); body = openingPart(owner, url, body); }
                // Song batches fetched while playing do not change any list on screen.
                scheduleSweep();
              }
              return { body, status: 200, headers: {} };
            } catch { /* A damaged record falls back to a real request. */ }
          }
          stats.misses++;
          const response = await Reflect.apply(original, self, args);
          if (response?.status === 200 && response.body && account() === owner) {
            void save(key, serialize(response.body), cached.generation, url).catch(storageError);
          }
          if (response?.status === 200) {
            capturePlayback(response.body);
            if (url && account() === owner) noteLikesList(owner, url, response.body, null);
          }
          return response;
        })().then(value => result.resolve(value), error => result.reject(error));
        return result.promise();
      };
    }
    liveAPI = api;
    apiActive = true;
    queueMicrotask(checkSongPage);
    return true;
  }

  // ---- Filtering by the artist SoundCloud shows ----
  // SoundCloud shows a song's artist as its credited artist (publisher_metadata.artist,
  // e.g. "Ecco2k") when it has one, and the uploader's name otherwise. Its list
  // filters (the Filter box on your Likes, your listening history, ...) only
  // search the uploader's name, so a song uploaded by "cutekitty123" was not
  // found by typing "ecco2k". All of those filters are built by one function
  // of SoundCloud's (makeFilterGenerator); wherever a filter searches an
  // uploader's name, it now also searches that song's credited artist.
  function withArtistFields(fields) {
    if (!Array.isArray(fields)) return fields;
    const extra = [];
    for (const name of fields) {
      const match = typeof name === 'string' ? name.match(/^((?:[\w$]+\.)*)user\.username$/) : null;
      if (!match) continue;
      const artist = `${match[1]}publisher_metadata.artist`;
      if (!fields.includes(artist) && !extra.includes(artist)) extra.push(artist);
    }
    return extra.length ? [...fields, ...extra] : fields;
  }
  function patchFilters(exports) {
    const original = exports?.makeFilterGenerator;
    if (typeof original !== 'function' || patched.has(exports)) return;
    patched.add(exports);
    exports.makeFilterGenerator = function (fields, ...rest) {
      let widened = fields;
      try {
        if (typeof fields === 'function') {
          // Lists whose fields depend on the item (e.g. playlists): widen each answer.
          widened = function (...args) { return withArtistFields(Reflect.apply(fields, this, args)); };
        } else {
          widened = withArtistFields(fields);
          if (widened !== fields) stats.filterLists++;
        }
      } catch { widened = fields; }
      return Reflect.apply(original, this, [widened, ...rest]);
    };
    stats.filterArtist = true;
    return true;
  }

  function patchTrack(Model) {
    const prototype = Model?.prototype;
    if (!prototype || patched.has(prototype) || typeof prototype.getOrFetch !== 'function') return;
    const original = prototype.getOrFetch;
    prototype.getOrFetch = function (attrs) {
      if (Array.isArray(attrs) && attrs.some(key => key === 'media' || key === 'track_authorization')) {
        try {
          publishWaveform(this);
          planAhead(this);
          onSongStart(this);
        } catch { /* Preparation is optional. */ }
        if (!this.attrExists(attrs)) {
          // Saved metadata intentionally lacks media and authorization. Reuse
          // fresh details SoundCloud sent during this visit, if any.
          const id = this.id ?? field(this, 'id');
          const useFresh = () => {
            const fields = freshFields(id);
            if (!fields) return false;
            try { this.set(fields); } catch { /* Fall back to a request. */ }
            return this.attrExists(attrs);
          };
          // Otherwise force an uncached single-track request; do not send it
          // back through the metadata batch cache.
          const fetchOwn = () => {
            stats.extraFetches++;
            return this.fetch({ batch: false }).then(() => {
              capturePlayback(this.attributes || null);
              return Reflect.apply(original, this, [attrs]);
            });
          };
          if (useFresh()) {
            stats.instantStarts++;
            return Reflect.apply(original, this, [attrs]);
          }
          const pending = id != null ? pendingFields.get(String(id)) : null;
          if (pending && deferred) {
            // Its details are already being fetched (it was on screen or next
            // up): wait for that instead of asking SoundCloud a second time.
            const result = deferred.defer();
            Promise.race([pending, wait(2000)])
              .then(() => {
                if (!useFresh()) return fetchOwn();
                stats.instantStarts++;
                return Reflect.apply(original, this, [attrs]);
              })
              .then(value => result.resolve(value), error => result.reject(error));
            return result.promise();
          }
          return fetchOwn();
        }
      }
      return Reflect.apply(original, this, arguments);
    };
    patched.add(prototype);
    playbackSafe = true;
    return true;
  }

  // ===========================================================================
  // Shuffling all of your Likes
  // ===========================================================================

  // SoundCloud shuffles only the songs its list has loaded. Saving the rest of
  // your Likes in the background makes the opened list - and so the play queue
  // and shuffle - cover all of them.

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  function noteError(where, error) {
    let message = String(error?.message || error).slice(0, 160);
    // Name the functions the error came from (first few, file names shortened).
    const frames = String(error?.stack || '').split('\n').slice(1, 4)
      .map(line => line.trim().replace(/^at\s+/, '').replace(/\(?(?:https?|chrome-extension|blob):[^\s)]*?([^/\s)?#]+?)(?:\?[^\s):]*)?:(\d+):\d+\)?/, '$1:$2'))
      .filter(Boolean);
    if (frames.length) message += ` (in ${frames.join(' < ').slice(0, 220)})`;
    recentErrors.push({ where, message, at: new Date().toLocaleTimeString() });
    while (recentErrors.length > 10) recentErrors.shift();
  }
  // Remember which of SoundCloud's endpoint names loads your Likes, and the
  // client ID its requests use, so the script can ask the same way.
  function noteRequest(name, url) {
    if (typeof url !== 'string') return;
    try {
      const parsed = new URL(url, location.origin);
      const clientId = parsed.searchParams.get('client_id');
      if (clientId) seenClientId = clientId;
      const kind = parsed.pathname.match(/^\/users\/[^/]+\/(likes|track_likes)\/?$/)?.[1];
      if (kind && name && listURL(parsed.href)) likesEndpoints.set(kind, name);
    } catch { /* Not a URL. */ }
  }
  async function likesPage(url) {
    const kind = new URL(url).pathname.match(/\/(likes|track_likes)\/?$/)?.[1];
    const name = kind && likesEndpoints.get(kind);
    if (name && rawByUrl && liveAPI) return responseBody(await Reflect.apply(rawByUrl, liveAPI, [name, url]));
    return apiJSON(url);
  }
  // One identity per list, whichever page of it a URL points to.
  function listIdentity(value) {
    try {
      const url = new URL(value, location.origin);
      url.searchParams.delete('offset');
      url.searchParams.delete('cursor');
      return pageId(url.href);
    } catch { return null; }
  }
  function isOwnLikes(value) {
    const me = account();
    if (!me) return false;
    try {
      const { pathname } = new URL(value, location.origin);
      const match = pathname.match(/^\/users\/(?:soundcloud:users:)?([^/]+)\/(?:likes|track_likes)\/?$/);
      return Boolean(match && match[1] === me && listURL(value));
    } catch { return false; }
  }
  // Your saved full Likes, joined from the saved pages, for a Likes address
  // (/likes or /track_likes). null if there is no saved copy.
  async function savedLikesList(owner, url) {
    const asked = new URL(url, location.origin);
    const paths = [asked.pathname];
    // A tracks-only list (/track_likes) can be completed from your saved full
    // Likes (/likes) minus the playlists in it, but only once that copy is
    // complete: its "next page" would bring playlists back in. The other way
    // round would silently drop your liked playlists, so it is never done.
    if (/\/track_likes\/?$/.test(asked.pathname)) paths.push(asked.pathname.replace(/\/track_likes(\/?)$/, '/likes$1'));
    for (const path of paths) {
      for (const offset of [null, '0']) {
        const candidate = new URL(asked.href);
        candidate.pathname = path;
        candidate.searchParams.delete('cursor');
        if (offset) candidate.searchParams.set('offset', offset); else candidate.searchParams.delete('offset');
        const entry = await savedPageFor(owner, candidate.href);
        if (!entry) continue;
        const full = await expandCached(restore(entry.body), owner, candidate.href);
        if (!Array.isArray(full?.collection)) return null;
        if (path === asked.pathname) return full;
        if (full.next_href) break; // Incomplete: not used for a tracks-only list.
        return { ...full, collection: full.collection.filter(item => itemId(item)?.startsWith('track:')) };
      }
    }
    return null;
  }
  // The songs after `lastId` in your saved full Likes, for a top-up request
  // that no saved page matches (see topUpLikes). null if not applicable.
  async function restOfSavedLikes(owner, url) {
    const end = topUpEnds.get(owner);
    if (!end || Date.now() - end.at > 60000 || !isOwnLikes(url)) return null;
    const asked = new URL(url, location.origin);
    // Only a later page (the first page is the newest likes, e.g. the new-likes check).
    const position = asked.searchParams.get('offset') || asked.searchParams.get('cursor');
    if (!position || position === '0') return null;
    topUpEnds.delete(owner); // One answer per top-up.
    const full = await savedLikesList(owner, url);
    if (!full) { stats.topUpSkip = 'no saved first page of your Likes to complete the list from'; return null; }
    const items = full.collection;
    const at = items.findIndex(item => itemId(item) === end.lastId);
    if (at < 0) { stats.topUpSkip = 'the songs SoundCloud showed are not in the saved Likes (it will be brought up to date next time Likes opens)'; return null; }
    const rest = items.slice(at + 1);
    // Nothing saved after it: let the request go on as usual rather than
    // answering with an empty page that points back at the same place.
    if (!rest.length && full.next_href) return null;
    stats.topUpsByPosition++;
    return { collection: rest, next_href: full.next_href ?? null };
  }
  // Your own Likes, at any page. They are kept fresh by the new-likes check
  // rather than by age.
  function ownLikesRequest(name, url) {
    if (url) return isOwnLikes(url);
    return name === 'userLikes' || name === 'userTrackLikes';
  }
  // A saved list other than your Likes is shown at once; if it was saved over
  // REVALIDATE_MS ago, SoundCloud is asked for it again in the background, so
  // the next visit shows any changes (an artist's new album, songs added to
  // someone's playlist).
  const revalidating = new Set();
  function revalidate(key, entry, generation, url, fetchFresh) {
    if (!entry || revalidating.has(key) || Date.now() - (entry.saved || 0) < REVALIDATE_MS) return;
    revalidating.add(key);
    background(() => {
      const owner = account();
      (async () => {
        const body = await fetchFresh();
        if (!body || typeof body !== 'object' || account() !== owner) return;
        capturePlayback(body);
        await save(key, serialize(body), generation, url);
        stats.revalidated++;
      })().catch(error => noteError('refreshing a saved list', error)).finally(() => revalidating.delete(key));
    });
  }
  // Your own playlists change as you edit them (and the "Add to playlist"
  // window lists them), so they always come from SoundCloud: the lists of
  // your playlists, and playlists you made. They are small. Everything else
  // (your Likes, other people's playlists) is served from the saved copy.
  function servable(name, url, entry) {
    const me = account();
    if (!me || !entry) return true;
    // Anything but your own Likes is not used once it is MAX_AGE_MS old.
    if (!ownLikesRequest(name, url) && Date.now() - (entry.saved || 0) > MAX_AGE_MS) return false;
    if (['userPlaylists', 'userPlaylistsWithoutAlbums', 'userAlbums'].includes(name)) {
      try { if (!url || new URL(url, location.origin).pathname.includes(`/${me}/`)) return false; } catch { return false; }
    }
    let path = '';
    try { path = url ? new URL(url, location.origin).pathname : ''; } catch { /* No address. */ }
    if (new RegExp(`^/users/(?:soundcloud:users:)?${me}/(?:playlists|playlists_without_albums|albums)/?$`).test(path)) return false;
    if (name === 'playlist' || /^\/playlists\/[^/]+\/?$/.test(path)) {
      const body = typeof entry.body === 'string' ? entry.body : '';
      // Made by you (the playlist's own user_id is yours; a song of yours in someone else's playlist only costs a fresh load).
      if (new RegExp(`"user_id":${me}[,}]`).test(body)) return false;
    }
    return true;
  }
  // Something you changed (a playlist edited, created or deleted): its saved
  // copies and the saved lists of your playlists are dropped.
  function noteWrite(method, url) {
    if (!method || /^(GET|HEAD|OPTIONS)$/i.test(method) || typeof url !== 'string' || !url.includes('api-v2.soundcloud.com')) return;
    let path;
    try { path = new URL(url).pathname; } catch { return; }
    if (!/\/playlists\b/.test(path)) return;
    const id = path.match(/\/playlists\/(?:soundcloud:playlists:)?(\d+)/)?.[1];
    playlistsMemo = null;
    const PLAYLIST_LISTS = ['playlist', 'userPlaylists', 'userPlaylistsWithoutAlbums', 'userAlbums'];
    void forgetSaved((key, row, owner) => {
      if (key.includes('|trackBatch|')) return false;
      // Matched by the page a row holds, whether it was saved under an address or under an endpoint name.
      const source = row?.url || rowURL(key, owner);
      let rowPath = null;
      try { rowPath = source ? new URL(source).pathname : null; } catch { /* No address. */ }
      if (rowPath) {
        if (/^\/users\/[^/]+\/(?:playlists|playlists_without_albums|albums)\/?$/.test(rowPath)) return true;
        const rowId = rowPath.match(/^\/playlists\/(?:soundcloud:playlists:)?(\d+)/)?.[1];
        return Boolean(rowId && (!id || rowId === id));
      }
      const name = key.slice(owner.length + 1).split('|')[0];
      return PLAYLIST_LISTS.includes(name) && (!id || name !== 'playlist' || key.includes(id));
    });
  }
  async function forgetSaved(matches) {
    const owner = account();
    if (!owner) return;
    try {
      await transaction('readwrite', async (entries, control) => {
        const meta = await requestResult(control.get('meta')) || initial();
        await new Promise((resolve, reject) => {
          const cursor = entries.openCursor(IDBKeyRange.bound(`${owner}|`, `${owner}|\uffff`));
          cursor.onerror = () => reject(cursor.error);
          cursor.onsuccess = () => {
            const item = cursor.result;
            if (!item) { resolve(); return; }
            if (matches(item.key, item.value, owner)) {
              meta.bytes = Math.max(0, meta.bytes - (item.value?.bytes || 0));
              meta.count = Math.max(0, meta.count - 1);
              item.delete();
              stats.forgotten++;
            }
            item.continue();
          };
        });
        control.put(meta, 'meta');
      });
      pageIndexes.delete(owner);
      deepIndexed.delete(owner);
    } catch (error) { noteError('forgetting edited playlists', error); }
  }
  // A saved page found by its identity, whatever key it was saved under.
  async function savedPageFor(owner, url) {
    if (!listURL(url)) return null;
    const id = pageId(url);
    const key = id ? (await pageIndex(owner)).get(id) : null;
    return key ? transaction('readonly', entries => requestResult(entries.get(key))) : null;
  }
  // After the rest of a list was handed to SoundCloud, a second request for the
  // same page would add every song twice. Answer it with "no more songs".
  function alreadyDelivered(url) {
    const list = likesLists.get(listIdentity(url));
    return Boolean(list?.delivered.has(pageId(url)));
  }
  // Called whenever the first page of a list is handed to SoundCloud.
  function noteLikesList(owner, url, body, collection) {
    if (!isLikesFirstPage(url) || !isOwnLikes(url) || !Array.isArray(body?.collection)) return;
    const id = listIdentity(url);
    let list = likesLists.get(id);
    if (!list) {
      list = { owner, collections: new Set(), delivered: new Set(), catalog: { state: 'idle', saved: 0 } };
      likesLists.set(id, list);
    }
    list.owner = owner;
    list.next = typeof body.next_href === 'string' && listURL(body.next_href) ? body.next_href : null;
    list.count = body.collection.length;
    list.lastId = body.collection.length ? itemId(body.collection[body.collection.length - 1]) : null;
    list.delivered.clear();
    for (const item of body.collection.slice(0, 3)) { const head = itemId(item); if (head) likesHeads.add(head); }
    if (collection && typeof WeakRef === 'function') list.collections.add(new WeakRef(collection));
    if (!list.next) {
      if (list.catalog.state !== 'saving') list.catalog = { state: 'complete', saved: list.count };
      return;
    }
    if (list.catalog.state !== 'saving' && list.catalog.state !== 'waiting') {
      list.catalog = { state: 'waiting', saved: list.count };
      setTimeout(() => startCatalog(id), CATALOG_DELAY);
    }
  }
  function startCatalog(id) {
    const list = likesLists.get(id);
    if (!list || list.catalog.state === 'saving') return;
    if (!list.next) { list.catalog = { state: 'complete', saved: list.count }; return; }
    list.catalog = { state: 'saving', saved: list.count };
    void saveCatalog(list).then(() => afterCatalog(id));
  }
  // Save the rest of the list, 200 songs per request, from where the opened list stops.
  async function saveCatalog(list) {
    const job = list.catalog;
    const { owner } = list;
    let next = list.next;
    let limit = CATALOG_PAGE;
    try {
      const { clears } = await lookup('__catalog__');
      while (next && job.saved < CATALOG_MAX) {
        if (account() !== owner || storageFailed) throw new Error('signed out or storage unavailable');
        // Pages saved by an earlier, interrupted run are not requested again.
        let page = null;
        const savedRow = await savedPageFor(owner, next);
        if (savedRow) { try { page = restore(savedRow.body); } catch { page = null; } }
        if (!Array.isArray(page?.collection)) {
          // Background work: wait for a quiet moment before each page.
          await new Promise(resolve => whenIdle(resolve, 3000));
          const url = new URL(next);
          url.searchParams.set('limit', String(limit));
          try {
            page = await likesPage(url.href);
          } catch (error) {
            // If SoundCloud refuses large pages, use smaller ones.
            if (limit > 50 && /\((?:400|413|422)\)/.test(String(error?.message))) { limit = 50; continue; }
            throw error;
          }
          if (!Array.isArray(page?.collection)) throw new Error('unexpected response');
          const meta = await lookup('__catalog__');
          if (meta.clears !== clears) throw new Error('saved data was cleared');
          await save(`${owner}|catalog|${cleanURL(url.href)}`, serialize(page), meta.generation, url.href);
          if (CATALOG_PAUSE) await wait(CATALOG_PAUSE);
        }
        job.saved += page.collection.length;
        next = typeof page.next_href === 'string' && listURL(page.next_href) ? page.next_href : null;
      }
      job.state = next ? 'limit' : 'complete';
    } catch (error) {
      job.state = 'paused';
      job.error = /\(429\)/.test(String(error?.message)) ? 'SoundCloud asked to slow down' : String(error?.message || error);
      noteError('saving full Likes', job.error);
    }
  }
  // The bottom player, found once and reused: searching the whole page for it
  // is slow when a long list is drawn, and it sits at the very end of the page.
  let cachedPlayer = null, playerLookedAt = 0;
  function playerRoot() {
    if (cachedPlayer?.isConnected) return cachedPlayer;
    if (Date.now() - playerLookedAt < 2000) return null;
    playerLookedAt = Date.now();
    cachedPlayer = document.querySelector('.playControls');
    return cachedPlayer;
  }
  // The shuffle button in the bottom player (not "shuffle" buttons on pages).
  function shuffleButton() {
    const root = playerRoot();
    if (!root) return null;
    for (const selector of SHUFFLE_SELECTOR.split(', ')) {
      const found = root.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  function isShuffling(button = shuffleButton()) {
    if (!button) return false;
    const pressed = button.getAttribute('aria-pressed') ?? button.getAttribute('aria-checked');
    if (pressed != null) return pressed === 'true';
    return /(?:^|\s)(?:m-shuffling|m-active|is-active|active|selected)(?:\s|$)/.test(button.className) || /shuffling/i.test(button.className);
  }
  // Hand the rest of the saved list to the list SoundCloud already has open,
  // as if it had been scrolled to the end.
  async function completeOpenList(id) {
    const list = likesLists.get(id);
    if (!list?.next) return false;
    const collections = new Set();
    for (const ref of list.collections) { const collection = ref.deref(); if (collection) collections.add(collection); }
    for (const ref of liveViews) {
      const view = ref.deref();
      const collection = view?.collection;
      if (!collection || view.disposed) continue;
      let url;
      try { url = typeof collection.url === 'function' ? collection.url() : collection.url; } catch { /* Not a list. */ }
      if (typeof url === 'string' && listIdentity(url) === id) collections.add(collection);
    }
    const cursor = list.next;
    let grew = false;
    for (const collection of collections) {
      if (typeof collection.fetch !== 'function') continue;
      const before = collection.models?.length ?? collection.length ?? 0;
      try {
        await Promise.race([
          new Promise(resolve => {
            const request = collection.fetch({ url: cursor, remove: false, success: () => resolve(), error: () => resolve() });
            request?.then?.(() => resolve(), () => resolve());
          }),
          wait(15000),
        ]);
      } catch (error) { noteError('adding saved songs to the open list', error); }
      if ((collection.models?.length ?? collection.length ?? 0) > before) grew = true;
    }
    if (grew) {
      list.delivered.add(pageId(cursor));
      list.next = null;
      stats.listsCompleted++;
      scheduleSweep();
    }
    return grew;
  }
  // Turn shuffle off and on again so it reshuffles with every song included.
  let reshuffling = false;
  let lastReshuffleAt = 0;
  let rebuiltAfterReshuffle = 0;
  function reshuffle() {
    const button = shuffleButton();
    if (!isShuffling(button)) return;
    lastReshuffleAt = Date.now();
    reshuffling = true;
    button.click();
    // Switch it back on only once SoundCloud shows it off (it may take longer
    // than a fixed pause); then it shuffles again with every song in the queue.
    const started = performance.now();
    const turnBackOn = () => {
      if (isShuffling(button) && performance.now() - started < 1500) { setTimeout(turnBackOn, 50); return; }
      if (!isShuffling(button)) button.click();
      setTimeout(() => { reshuffling = false; }, 100);
    };
    setTimeout(turnBackOn, 50);
    stats.reshuffles++;
  }
  async function afterCatalog(id) {
    const list = likesLists.get(id);
    if (!list || list.catalog.state !== 'complete' && list.catalog.state !== 'limit') return;
    await completeOpenList(id);
  }
  function waitUntil(test, ms) {
    return new Promise(resolve => {
      const until = Date.now() + ms;
      const check = () => (test() || Date.now() > until ? resolve() : setTimeout(check, 250));
      check();
    });
  }
  // 1. Make sure every song of your Likes is saved, so nothing waits on the network.
  // 2. Fill SoundCloud's play queue with the whole list.
  // 3. Turn shuffle off and on, so SoundCloud reshuffles with every song in it.
  let filling = null;
  let lastFill = null;
  function fillQueueAndReshuffle(reason, { reshuffle: redo = true } = {}) {
    if (filling) return filling;
    filling = (async () => {
      const unfinished = () => [...likesLists.values()].filter(list => ['waiting', 'saving'].includes(list.catalog.state)
        || (list.catalog.state !== 'complete' && list.catalog.state !== 'limit' && list.next));
      const pending = unfinished();
      if (pending.length) {
        const saved = pending.reduce((sum, list) => sum + list.catalog.saved, 0);
        toast(`Saving the rest of your Likes (${saved.toLocaleString()} songs so far). Shuffle will be redone with all of them when it is done.`);
        for (const [id, list] of likesLists) if (!['waiting', 'saving', 'complete', 'limit'].includes(list.catalog.state)) startCatalog(id);
        await waitUntil(() => !unfinished().some(list => ['waiting', 'saving'].includes(list.catalog.state)), 5 * 60 * 1000);
      }
      for (const [id, list] of likesLists) if (list.next) await completeOpenList(id);
      const controls = [];
      for (const ref of readerControls) {
        const control = ref.deref();
        if (!control || control.disposed) readerControls.delete(ref);
        else if (control.likes) controls.push(control);
      }
      if (!controls.length) {
        // SoundCloud only keeps a queue reader while it loads songs into the
        // queue. The next one that starts while shuffle is on is filled.
        lastFill = { reason, songs: 0, reshuffled: false, note: 'no queue reader open; the next song started from your Likes fills it' };
        if (queueStatus !== 'active') noteError('shuffle', `queue fix is ${queueStatus}`);
        else toast('Shuffle will cover all your Likes from the next song you start in your Likes list.');
        return;
      }
      const counts = await Promise.all(controls.map(control => control.drain()));
      const songs = counts.reduce((sum, count) => sum + count, 0);
      // Never reshuffle twice in quick succession (if SoundCloud rebuilds the
      // queue on reshuffle, the new queue is filled but not reshuffled again).
      const reshuffled = redo && isShuffling() && Date.now() - lastReshuffleAt > 15000;
      if (reshuffled) reshuffle();
      lastFill = { reason, songs, reshuffled };
    })().catch(error => noteError('shuffle', error)).finally(() => { filling = null; });
    return filling;
  }
  // Only when what is playing comes from your Likes: the newest queue reader
  // says where SoundCloud's current queue is read from. Shuffling anything
  // else (a playlist, an album, the Stream) is left entirely to SoundCloud.
  function queueFromLikes() {
    return Boolean(readerLog[readerLog.length - 1]?.likes);
  }
  function onShuffleOn() {
    if (!queueFromLikes()) {
      lastFill = { reason: 'shuffle turned on', songs: 0, reshuffled: false, note: 'the queue is not from your Likes, so it was left to SoundCloud' };
      return;
    }
    void fillQueueAndReshuffle('shuffle turned on');
  }
  // A queue reader that started while shuffle was on has read the whole list.
  function onQueueFilled(songs, reason) {
    const reshuffled = songs > 0 && isShuffling() && Date.now() - lastReshuffleAt > 15000;
    lastFill = { reason, songs, reshuffled };
    if (reshuffled) reshuffle();
  }

  // ---- Diagnostics about SoundCloud's queue and shuffle ----
  function summarize(value) {
    if (value == null) return String(value);
    if (Array.isArray(value)) return `array(${value.length})`;
    if (typeof value === 'function') return 'function';
    if (typeof value !== 'object') return typeof value === 'string' ? `string(${value.length})` : typeof value;
    if (typeof value.then === 'function') return 'promise';
    if (Array.isArray(value.models)) return `collection(${value.models.length})`;
    const lists = Object.keys(value).filter(key => { try { return Array.isArray(value[key]) || Array.isArray(value[key]?.models); } catch { return false; } })
      .slice(0, 4).map(key => `${key}:${Array.isArray(value[key]) ? value[key].length : value[key].models.length}`);
    return `object{${lists.length ? lists.join(' ') : Object.keys(value).slice(0, 5).join(',')}}`;
  }
  // Is a queue reader reading from one of your Likes lists?
  function isLikesSource(args) {
    const candidates = [];
    for (const arg of args || []) {
      if (!arg || typeof arg !== 'object') continue;
      candidates.push(arg);
      for (const key of ['collection', 'source', 'sourceCollection']) if (arg[key] && typeof arg[key] === 'object') candidates.push(arg[key]);
    }
    for (const candidate of candidates) {
      let url;
      try { url = typeof candidate.url === 'function' ? candidate.url() : candidate.url; } catch { /* No URL. */ }
      if (typeof url === 'string' && /^https?:/.test(url)) return isOwnLikes(url);
      const models = Array.isArray(candidate.models) ? candidate.models : null;
      if (models?.length && likesHeads.has(itemId(models[0]))) return true;
    }
    return false;
  }
  function summarizeArgs(args) {
    try { return [...args].map(summarize).join(', '); } catch { return '?'; }
  }
  // With detailed diagnostics on: wrap a SoundCloud function whose name
  // mentions shuffling, only to count its calls and note how many items it
  // was given and returned.
  function probeShuffle(fn, label) {
    if (typeof fn !== 'function' || probedFunctions.has(fn) || factoryWrappers.has(fn)) return fn;
    const wrapper = function (...args) {
      const result = new.target ? Reflect.construct(fn, args, new.target) : Reflect.apply(fn, this, args);
      try {
        const entry = shuffleCalls.get(label) || { count: 0 };
        entry.count++;
        entry.last = `(${summarizeArgs(args)}) → ${summarize(result)} on ${summarize(this)} at ${new Date().toLocaleTimeString()}`;
        if (!shuffleCalls.has(label) && shuffleCalls.size >= 24) return result;
        shuffleCalls.set(label, entry);
      } catch { /* Diagnostics only. */ }
      return result;
    };
    try {
      for (const key of Reflect.ownKeys(fn)) {
        if (['length', 'name', 'prototype', 'arguments', 'caller'].includes(key)) continue;
        Object.defineProperty(wrapper, key, Object.getOwnPropertyDescriptor(fn, key));
      }
      if (fn.prototype && typeof fn.prototype === 'object') wrapper.prototype = fn.prototype;
      Object.defineProperty(wrapper, 'name', { value: fn.name, configurable: true });
    } catch { /* Still usable. */ }
    probedFunctions.add(wrapper);
    return wrapper;
  }
  const SHUFFLE_NAME = /shuffl/i;
  function probeObject(target, label, depth = 0) {
    if (!target || (typeof target !== 'object' && typeof target !== 'function') || depth > 1) return;
    let names;
    try { names = Object.getOwnPropertyNames(target); } catch { return; }
    for (const name of names) {
      let descriptor;
      try { descriptor = Object.getOwnPropertyDescriptor(target, name); } catch { continue; }
      if (!descriptor) continue;
      if (!('value' in descriptor)) {
        // A getter-only export (already wrapped by the loader if its name
        // mentions shuffling). Its class or object can still be looked into.
        let inner;
        try { inner = target[name]; } catch { continue; }
        if (typeof inner === 'function' && inner.prototype) probeObject(inner.prototype, `${label}.${name}#`, depth + 1);
        else if (inner && typeof inner === 'object' && !Array.isArray(inner) && depth === 0) probeObject(inner, `${label}.${name}`, depth + 1);
        continue;
      }
      const value = descriptor.value;
      if (typeof value === 'function' && SHUFFLE_NAME.test(name)) {
        if (descriptor.writable) { try { target[name] = probeShuffle(value, `${label}.${name}`); } catch {} }
        else if (descriptor.configurable) { try { Object.defineProperty(target, name, { ...descriptor, value: probeShuffle(value, `${label}.${name}`) }); } catch {} }
      } else if (typeof value === 'function' && value.prototype && name !== 'constructor') {
        probeObject(value.prototype, `${label}.${name}#`, depth + 1);
      } else if (value && typeof value === 'object' && !Array.isArray(value) && depth === 0) {
        probeObject(value, `${label}.${name}`, depth + 1);
      }
    }
  }
  function probeModule(module, id) {
    const exports = module.exports;
    probeObject(exports, `m${id}`);
    if (typeof exports === 'function' && exports.prototype) probeObject(exports.prototype, `m${id}#`, 1);
  }
  let watchedShuffle = null, shuffleObserver = null, wasShuffling = false;
  function watchShuffle() {
    const button = shuffleButton();
    if (button === watchedShuffle) return;
    shuffleObserver?.disconnect();
    watchedShuffle = button;
    wasShuffling = isShuffling(button);
    if (!button) return;
    shuffleObserver = new MutationObserver(() => {
      const now = isShuffling(button);
      if (now && !wasShuffling && !reshuffling) void onShuffleOn();
      wasShuffling = now;
    });
    shuffleObserver.observe(button, { attributes: true, attributeFilter: ['class', 'aria-pressed'] });
  }
  function toast(message) {
    whenReady(() => {
      let element = document.getElementById('sc-likes-long-lists-toast');
      if (!element) {
        element = document.createElement('div');
        element.id = 'sc-likes-long-lists-toast';
        element.setAttribute('role', 'status');
        element.style.cssText = 'position:fixed;right:14px;bottom:76px;z-index:2147483645;max-width:340px;padding:10px 12px;border:1px solid #666;border-radius:8px;background:#252525;color:#eee;font:13px/1.45 system-ui;box-shadow:0 4px 16px rgba(0,0,0,.35);';
        document.body.append(element);
      }
      element.textContent = message;
      clearTimeout(element.timer);
      element.timer = setTimeout(() => element.remove(), 9000);
    });
  }
  function describeCatalogs() {
    if (!likesLists.size) return 'starts when you open your Likes';
    return [...likesLists.values()].map(list => {
      const { state, saved, error } = list.catalog;
      const songs = `${saved.toLocaleString()} songs`;
      if (state === 'complete') return list.next ? `complete (${songs}); reopen Likes to load them all` : `complete (${songs})`;
      if (state === 'saving') return `saving… ${songs} so far`;
      if (state === 'waiting') return 'starting shortly';
      if (state === 'limit') return `stopped at ${songs} (the limit)`;
      if (state === 'paused') return `paused at ${songs} (${error}); continues next time you open Likes`;
      return 'not started';
    }).join(' · ');
  }

  // ===========================================================================
  // Faster song starts
  // ===========================================================================

  // Keep media and playback authorization from live SoundCloud responses in
  // memory for a short time. They are never written to the saved cache.
  function capturePlayback(value, depth = 0) {
    if (!value || typeof value !== 'object' || depth > 4) return;
    if (Array.isArray(value)) { for (const item of value) capturePlayback(item, depth + 1); return; }
    if (value.id != null && (value.media || value.track_authorization) && (!value.kind || value.kind === 'track')) {
      const fields = {};
      if (value.media) fields.media = value.media;
      if (value.track_authorization) fields.track_authorization = value.track_authorization;
      const id = String(value.id);
      playbackFields.delete(id);
      playbackFields.set(id, { fields, at: Date.now() });
      fieldMisses.delete(id);
      while (playbackFields.size > 3000) playbackFields.delete(playbackFields.keys().next().value);
      return;
    }
    for (const key of ['collection', 'track', 'tracks']) if (value[key]) capturePlayback(value[key], depth + 1);
  }
  function freshFields(id) {
    const entry = id == null ? null : playbackFields.get(String(id));
    return entry && Date.now() - entry.at < PLAYBACK_TTL ? entry.fields : null;
  }
  // Remember the song order of lists served from the cache, to know what plays next.
  function rememberOrder(body) {
    const items = Array.isArray(body?.collection) ? body.collection : Array.isArray(body?.tracks) ? body.tracks : null;
    if (!items) return;
    const ids = [];
    for (const item of items) {
      const track = item?.kind === 'track' ? item : item?.track;
      if (track && typeof track === 'object' && track.id != null) ids.push(String(track.id));
    }
    if (ids.length < 2) return;
    const index = new Map();
    ids.forEach((id, position) => { if (!index.has(id)) index.set(id, position); });
    playOrders = [{ ids, index }, ...playOrders].slice(0, 5);
  }
  // While one song plays, fetch playback details for the next few in one
  // request, so they start without waiting for SoundCloud.
  function planAhead(model) {
    const value = model.id ?? field(model, 'id');
    if (value == null) return;
    const id = String(value);
    if (id === lastPlanned) return;
    lastPlanned = id;
    if (planned.size) predictionMisses = planned.has(id) ? 0 : predictionMisses + 1;
    // The longest saved list containing this song, not a short preview of it.
    let best = null;
    for (const order of playOrders) {
      const at = order.index.get(id);
      if (at !== undefined && (!best || order.ids.length > best.order.ids.length)) best = { order, at };
    }
    planned = new Set(best ? best.order.ids.slice(best.at + 1, best.at + 1 + PREFETCH_AHEAD) : []);
    // Shuffle or a different queue: predictions are not landing, so stop fetching.
    if (predictionMisses >= 2) return;
    const missing = [...planned].filter(next => !freshFields(next) && !pendingFields.has(next));
    if (missing.length) void prefetch(missing);
  }
  // Songs SoundCloud sent no playback details for (deleted, private or
  // unavailable ones) are not asked for again for a while, longer each time.
  // After a failed request (e.g. "slow down"), nothing is fetched ahead for a while.
  const MISS_BASE_MS = 30 * 1000;
  const MISS_MAX_MS = 30 * 60 * 1000;
  const fieldMisses = new Map();     // Track ID -> { tries, until }.
  let prefetchPauseUntil = 0, prefetchFailures = 0;
  function noteMiss(id) {
    const tries = (fieldMisses.get(id)?.tries || 0) + 1;
    fieldMisses.delete(id);
    fieldMisses.set(id, { tries, until: Date.now() + Math.min(MISS_MAX_MS, MISS_BASE_MS * 2 ** (tries - 1)) });
    while (fieldMisses.size > 5000) fieldMisses.delete(fieldMisses.keys().next().value);
  }
  const recentlyMissed = id => (fieldMisses.get(id)?.until || 0) > Date.now();
  // Fetch playback details for up to 30 songs in one request. A song whose
  // details are already being fetched is not asked for twice.
  function prefetch(ids) {
    if (Date.now() < prefetchPauseUntil) return Promise.resolve();
    const batch = [...new Set(ids.map(String))].filter(id => !pendingFields.has(id) && !recentlyMissed(id)).slice(0, 30);
    if (!batch.length) return Promise.resolve();
    const promise = (async () => {
      try {
        const url = new URL('https://api-v2.soundcloud.com/tracks');
        url.searchParams.set('ids', batch.join(','));
        const body = await apiJSON(url.href);
        capturePlayback(Array.isArray(body) ? body : body?.collection);
        let got = 0;
        for (const id of batch) { if (freshFields(id)) got++; else noteMiss(id); }
        stats.prepared += got;
        prefetchFailures = 0;
      } catch (error) {
        // The song will fetch its own details when it starts, as before.
        prefetchFailures++;
        const slowDown = /\(429\)/.test(String(error?.message));
        prefetchPauseUntil = Date.now() + Math.min(MISS_MAX_MS, (slowDown ? 60000 : 10000) * 2 ** Math.min(6, prefetchFailures - 1));
        noteError('preparing songs', error);
      } finally {
        for (const id of batch) if (pendingFields.get(id) === promise) pendingFields.delete(id);
      }
    })();
    for (const id of batch) pendingFields.set(id, promise);
    return promise;
  }

  // ===========================================================================
  // Seamless song changes
  // ===========================================================================

  // Before a song ends, the next one is made ready: its playback details, its
  // stream address and its first few seconds of audio are fetched ahead of
  // time, then handed to SoundCloud's player the moment it asks for exactly
  // those, so it does not wait on the network between songs. Nothing is
  // saved: what was prepared is dropped after a few minutes.
  //
  // The next song comes from SoundCloud's own Next up panel (so shuffle is
  // covered). If SoundCloud has not drawn the panel, it is opened for a moment,
  // invisibly, and read. With shuffle off, the order of the list you are
  // playing is used instead.
  const READY_BEFORE_END = 25;           // Seconds before a song ends to prepare the next one.
  const READY_MAX_AGE = 90 * 1000;       // A prepared stream address is only handed over this fresh.
  const READY_KEEP = 4 * 60 * 1000;      // Prepared audio is dropped after this long.
  const READY_CHUNKS = 2;                // Audio chunks (a few seconds each) fetched ahead.
  const READY_MAX_BYTES = 4 * 1024 * 1024;
  const SWITCH_DEFAULT = 0.25;           // Seconds SoundCloud takes to switch songs, until measured here.
  const MIN_GAIN = 0.12;                 // Moving on early saves at least this much (seconds), or is not done.
  const PEEK_CLASS = 'sc-likes-peek-queue';
  const nativeFetch = window.fetch;
  const readyByPath = new Map();   // Stream address request path -> prepared song.
  const readyByUrl = new Map();    // Exact playlist or audio chunk address -> prepared file.
  let streamChoice = null;         // The stream SoundCloud's player picks, learned from its own requests.
  let currentSong = null;          // { id, path, duration, next, readied, skipped } of the song playing.
  let preparing = null;            // The next song, prepared or being prepared.
  let change = null;               // A song change being timed.
  let lastSound = null;            // { at, element, time, duration }: the last moment audio played.
  let movedOnAt = -Infinity;       // When Next was last pressed early (performance.now()).
  const songChanges = [];          // The last few song changes, timed.
  const seamless = {
    prepared: 0, failed: 0, lastFailure: '', served: { address: 0, playlist: 0, chunks: 0 },
    streamRequests: 0, players: 0, nextBy: {}, peeks: 0, peeksEmpty: 0, movedEarly: 0,
  };
  const textEncoder = new TextEncoder();
  // These follow the SoundCloud Layout script's settings when it runs
  // (<html data-scl="...">), and this script's own panel otherwise.
  const flags = () => (document.documentElement?.getAttribute('data-scl') || '').split(/\s+/);
  const seamlessOn = () => (layoutRunning() ? !flags().includes('no-preload') : ownSettings.preloadNext);

  // ---- Handing prepared files to SoundCloud's player ----
  function readyFor(url) {
    if (!readyByPath.size && !readyByUrl.size) return null;
    const exact = readyByUrl.get(url);
    if (exact) return Date.now() - exact.song.at < READY_KEEP ? exact : null;
    let parsed;
    try { parsed = new URL(url, location.href); } catch { return null; }
    if (parsed.hostname !== 'api-v2.soundcloud.com') return null;
    const song = readyByPath.get(parsed.pathname);
    if (!song || Date.now() - song.at > READY_MAX_AGE) return null;
    return { song, kind: 'address', url: parsed.href, buffer: song.address, type: 'application/json; charset=utf-8' };
  }
  function used(hit) {
    if (hit.kind === 'chunk') { hit.song.used.chunks++; seamless.served.chunks++; }
    else { hit.song.used[hit.kind] = true; seamless.served[hit.kind]++; }
  }
  // SoundCloud's own request for a stream address shows which stream it plays.
  function noteStream(url) {
    if (typeof url !== 'string' || !url.includes('/stream/') || !url.includes('/media/')) return;
    let parsed;
    try { parsed = new URL(url, location.href); } catch { return; }
    if (parsed.hostname !== 'api-v2.soundcloud.com') return;
    seamless.streamRequests++;
    const id = parsed.pathname.match(/soundcloud:tracks:(\d+)/)?.[1];
    const options = freshFields(id)?.media?.transcodings || [];
    const picked = options.find(option => { try { return new URL(option.url).pathname === parsed.pathname; } catch { return false; } });
    if (picked) streamChoice = { preset: picked.preset, protocol: picked.format?.protocol, mime: picked.format?.mime_type };
  }
  function chooseStream(options) {
    if (!streamChoice || !Array.isArray(options)) return null;
    const same = (option, keys) => keys.every(key => ({ preset: option.preset, protocol: option.format?.protocol, mime: option.format?.mime_type })[key] === streamChoice[key]);
    return options.find(option => same(option, ['preset', 'protocol']))
      || options.find(option => same(option, ['mime', 'protocol'])) || null;
  }
  const urlText = input => (typeof input === 'string' ? input : input instanceof Request ? input.url : String(input));
  startStep('handing prepared audio over (fetch)', () => {
    window.fetch = function (input, init) {
      try {
        const url = urlText(input);
        noteStream(url);
        noteTopUpRequest(url);
        const method = String(init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
        noteWrite(method, url);
        if (method === 'GET' && isPlaylistsRequest(url)) {
          const args = arguments;
          return sortedPlaylistsAnswer(url).catch(() => null).then(answer => {
            if (!answer) return Reflect.apply(nativeFetch, window, args);
            const response = new Response(answer.buffer.slice(0), { status: 200, headers: { 'Content-Type': answer.type } });
            Object.defineProperty(response, 'url', { value: answer.url });
            return response;
          });
        }
        const hit = method === 'GET' && readyFor(url);
        if (hit) {
          used(hit);
          const response = new Response(hit.buffer.slice(0), { status: 200, headers: { 'Content-Type': hit.type } });
          Object.defineProperty(response, 'url', { value: hit.url });
          return Promise.resolve(response);
        }
      } catch { /* Ask the network as usual. */ }
      return Reflect.apply(nativeFetch, window, arguments);
    };
  });
  // XMLHttpRequest: the request is answered from memory with the same events
  // the network would send (no blob: addresses, which a page may not allow).
  const xhrHits = new WeakMap();
  const xhrProto = XMLHttpRequest.prototype;
  const xhrOpen = xhrProto.open, xhrSend = xhrProto.send, xhrAbort = xhrProto.abort;
  startStep('handing prepared audio over (XMLHttpRequest)', () => {
    xhrProto.open = function (method, url) {
      xhrHits.delete(this);
      for (const key of ['readyState', 'status', 'statusText', 'response', 'responseText', 'responseURL', 'getResponseHeader', 'getAllResponseHeaders']) {
        if (Object.prototype.hasOwnProperty.call(this, key)) delete this[key];
      }
      try {
        const text = urlText(url);
        noteStream(text);
        noteTopUpRequest(text);
        noteWrite(String(method), text);
        const isGet = String(method).toUpperCase() === 'GET';
        const hit = isGet && readyFor(text);
        if (hit) xhrHits.set(this, { hit, timer: 0 });
        else if (isGet && isPlaylistsRequest(text)) xhrHits.set(this, { produce: () => sortedPlaylistsAnswer(text), timer: 0 });
      } catch { /* Ask the network as usual. */ }
      return Reflect.apply(xhrOpen, this, arguments);
    };
    xhrProto.send = function () {
      const pending = xhrHits.get(this);
      if (!pending) return Reflect.apply(xhrSend, this, arguments);
      if (pending.produce) {
        // Worked out now (e.g. your playlists in order of last played); if that
        // fails, the request goes to SoundCloud after all.
        const args = arguments;
        pending.produce().catch(() => null).then(answer => {
          if (xhrHits.get(this) !== pending) return; // Cancelled meanwhile.
          xhrHits.delete(this);
          if (answer) respondXHR(this, answer);
          else Reflect.apply(xhrSend, this, args);
        });
        return undefined;
      }
      const { hit } = pending;
      used(hit);
      pending.timer = setTimeout(() => {
        if (xhrHits.get(this) !== pending) return;
        xhrHits.delete(this);
        respondXHR(this, hit);
      }, 0);
      return undefined;
    };
    function respondXHR(xhr, hit) {
      const buffer = hit.buffer.slice(0); // A fresh copy: players may hand it to a worker.
      const text = () => new TextDecoder().decode(buffer);
      let response;
      switch (xhr.responseType) {
        case 'arraybuffer': response = buffer; break;
        case 'blob': response = new Blob([buffer], { type: hit.type }); break;
        case 'json': try { response = JSON.parse(text()); } catch { response = null; } break;
        default: response = text();
      }
      const define = (key, value) => Object.defineProperty(xhr, key, { configurable: true, value });
      define('readyState', 4);
      define('status', 200);
      define('statusText', 'OK');
      define('responseURL', hit.url);
      define('response', response);
      if (xhr.responseType === '' || xhr.responseType === 'text') define('responseText', response);
      define('getResponseHeader', name => (/^content-type$/i.test(name) ? hit.type : /^content-length$/i.test(name) ? String(buffer.byteLength) : null));
      define('getAllResponseHeaders', () => `content-type: ${hit.type}\r\ncontent-length: ${buffer.byteLength}\r\n`);
      const total = buffer.byteLength;
      xhr.dispatchEvent(new Event('readystatechange'));
      xhr.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: total, total }));
      xhr.dispatchEvent(new ProgressEvent('load', { lengthComputable: true, loaded: total, total }));
      xhr.dispatchEvent(new ProgressEvent('loadend', { lengthComputable: true, loaded: total, total }));
    }
    xhrProto.abort = function () {
      const pending = xhrHits.get(this);
      if (pending) { clearTimeout(pending.timer); xhrHits.delete(this); }
      return Reflect.apply(xhrAbort, this, arguments);
    };
  });

  // ---- Watching SoundCloud's player ----
  const watchedMedia = new WeakSet();
  const mediaTimes = new WeakMap();
  const mediaPlay = HTMLMediaElement.prototype.play;
  startStep("watching SoundCloud's player", () => {
    HTMLMediaElement.prototype.play = function () {
      try { watchMedia(this); } catch { /* Timing is optional. */ }
      return Reflect.apply(mediaPlay, this, arguments);
    };
  });
  function watchMedia(element) {
    if (watchedMedia.has(element)) return;
    watchedMedia.add(element);
    seamless.players++;
    for (const type of ['timeupdate', 'playing', 'ended', 'pause']) element.addEventListener(type, onMediaEvent, { passive: true });
  }
  function onMediaEvent(event) {
    const element = event.target;
    const now = performance.now();
    if (event.type === 'timeupdate') {
      const time = element.currentTime;
      const previous = mediaTimes.get(element);
      mediaTimes.set(element, time);
      if (element.paused || !(time > (previous ?? Infinity))) return;
      if (change && !change.done && now > change.requestedAt && time < 5) finishChange(now);
      if (!change || change.done) lastSound = { at: now, element, time, duration: element.duration };
      scheduleEarlyNext(element);
    } else if (event.type === 'playing') {
      if (change && !change.done && now > change.requestedAt) finishChange(now);
    } else if (!change || change.done) {
      // Ended or paused: the last moment this song was heard.
      lastSound = { at: now, element, time: element.currentTime, duration: element.duration };
    }
  }
  // SoundCloud is getting a song ready to play (it asked for its playback details).
  function onSongStart(model) {
    const id = String(model.id ?? field(model, 'id') ?? '');
    if (!id || id === currentSong?.id) return;
    const previous = currentSong;
    const permalink = field(model, 'permalink_url');
    currentSong = {
      id, path: typeof permalink === 'string' ? songPath(permalink) : null,
      duration: Number(field(model, 'full_duration') || field(model, 'duration')) || 0,
      next: null, readied: false, movedOn: false, musicEnd: null, musicEndClock: null,
    };
    const now = performance.now();
    const before = lastSound && now - lastSound.at < 5000 ? lastSound : null;
    const ended = Boolean(before && Number.isFinite(before.duration) && before.duration - before.time < 1.5);
    const movedOn = now - movedOnAt < 3000;
    // When the previous song's music ended (or would have), to time the silence heard between songs.
    let musicEndClock = null;
    if (movedOn) musicEndClock = previous?.musicEndClock ?? null;
    else if (ended && previous?.musicEnd != null) musicEndClock = before.at - (before.time - previous.musicEnd) * 1000;
    change = {
      id, requestedAt: now, done: false, musicEndClock,
      from: movedOn ? movedOnAt : ended ? before.at : now,
      kind: movedOn ? 'moved on early' : ended ? 'song ended' : previous ? 'you changed song' : 'first song',
      expected: previous?.next || null,
      song: preparing?.id === id ? preparing : null,
    };
  }
  function finishChange(now) {
    const timed = change;
    timed.done = true;
    // A song that was loaded but not played (e.g. after reloading the page) is not a song change.
    if (now - timed.requestedAt > 15000 || timed.kind === 'first song') return;
    const ready = timed.song;
    songChanges.push({
      gap: Math.max(0, now - timed.from), kind: timed.kind,
      heard: timed.musicEndClock == null ? null : Math.max(0, now - timed.musicEndClock),
      next: !timed.expected ? 'not known' : timed.expected.id === timed.id ? `known from ${timed.expected.by}` : 'a different song than expected',
      used: ready ? { ...ready.used } : null, state: ready?.state || 'not prepared',
      at: new Date().toLocaleTimeString(),
    });
    while (songChanges.length > 6) songChanges.shift();
  }

  // ---- Which song is next ----
  function playingPath() {
    const link = playerRoot()?.querySelector('.playbackSoundBadge__titleLink');
    return link ? songPath(link.getAttribute('href')) : null;
  }
  // The song after the current one in SoundCloud's Next up panel, if drawn.
  function nextFromPanel() {
    const box = playerRoot()?.querySelector('.queue__itemsContainer');
    if (!box) return { path: null, songs: 0 };
    const paths = [];
    for (const anchor of box.querySelectorAll('a[href]')) {
      const path = songPath(anchor.getAttribute('href'));
      if (path && paths[paths.length - 1] !== path) paths.push(path);
    }
    const current = currentSong?.path || playingPath();
    const at = current ? paths.indexOf(current) : -1;
    return { path: at >= 0 && at + 1 < paths.length ? paths[at + 1] : null, songs: paths.length };
  }
  // Open SoundCloud's Next up panel invisibly for a moment, read it, close it.
  let peekStyle = null;
  async function peekQueue() {
    const root = playerRoot();
    const button = root?.querySelector('.playbackSoundBadge__showQueue');
    if (!button || nextFromPanel().songs) return null; // Already drawn (e.g. you have it open): nothing to open.
    if (root.matches(':hover') || userBusy()) return null; // You are using the player right now.
    if (!peekStyle) {
      peekStyle = document.createElement('style');
      peekStyle.textContent = `html.${PEEK_CLASS} .playControls__queue { visibility: hidden !important; } html.${PEEK_CLASS} .playControls__queue * { transition: none !important; animation: none !important; }`;
      document.head.append(peekStyle);
    }
    seamless.peeks++;
    const focused = document.activeElement;
    document.documentElement.classList.add(PEEK_CLASS);
    let found = { path: null, songs: 0 };
    try {
      button.click();
      for (let waited = 0; waited < 1000; waited += 50) {
        found = nextFromPanel();
        if (found.path || found.songs > 1) break;
        await wait(50);
      }
    } finally {
      button.click();
      if (focused && focused !== document.activeElement && typeof focused.focus === 'function') focused.focus({ preventScroll: true });
      setTimeout(() => document.documentElement.classList.remove(PEEK_CLASS), 600);
    }
    if (!found.songs) seamless.peeksEmpty++;
    return found.path;
  }
  async function idForPath(path) {
    const known = pathToId.get(path);
    if (known) return known;
    const track = await apiJSON(`https://api-v2.soundcloud.com/resolve?url=${encodeURIComponent(`https://soundcloud.com/${path}`)}`);
    if (track?.kind !== 'track' || track.id == null) return null;
    capturePlayback(track);
    rememberPaths([track]);
    return String(track.id);
  }
  async function findNext() {
    const drawn = nextFromPanel();
    if (drawn.path) return { path: drawn.path, by: 'Next up' };
    if (!isShuffling() && planned.size && predictionMisses < 2) return { id: [...planned][0], by: 'list order' };
    const peeked = await peekQueue();
    return peeked ? { path: peeked, by: 'Next up (opened for a moment)' } : null;
  }

  // ---- Preparing the next song ----
  function dropReady(song) {
    if (!song) return;
    for (const [path, entry] of readyByPath) if (entry === song) readyByPath.delete(path);
    for (const [url, entry] of readyByUrl) if (entry.song === song) readyByUrl.delete(url);
  }
  async function prepareNext(song) {
    try {
      const next = await findNext();
      if (!next) throw new Error('the next song is not known');
      const id = next.id || await idForPath(next.path);
      if (!id) throw new Error('the next song could not be identified');
      song.next = { id, by: next.by };
      seamless.nextBy[next.by] = (seamless.nextBy[next.by] || 0) + 1;
      await prepare(id);
    } catch (error) {
      seamless.failed++;
      seamless.lastFailure = String(error?.message || error).slice(0, 120);
    }
  }
  async function prepare(id) {
    if (preparing?.id === id && preparing.state !== 'failed' && Date.now() - preparing.at < READY_MAX_AGE) return;
    dropReady(preparing);
    const song = { id, at: Date.now(), state: 'preparing', address: null, bytes: 0, used: { address: false, playlist: false, chunks: 0 } };
    preparing = song;
    try {
      let fields = freshFields(id);
      if (!fields?.media) { await prefetch([id]); fields = freshFields(id); }
      if (!fields?.media?.transcodings?.length) throw new Error('no stream list for the next song');
      if (!streamChoice) throw new Error('waiting to see which stream SoundCloud plays (after its first song change)');
      const option = chooseStream(fields.media.transcodings);
      if (!option) throw new Error(`the next song has no ${streamChoice.preset || streamChoice.protocol} stream`);
      const request = new URL(option.url);
      if (fields.track_authorization) request.searchParams.set('track_authorization', fields.track_authorization);
      const answer = await apiJSON(request.href);
      if (typeof answer?.url !== 'string') throw new Error('no stream address in the answer');
      if (preparing !== song) return;
      song.address = textEncoder.encode(JSON.stringify(answer)).buffer;
      const files = /hls/i.test(option.format?.protocol || '') ? await fetchChunks(song, answer.url) : [];
      if (preparing !== song) return;
      readyByPath.set(request.pathname, song);
      for (const file of files) readyByUrl.set(file.url, { ...file, song });
      song.state = 'ready';
      song.files = files.length;
      seamless.prepared++;
    } catch (error) {
      if (preparing === song) song.state = 'failed';
      throw error;
    }
  }
  // The playlist of an HLS stream and its first chunks of audio.
  async function fetchChunks(song, playlistUrl) {
    const files = [];
    const response = await Reflect.apply(nativeFetch, window, [playlistUrl, { credentials: 'omit' }]);
    if (!response.ok) throw new Error(`the stream's playlist answered ${response.status}`);
    const text = await response.text();
    files.push({ url: playlistUrl, kind: 'playlist', buffer: textEncoder.encode(text).buffer, type: response.headers.get('content-type') || 'application/vnd.apple.mpegurl' });
    // Chunks addressed by byte range, or a list of further playlists: only this playlist is prepared.
    if (/#EXT-X-BYTERANGE|#EXT-X-STREAM-INF/.test(text)) return files;
    const urls = [];
    const map = text.match(/#EXT-X-MAP:[^\n]*URI="([^"]+)"/);
    if (map) urls.push(new URL(map[1], playlistUrl).href);
    let chunks = 0;
    for (const line of text.split(/\r?\n/)) {
      const value = line.trim();
      if (!value || value.startsWith('#')) continue;
      urls.push(new URL(value, playlistUrl).href);
      if (++chunks >= READY_CHUNKS) break;
    }
    for (const url of urls) {
      const answer = await Reflect.apply(nativeFetch, window, [url, { credentials: 'omit' }]);
      if (!answer.ok) break;
      const buffer = await answer.arrayBuffer();
      if (song.bytes + buffer.byteLength > READY_MAX_BYTES) break;
      song.bytes += buffer.byteLength;
      files.push({ url, kind: 'chunk', buffer, type: answer.headers.get('content-type') || 'application/octet-stream' });
    }
    return files;
  }

  // ---- Closing the gap between songs (optional) ----
  // The Bottom Player Waveform script publishes where the playing song's
  // music ends and where its quiet ending (a fade-out's tail, or silence)
  // begins. Pressing Next stops a song at once, and SoundCloud then needs a
  // moment to start the next one: the switch time, measured here from your
  // song changes. So Next is pressed that moment before the music ends, but
  // never before the quiet ending begins: at most the quiet part is cut, and
  // the next song starts as the music stops. A song that is loud to its very
  // end is left alone. This script does it (not the waveform script) because
  // it keeps running in background tabs, where music usually plays.
  let earlyTimer = 0;
  function switchSeconds() {
    const measured = songChanges.filter(entry => entry.kind === 'song ended' || entry.kind === 'moved on early')
      .map(entry => entry.gap).sort((a, b) => a - b);
    const middle = measured.length ? measured[Math.floor(measured.length / 2)] / 1000 : SWITCH_DEFAULT;
    return Math.max(0.1, Math.min(0.8, middle));
  }
  // Where the playing song's music ends and its quiet ending begins (seconds into it).
  function songEnding(duration) {
    if (!flags().includes('skip-silence') || !currentSong?.path) return null;
    const hint = document.getElementById('sc-waveform-silence');
    if (!hint || hint.dataset.path !== currentSong.path) return null;
    const tail = Number(hint.dataset.tail);
    const quiet = Number(hint.dataset.quiet ?? hint.dataset.tail); // Older waveform scripts: silence only.
    if (!(tail >= 0) || !(quiet >= tail)) return null;
    return { musicEnd: duration * (1 - tail), quietFrom: duration * (1 - quiet) };
  }
  function repeatingOne() {
    const button = playerRoot()?.querySelector('.repeatControl');
    return Boolean(button && /\bm-one\b/.test(button.className));
  }
  function scheduleEarlyNext(element) {
    if (!currentSong || currentSong.movedOn || earlyTimer) return;
    const duration = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : currentSong.duration / 1000;
    const ending = duration ? songEnding(duration) : null;
    if (!ending) return;
    currentSong.musicEnd = ending.musicEnd;
    const at = Math.max(ending.quietFrom, ending.musicEnd - switchSeconds());
    if (duration - at < MIN_GAIN || element.currentTime > duration - MIN_GAIN) return;
    const rate = element.playbackRate || 1;
    const left = (at - element.currentTime) / rate;
    if (left > 3) return; // Scheduled once it is close, so a jump in the song cannot leave a stale timer.
    const song = currentSong;
    earlyTimer = setTimeout(() => {
      earlyTimer = 0;
      if (currentSong !== song || song.movedOn || element.paused || repeatingOne()) return;
      const position = element.currentTime;
      // Not there yet (you moved back, or playback stalled): planned again on the next update.
      if (position < at - 0.06) return;
      const next = playerRoot()?.querySelector('.playControls__next, .skipControl__next');
      if (!next) return;
      song.movedOn = true;
      movedOnAt = performance.now();
      song.musicEndClock = movedOnAt + ((ending.musicEnd - position) * 1000) / rate;
      seamless.movedEarly++;
      next.click();
    }, Math.max(0, left * 1000));
  }

  // ---- Once a second while a song plays ----
  setInterval(() => {
    const now = Date.now();
    for (const [url, entry] of readyByUrl) if (now - entry.song.at > READY_KEEP) readyByUrl.delete(url);
    for (const [path, song] of readyByPath) if (now - song.at > READY_KEEP) readyByPath.delete(path);
    if (!seamlessOn() || !currentSong || !lastSound || performance.now() - lastSound.at > 3000) return;
    const element = lastSound.element;
    if (element.paused) return;
    const duration = Number.isFinite(element.duration) && element.duration > 0 ? element.duration : currentSong.duration / 1000;
    if (duration && duration - element.currentTime <= READY_BEFORE_END && !currentSong.readied) {
      currentSong.readied = true;
      void prepareNext(currentSong);
    }
  }, 1000);

  function seamlessSummary() {
    const last = songChanges[songChanges.length - 1];
    if (!last) return seamless.players ? 'No song change timed yet. Let a song play to its end.' : 'SoundCloud\'s player has not been seen on this page yet.';
    const seconds = ms => `${(ms / 1000).toFixed(2)} s`;
    const parts = last.used ? [last.used.address && 'stream address', last.used.playlist && 'playlist', last.used.chunks && `${last.used.chunks} audio chunk${last.used.chunks > 1 ? 's' : ''}`].filter(Boolean) : [];
    const ends = songChanges.filter(entry => entry.kind !== 'you changed song');
    const heard = ends.filter(entry => entry.heard != null);
    const average = list => list.reduce((sum, value) => sum + value, 0) / list.length;
    return [
      `Last song change (${last.kind}): switch ${seconds(last.gap)}`
        + (last.heard != null ? `, silence heard between the music ${seconds(last.heard)}` : ''),
      seamlessOn() ? `next song ${last.next}, ${parts.length ? `handed over from memory: ${parts.join(', ')}` : `nothing handed over (${last.state})`}` : 'getting the next song ready is off',
      ends.length ? `average switch at song ends ${seconds(average(ends.map(entry => entry.gap)))} (last ${ends.length})` : '',
      heard.length ? `average silence heard ${seconds(average(heard.map(entry => entry.heard)))} (last ${heard.length})` : '',
    ].filter(Boolean).join(' · ');
  }
  function seamlessDiagnostics() {
    return [
      `seamless: ${seamlessOn() ? 'on' : 'off'}; players seen ${seamless.players}; stream requests seen ${seamless.streamRequests}; stream choice ${streamChoice ? JSON.stringify(streamChoice) : 'not learned'}`,
      `prepared ${seamless.prepared}, failed ${seamless.failed}${seamless.lastFailure ? ` (last: ${seamless.lastFailure})` : ''}; next known by ${JSON.stringify(seamless.nextBy)}; Next up opened ${seamless.peeks} (empty ${seamless.peeksEmpty}); preparing: ${preparing ? `${preparing.id} ${preparing.state} ${preparing.bytes} bytes ${preparing.files ?? 0} files` : 'none'}`,
      `handed over: addresses ${seamless.served.address}, playlists ${seamless.served.playlist}, chunks ${seamless.served.chunks}; moved on early ${seamless.movedEarly}; switch time used ${switchSeconds().toFixed(2)} s; closing gaps ${flags().includes('skip-silence') ? 'on' : 'off'}`,
      `song changes: ${songChanges.map(entry => `${entry.at} ${entry.kind} ${Math.round(entry.gap)} ms${entry.heard != null ? ` (heard ${Math.round(entry.heard)} ms)` : ''}, next ${entry.next}, ${entry.state}${entry.used ? ` used ${JSON.stringify(entry.used)}` : ''}`).join(' | ') || 'none'}`,
    ];
  }

  // ===========================================================================
  // Your playlists, most recently played first
  // ===========================================================================

  // On your Playlists page, SoundCloud's request for the first page of your
  // playlists is answered with all of them, ordered by when you last played
  // each: from your listening history ("Recently played", which SoundCloud
  // keeps across devices). Playlists you have not played keep their usual
  // order, after the played ones. If anything goes wrong or takes too long,
  // the request goes to SoundCloud as usual and you get the usual order; the
  // history keeps loading in the background, so the next visit is sorted.
  // (Turn it off in the Layout settings, "Order my playlists by last played",
  // or in this script's panel when the Layout script is not running.)
  const PLAYLISTS_BUDGET_MS = 2500;      // Longest SoundCloud's own request is held; past it, the usual order is shown.
  const HISTORY_KEEP_MS = 10 * 60 * 1000;
  const PLAYLISTS_MAX_PAGES = 25;
  const HISTORY_MAX_PAGES = 4;
  const sortStats = { sorted: 0, last: '', problem: '' };
  let playlistsMemo = null; // { key, at, first, items }: the full list, briefly, for quick revisits.
  const playlistsByPlayedOn = () => (layoutRunning() ? !flags().includes('playlists-default-order') : ownSettings.playlistsByPlayed);
  function isPlaylistsRequest(value) {
    if (!/\/sets\/?$/.test(location.pathname) || !playlistsByPlayedOn()) return false;
    let url;
    try { url = new URL(value, location.origin); } catch { return false; }
    if (url.hostname !== 'api-v2.soundcloud.com' || url.searchParams.has('offset') || url.searchParams.has('cursor')) return false;
    const me = account();
    return url.pathname === '/me/library/all'
      || Boolean(me && new RegExp(`^/users/(?:soundcloud:users:)?${me}/(?:playlists|playlists_without_albums)/?$`).test(url.pathname));
  }
  // "playlists:123" or "system-playlists:abc" for a list item or history entry.
  function playlistKey(item) {
    if (!item || typeof item !== 'object') return null;
    const inner = ['playlist', 'system_playlist', 'album', 'context'].map(name => item[name]).find(value => value && typeof value === 'object');
    for (const candidate of [item.urn, inner?.urn, inner?.playlist?.urn]) {
      const match = typeof candidate === 'string' && candidate.match(/^soundcloud:((?:system-)?playlists):(.+)$/i);
      if (match) return `${match[1].toLowerCase()}:${match[2]}`;
    }
    const target = inner || item;
    if (target.id == null) return null;
    return `${target.kind === 'system-playlist' || item.system_playlist ? 'system-playlists' : 'playlists'}:${target.id}`;
  }
  function playedTime(entry) {
    for (const value of [entry?.played_at, entry?.last_played_at, entry?.timestamp, entry?.created_at]) {
      if (typeof value === 'number' && value > 0) return value < 1e12 ? value * 1000 : value;
      if (typeof value === 'string') { const parsed = Date.parse(value); if (Number.isFinite(parsed)) return parsed; }
    }
    return null;
  }
  async function allPages(first, deadline, maxPages) {
    const items = [...(first?.collection || [])];
    let next = first?.next_href, pages = 1;
    while (next && pages < maxPages && performance.now() < deadline) {
      const url = new URL(next);
      url.searchParams.set('limit', '200');
      const page = await apiJSON(url.href, { direct: true });
      items.push(...(page?.collection || []));
      next = page?.next_href;
      pages++;
    }
    return { items, complete: !next };
  }
  async function playHistory(deadline) {
    const first = await apiJSON('https://api-v2.soundcloud.com/me/play-history/contexts?limit=200&linked_partitioning=1', { direct: true });
    const { items } = await allPages(first, deadline, HISTORY_MAX_PAGES);
    const played = new Map();
    for (const entry of items) {
      const key = playlistKey(entry), at = playedTime(entry);
      if (key && at && !(played.get(key) > at)) played.set(key, at);
    }
    return { played, entries: items.length };
  }
  // Your listening history, kept for a while: a slow answer from SoundCloud
  // delays the sorting until the next visit, never the page itself.
  let historyMemo = null, historyLoading = null;
  function loadHistory() {
    const owner = account();
    if (historyMemo?.owner === owner && Date.now() - historyMemo.at < HISTORY_KEEP_MS) return Promise.resolve(historyMemo);
    if (historyLoading?.owner === owner) return historyLoading.promise;
    const promise = playHistory(performance.now() + 20000)
      .then(result => (historyMemo = { owner, at: Date.now(), ...result }))
      .finally(() => { if (historyLoading?.promise === promise) historyLoading = null; });
    historyLoading = { owner, promise };
    return promise;
  }
  async function sortedPlaylistsAnswer(value) {
    const started = performance.now();
    const deadline = started + PLAYLISTS_BUDGET_MS;
    try {
      const memoKey = `${account()}|${cleanURL(value)}`;
      const listing = (async () => {
        if (playlistsMemo?.key === memoKey && Date.now() - playlistsMemo.at < 60000) return playlistsMemo;
        const first = await apiJSON(value, { direct: true });
        const { items, complete } = await allPages(first, deadline, PLAYLISTS_MAX_PAGES);
        if (!complete) throw new Error('your playlists did not all load in time');
        return (playlistsMemo = { key: memoKey, at: Date.now(), first, items });
      })();
      const history = loadHistory();
      history.catch(() => {}); // If this answer gives up first, the history is still kept for next time.
      let timer = 0;
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`took longer than ${PLAYLISTS_BUDGET_MS / 1000} s; sorted next time`)), PLAYLISTS_BUDGET_MS);
      });
      const [{ first, items }, { played, entries }] = await Promise.race([Promise.all([listing, history]), timeout])
        .finally(() => clearTimeout(timer));
      let matched = 0;
      const ordered = items.map((item, index) => {
        const at = played.get(playlistKey(item)) ?? null;
        if (at != null) matched++;
        return { item, index, at };
      }).sort((a, b) => (a.at == null) - (b.at == null) || (b.at ?? 0) - (a.at ?? 0) || a.index - b.index).map(entry => entry.item);
      const body = { ...first, collection: ordered, next_href: null };
      sortStats.sorted++;
      sortStats.problem = '';
      sortStats.last = `${new Date().toLocaleTimeString()}: ${items.length} playlists, ${matched} found in your listening history (${entries} history entries), ${Math.round(performance.now() - started)} ms`;
      return { buffer: textEncoder.encode(JSON.stringify(body)).buffer, type: 'application/json; charset=utf-8', url: value };
    } catch (error) {
      sortStats.problem = `${new Date().toLocaleTimeString()}: ${String(error?.message || error).slice(0, 120)} (shown in the usual order)`;
      return null;
    }
  }

  // Songs on screen (or under the pointer) get their playback details before
  // you click, so a click starts the song without waiting for SoundCloud.
  const SONG_RESERVED = new Set(['you', 'discover', 'search', 'stream', 'feed', 'upload', 'settings', 'pages', 'charts', 'stations', 'library', 'jobs', 'terms-of-use', 'people', 'messages', 'notifications', 'tags']);
  const SONG_SECTIONS = new Set(['sets', 'tracks', 'albums', 'likes', 'reposts', 'followers', 'following', 'popular-tracks', 'comments', 'spotlight', 'toptracks']);
  function songPath(href) {
    try {
      const parts = new URL(href, location.origin).pathname.split('/').filter(Boolean);
      if (parts.length !== 2 || SONG_RESERVED.has(parts[0]) || SONG_SECTIONS.has(parts[1])) return null;
      return parts.join('/').toLowerCase();
    } catch { return null; }
  }
  function rememberPaths(items) {
    // Those you see first right away; thousands more in quiet moments.
    if (Array.isArray(items) && items.length > 400) {
      let from = 100;
      const more = () => { rememberPaths(items.slice(from, from += 300)); if (from < items.length) whenIdle(more, 2000); };
      whenIdle(more, 2000);
      items = items.slice(0, 100);
    }
    for (const item of items || []) {
      const track = item?.kind === 'track' ? item : item?.track;
      const path = track?.permalink_url && track.id != null ? songPath(track.permalink_url) : null;
      if (path) pathToId.set(path, String(track.id));
    }
    while (pathToId.size > 50000) pathToId.delete(pathToId.keys().next().value);
  }
  const itemSongs = new WeakMap();
  function songForItem(item) {
    if (itemSongs.has(item)) return itemSongs.get(item);
    for (const anchor of item.querySelectorAll('a[href]')) {
      const id = pathToId.get(songPath(anchor.getAttribute('href')));
      if (id) { itemSongs.set(item, id); return id; }
    }
    return null;
  }
  const wantedSongs = new Set();   // Asked for directly (pointer over a song).
  const nearItems = new Set();     // List items near the screen right now.
  let wantedTimer = null;
  function needsFields(id) {
    if (!id || pendingFields.has(id) || recentlyMissed(id)) return false;
    const entry = playbackFields.get(id);
    return !(entry && Date.now() - entry.at < PLAYBACK_TTL * 0.7);
  }
  function scheduleFlush(delay) {
    clearTimeout(wantedTimer);
    wantedTimer = setTimeout(flushWanted, delay);
  }
  function wantSong(id, now = false) {
    if (!needsFields(id)) return;
    wantedSongs.add(id);
    scheduleFlush(now ? 0 : 250);
  }
  // Waits until scrolling pauses, then asks for the songs on screen at that
  // moment, 30 per request, so fast scrolling does not queue up requests.
  // Songs SoundCloud sent nothing for, and failed requests, back off (see prefetch).
  function flushWanted() {
    if (document.hidden) return;
    const paused = prefetchPauseUntil - Date.now();
    if (paused > 0) { scheduleFlush(paused); return; }
    const ids = new Set([...wantedSongs].filter(needsFields));
    wantedSongs.clear();
    for (const item of nearItems) {
      if (ids.size >= 30) break;
      const id = songForItem(item);
      if (needsFields(id)) ids.add(id);
    }
    if (ids.size) void prefetch([...ids]).then(() => scheduleFlush(300));
  }
  // Tell the bottom-player waveform script where the playing song's waveform
  // is, so it does not have to download the song's whole web page.
  function publishWaveform(model) {
    const permalink = field(model, 'permalink_url');
    const waveform = field(model, 'waveform_url');
    if (typeof permalink !== 'string' || typeof waveform !== 'string') return;
    let path;
    try { path = new URL(permalink).pathname.split('/').filter(Boolean).slice(0, 2).join('/').toLowerCase(); } catch { return; }
    if (!path.includes('/')) return;
    const existing = waveformHints.findIndex(hint => hint.path === path);
    if (existing >= 0) {
      if (existing === waveformHints.length - 1 && waveformHints[existing].waveform === waveform) return;
      waveformHints.splice(existing, 1);
    }
    waveformHints.push({ path, waveform });
    while (waveformHints.length > 20) waveformHints.shift();
    let element = document.getElementById('sc-waveform-hints');
    if (!element) {
      element = document.createElement('script');
      element.type = 'application/json'; // Data only; never executed.
      element.id = 'sc-waveform-hints';
      (document.head || document.documentElement).append(element);
    }
    element.textContent = JSON.stringify(waveformHints);
  }

  // ===========================================================================
  // Long lists stay light while music plays
  // ===========================================================================

  // Showing thousands of saved songs at once makes every style and layout pass
  // slower. List items far from the screen are skipped by the browser
  // (content-visibility), sized as they last appeared so scrolling stays put.
  // Items near the screen render normally, so menus and tooltips are never clipped.
  // One observer for every change to the page, shared by everything below,
  // so each change SoundCloud makes is looked at once instead of several times.
  const domAdded = [];
  const domRemoved = [];
  function watchDom() {
    if (typeof MutationObserver !== 'function') return;
    function dispatch(roots, handlers) {
      if (!roots) return;
      for (const node of roots) {
        let covered = false;
        if (roots.size > 1) {
          for (let p = node.parentElement; p; p = p.parentElement) {
            if (roots.has(p)) { covered = true; break; }
          }
        }
        if (!covered) for (const handler of handlers) handler(node);
      }
    }
    new MutationObserver(records => {
      let removed, added;
      for (const { addedNodes, removedNodes } of records) {
        if (domRemoved.length) for (let i = 0; i < removedNodes.length; i++) {
          const node = removedNodes[i];
          if (node.nodeType === 1) (removed ??= new Set()).add(node);
        }
        for (let i = 0; i < addedNodes.length; i++) {
          const node = addedNodes[i];
          if (node.nodeType === 1 && node.isConnected) (added ??= new Set()).add(node);
        }
      }
      dispatch(removed, domRemoved);
      dispatch(added, domAdded);
    }).observe(document.documentElement, { childList: true, subtree: true });
  }
  const eachItem = (node, action) => {
    if (node.matches(ITEM_SELECTOR)) action(node);
    if (node.firstElementChild) for (const item of node.querySelectorAll(ITEM_SELECTOR)) action(item);
  };
  function watchListItems() {
    if (typeof IntersectionObserver !== 'function') return;
    const observers = [];
    // Songs near the screen: prepare their playback details before a click.
    observers.push(new IntersectionObserver(entries => {
      let added = false;
      for (const entry of entries) {
        if (entry.isIntersecting && entry.target.isConnected) {
          if (!nearItems.has(entry.target)) { nearItems.add(entry.target); added = true; }
        } else nearItems.delete(entry.target);
      }
      if (added) scheduleFlush(250);
    }, { rootMargin: '400px 0px' }));
    document.addEventListener('pointerover', event => {
      const item = event.target?.closest?.(ITEM_SELECTOR);
      if (item && !(event.relatedTarget instanceof Node && item.contains(event.relatedTarget))) wantSong(songForItem(item), true);
    }, { capture: true, passive: true });
    // Songs far from the screen: let the browser skip drawing them.
    const skipped = new WeakSet();
    if (globalThis.CSS?.supports?.('content-visibility', 'auto')) {
      const withAuto = CSS.supports('contain-intrinsic-size', 'auto 1px auto 1px');
      observers.push(new IntersectionObserver(entries => {
        for (const entry of entries) {
          const item = entry.target;
          if (!item.isConnected) continue;
          if (entry.isIntersecting) {
            if (!skipped.has(item)) continue;
            item.style.removeProperty('content-visibility');
            item.style.removeProperty('contain-intrinsic-size');
            skipped.delete(item);
            stats.offscreen--;
          } else if (!skipped.has(item)) {
            const { width, height } = entry.boundingClientRect;
            if (width <= 0 || height <= 0) continue; // Hidden items keep their normal styles.
            const w = Math.round(width), h = Math.round(height);
            item.style.setProperty('contain-intrinsic-size', withAuto ? `auto ${w}px auto ${h}px` : `${w}px ${h}px`);
            item.style.setProperty('content-visibility', 'auto');
            skipped.add(item);
            stats.offscreen++;
          }
        }
      }, { rootMargin: OFFSCREEN_MARGIN }));
    }
    const watched = new WeakSet();
    const watch = item => {
      if (watched.has(item)) return;
      watched.add(item);
      for (const observer of observers) observer.observe(item);
    };
    const forget = item => {
      watched.delete(item);
      for (const observer of observers) observer.unobserve(item);
      nearItems.delete(item);
      itemSongs.delete(item);
      // SoundCloud can detach and reuse the same row after filtering.
      if (skipped.delete(item)) {
        item.style.removeProperty('content-visibility');
        item.style.removeProperty('contain-intrinsic-size');
        stats.offscreen--;
      }
    };
    domAdded.push(() => { if (switchPlan?.view) finishSwitch(); });
    domAdded.push(node => eachItem(node, watch));
    domRemoved.push(node => eachItem(node, forget));
    eachItem(document.body, watch);
  }

  // ===========================================================================
  // Refreshing songs whose pages you open
  // ===========================================================================

  // Resolve only actual page visits. A play-button click does not change this URL.
  function songPageURL(value) {
    try {
      const url = new URL(value);
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length < 2 || parts.length > 3 || SONG_RESERVED.has(parts[0]) || SONG_SECTIONS.has(parts[1])) return null;
      if (parts.length === 3 && !/^s-[a-zA-Z0-9]+$/.test(parts[2])) return null;
      // Strip tracking/player query parameters while preserving private links.
      const result = new URL(url.pathname.replace(/\/$/, ''), 'https://soundcloud.com');
      if (url.searchParams.has('secret_token')) result.searchParams.set('secret_token', url.searchParams.get('secret_token'));
      return result.href;
    } catch { return null; }
  }
  function replaceSong(value, fresh, trackContext = false) {
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) {
      let changed = false;
      for (const item of value) changed = replaceSong(item, fresh, trackContext) || changed;
      return changed;
    }
    // Track IDs and user/playlist IDs can overlap. Never match by ID alone.
    const isTrack = (!value.kind || value.kind === 'track') && (trackContext || value.kind === 'track' || value.resource_type === 'sound'
      || (typeof value.title === 'string' && ('duration' in value || 'waveform_url' in value)));
    if (isTrack && String(value.id) === String(fresh.id)) {
      Object.assign(value, fresh);
      return true;
    }
    let changed = false;
    for (const [key, child] of Object.entries(value)) {
      changed = replaceSong(child, fresh, key === 'track' || key === 'tracks') || changed;
    }
    return changed;
  }
  // Songs whose pages you opened wait here. The saved lists are then searched
  // for all of them together, at most every SONG_SCAN_GAP: the search reads
  // every saved row, so it is not done for each page you open.
  const songRefreshes = new Map(); // Track ID -> { owner, song, clears }.
  let songScanAt = 0, songScanTimer = 0;
  function queueSongRefresh(owner, song, clears) {
    songRefreshes.set(String(song.id), { owner, song: JSON.parse(serialize(song)), clears });
    if (songScanTimer) return;
    const delay = Math.max(0, songScanAt + SONG_SCAN_GAP - Date.now());
    songScanTimer = setTimeout(() => whenIdle(runSongRefreshes, 10000), delay);
  }
  async function runSongRefreshes() {
    songScanTimer = 0;
    songScanAt = Date.now();
    const owner = account();
    const batch = new Map([...songRefreshes].filter(([, item]) => item.owner === owner));
    songRefreshes.clear();
    if (!owner || !batch.size || storageFailed) return;
    try { await updateSongs(owner, batch); } catch (error) { noteError('refreshing songs in saved lists', error); }
  }
  // Find the saved rows that mention any of the songs by searching their
  // text, without parsing anything. The cursor hands rows over one at a
  // time, so clicks can be handled in between.
  async function rowsMentioning(owner, ids) {
    const quoted = ids.size <= 16 ? [...ids].map(id => `"id":"${id}"`) : [];
    return transaction('readonly', entries => new Promise((resolve, reject) => {
      const keys = [];
      const cursor = entries.openCursor(IDBKeyRange.bound(`${owner}|`, `${owner}|\uffff`));
      cursor.onerror = () => reject(cursor.error);
      cursor.onsuccess = () => {
        const item = cursor.result;
        if (!item) return resolve(keys);
        const body = item.value?.body;
        if (typeof body === 'string' && (mentionsAny(body, ids) || quoted.some(needle => body.includes(needle)))) keys.push(item.key);
        item.continue();
      };
    }));
  }
  async function updateSongs(owner, batch) {
    const keys = await rowsMentioning(owner, new Set(batch.keys()));
    if (!keys.length || account() !== owner) return;
    await transaction('readwrite', async (entries, control) => {
      const meta = await requestResult(control.get('meta')) || initial();
      // Songs noted before the saved data was cleared are left out.
      const fresh = [...batch.values()].filter(item => item.clears === (meta.clears || 0)).map(item => item.song);
      if (!fresh.length) return;
      // Reject pre-refresh list responses without deleting any saved lists.
      meta.generation++;
      for (const key of keys) {
        const row = await requestResult(entries.get(key));
        if (!row) continue;
        let body;
        try { body = JSON.parse(row.body); } catch { continue; }
        let changed = false;
        for (const song of fresh) changed = replaceSong(body, song, row.key.includes('|trackBatch|')) || changed;
        if (!changed) continue;
        const serialized = serialize(body);
        const bytes = new TextEncoder().encode(serialized).length;
        meta.bytes += bytes - row.bytes;
        entries.put({ ...row, body: serialized, bytes });
      }
      control.put(meta, 'meta');
      stats.songUpdates += fresh.length;
    });
  }
  async function checkSongPage() {
    const owner = account();
    const url = songPageURL(location.href);
    const key = url && owner ? `${owner}|${url}` : null;
    if (key === lastVisit) return;
    lastVisit = key;
    const currentVisit = ++visit;
    if (!key || !liveAPI || storageFailed) { lastVisit = null; return; }
    const stillCurrent = () => visit === currentVisit && account() === owner && songPageURL(location.href) === url;
    try {
      // Not urgent: wait until the song's page has finished opening.
      await new Promise(resolve => whenIdle(resolve, 4000));
      if (!stillCurrent()) return;
      const snapshot = await lookup('__page_refresh__');
      if (!stillCurrent()) return;
      // The resolve endpoint is never cached, including on SPA navigation when
      // SoundCloud already has the song model and would not fetch it again.
      const response = await liveAPI.callEndpoint('resolve', {}, { url });
      const song = response?.body;
      if (!stillCurrent() || response?.status !== 200 || song?.kind !== 'track' || !song.id) return;
      queueSongRefresh(owner, song, snapshot.clears);
    } catch {
      // A failed page refresh leaves the saved metadata and playback intact.
    }
  }
  function watchSongPages() {
    for (const method of ['pushState', 'replaceState']) {
      const original = history[method];
      history[method] = function (...args) {
        const result = Reflect.apply(original, this, args);
        queueMicrotask(checkSongPage);
        return result;
      };
    }
    window.addEventListener('popstate', checkSongPage);
    window.addEventListener('load', checkSongPage, { once: true });
    document.addEventListener('DOMContentLoaded', checkSongPage, { once: true });
    queueMicrotask(checkSongPage);
  }

  // ===========================================================================
  // Play on long lists
  // ===========================================================================

  function setQueueStatus(value) {
    // Once a copy of the reader is protected, a later failure does not undo that.
    if (queueStatus === 'active' && value !== 'active') return;
    queueStatus = value;
  }

  // Zero-delay yields between batches. Nested setTimeout(0) calls are clamped
  // to at least 4 ms, which adds up on lists with thousands of songs.
  const soon = (() => {
    if (typeof MessageChannel !== 'function') {
      return task => { const timer = window.setTimeout(task, 0); return () => window.clearTimeout(timer); };
    }
    const channel = new MessageChannel();
    const tasks = new Map();
    let next = 0;
    channel.port1.onmessage = event => {
      const task = tasks.get(event.data);
      tasks.delete(event.data);
      task?.();
    };
    return task => {
      const id = ++next;
      tasks.set(id, task);
      channel.port2.postMessage(id);
      return () => tasks.delete(id);
    };
  })();

  // The native collection reader can be resumed synchronously from its own
  // data listener, once per preceding track. Queue these reentrant resumes
  // instead of adding another stack frame for each song.
  //
  // The same reader feeds SoundCloud's play queue only a little ahead of the
  // song that is playing: the queue pauses it once it has enough. Shuffle then
  // shuffles just that part. drain() keeps the reader going, ignoring those
  // pauses, until the list has no more songs, so shuffle can cover all of them.
  function guardReader(reader, factoryArgs = []) {
    if (!reader || typeof reader !== 'object' || guardedReaders.has(reader)) return reader;
    if (!['resume', 'pause', 'dispose'].every(key => typeof reader[key] === 'function')) return reader;
    guardedReaders.add(reader);
    const record = {
      n: ++readerSeq, created: Date.now(), args: summarizeArgs(factoryArgs), keys: Object.keys(reader).slice(0, 12).join(','),
      reads: 0, queuePauses: 0, disposedAfter: null, disposedInRead: false, filled: null, shuffle: isShuffling(),
    };
    readerLog.push(record);
    while (readerLog.length > 6) readerLog.shift();
    // SoundCloud's queue readers only live while the queue loads a stretch of
    // songs. If shuffle is on when one starts from your Likes, fill the whole
    // list right away. Other sources (e.g. the endless Stream) are left alone.
    record.likes = isLikesSource(factoryArgs);
    let fillFromStart = record.shuffle && record.likes;
    let disposeArgs = null;
    const resume = reader.resume;
    const pause = reader.pause;
    const dispose = reader.dispose;
    // SoundCloud's reader says when it has handed over the last song of its list.
    const isEnded = typeof reader.isEnded === 'function' ? reader.isEnded : null;
    const readerEnded = () => { try { return Boolean(isEnded && Reflect.apply(isEnded, reader, [])); } catch { return false; } };
    let running = false;
    let requested = false;
    let disposed = false;
    let returnsSelf = false;
    let cancelYield = null;
    let args = [];
    let pauseArgs = null;
    // Filling the whole queue.
    let draining = false, delivered = 0, handed = 0, pauseWanted = false;
    let pastEnough = false; // The queue already said "enough": the rest is background work.
    let idleTimer = null, capTimer = null, drainPromise = null, drainDone = null, drainStarted = 0;

    function bumpIdle() {
      clearTimeout(idleTimer);
      // Waiting on our own low-priority slice is not "SoundCloud has nothing more".
      idleTimer = setTimeout(() => (cancelYield ? bumpIdle() : finishDrain()), DRAIN_IDLE);
    }
    function beginDrain(afterEnough = false) {
      draining = true;
      pastEnough = afterEnough;
      handed = 0;
      drainStarted = Date.now();
      drainPromise = new Promise(resolve => { drainDone = resolve; });
      bumpIdle();
      capTimer = setTimeout(() => finishDrain('time limit'), DRAIN_MAX);
      return drainPromise;
    }
    function finishDrain(outcome = 'list ended') {
      if (!draining) return;
      draining = false;
      clearTimeout(idleTimer);
      clearTimeout(capTimer);
      record.filled = handed;
      drains.push({ songs: handed, seconds: Math.round((Date.now() - drainStarted) / 100) / 10, outcome: disposed ? 'queue replaced' : outcome });
      while (drains.length > 10) drains.shift();
      // Give control back the way the queue last asked for it.
      if (disposeArgs && !disposed) {
        disposed = true;
        record.disposedAfter = Date.now() - record.created;
        try { Reflect.apply(dispose, reader, disposeArgs); } catch {}
      } else if (pauseWanted && !disposed) {
        try { Reflect.apply(pause, reader, pauseArgs || []); } catch {}
      }
      pauseWanted = false;
      disposeArgs = null;
      const done = drainDone;
      drainPromise = drainDone = null;
      done?.(handed);
    }

    function pump() {
      if (running || disposed) return undefined;
      running = true;
      let first;
      let turns = 0;
      const sliceStart = performance.now();
      // Reading up to the song you clicked is on the way to playback, so it runs
      // in larger slices. Filling the rest of the queue runs in small slices at
      // low priority, and pauses whenever you click or scroll.
      const backgroundWork = draining && (pastEnough || Date.now() - drainStarted > 300);
      const budget = backgroundWork ? FILL_SLICE_MS : QUEUE_SLICE_MS;
      let endedNow = false;
      try {
        while (requested && !disposed) {
          requested = false;
          queueReadAt = sliceStart;
          delivered = 0;
          const value = Reflect.apply(resume, reader, args);
          record.reads++;
          if (turns === 0) first = value;
          if (value === reader) returnsSelf = true;
          if (draining) {
            // The queue reacted (resume or pause) to each song this reader handed
            // over: count them all (one read can hand over the whole list) and keep going.
            if (delivered > 0) { handed += delivered; requested = true; bumpIdle(); }
            // The whole list has been handed over: finish now, instead of
            // waiting DRAIN_IDLE for more (songs played meanwhile came from the
            // part shuffled before the fill, i.e. the songs around the one you clicked).
            if (readerEnded()) { endedNow = true; requested = false; }
          }
          turns++;
          if (requested && !disposed && turns >= 4
              && (performance.now() - sliceStart > budget || (backgroundWork && userBusy()))) {
            stats.deferred++;
            const next = () => { cancelYield = null; pump(); };
            cancelYield = backgroundWork ? background(next) : soon(next);
            break;
          }
        }
      } catch (error) {
        noteError('reading the list into the queue', error);
        throw error;
      } finally {
        running = false;
      }
      if (endedNow && draining && !disposed) finishDrain('list ended');
      return first;
    }

    function cancelPending() {
      requested = false;
      cancelYield?.();
      cancelYield = null;
    }

    const control = {
      get disposed() { return disposed; },
      likes: record.likes,
      drain() {
        if (disposed) return Promise.resolve(0);
        if (drainPromise) return drainPromise;
        const promise = beginDrain(true);
        // Already at the end of the list: everything is in the queue.
        if (readerEnded()) { finishDrain('list ended'); return promise; }
        requested = true;
        if (!running && !cancelYield) pump();
        return promise;
      },
    };

    const saved = ['resume', 'pause', 'dispose'].map(key => [key, Object.getOwnPropertyDescriptor(reader, key)]);
    try {
      reader.resume = function (...nextArgs) {
        if (disposed) return undefined;
        if (fillFromStart && !running) {
          fillFromStart = false;
          void beginDrain().then(songs => onQueueFilled(songs, 'play with shuffle on'));
        }
        args = nextArgs;
        requested = true;
        if (running) delivered++;
        else if (draining) bumpIdle(); // The reader continued after loading more of the list.
        pauseWanted = false;
        // A resume from inside a resume, or while a batch is pending, is queued rather than nested.
        if (running || cancelYield) return returnsSelf ? reader : undefined;
        return pump();
      };
      reader.pause = function (...nextPauseArgs) {
        record.queuePauses++;
        if (running) delivered++;
        if (draining) {
          // The queue has "enough"; while filling, keep reading anyway.
          pastEnough = true;
          pauseWanted = true;
          pauseArgs = nextPauseArgs;
          requested = true;
          if (!running && !cancelYield) pump();
          return undefined;
        }
        cancelPending();
        return Reflect.apply(pause, this, nextPauseArgs);
      };
      reader.dispose = function (...nextDisposeArgs) {
        // While filling, a dispose from inside a read means "the queue has
        // enough"; keep reading to the end of the list first.
        if (draining && running) {
          pastEnough = true;
          disposeArgs = nextDisposeArgs;
          delivered++;
          requested = true;
          return undefined;
        }
        record.disposedAfter = Date.now() - record.created;
        record.disposedInRead = running;
        disposed = true;
        cancelPending();
        finishDrain('queue replaced');
        return Reflect.apply(dispose, this, nextDisposeArgs);
      };
    } catch {
      // A frozen or locked reader keeps its native methods instead of breaking Play.
      for (const [key, descriptor] of saved) {
        try { if (descriptor) Object.defineProperty(reader, key, descriptor); else delete reader[key]; } catch {}
      }
      stats.unguarded++;
      return reader;
    }
    stats.readers++;
    // The control must live as long as the reader (which SoundCloud's queue
    // keeps): with only a WeakRef it was collected within seconds, so turning
    // shuffle on found "no queue reader open" and never filled the queue.
    controlsByReader.set(reader, control);
    if (typeof WeakRef === 'function') readerControls.add(new WeakRef(control));
    if (record.shuffle && Date.now() - lastReshuffleAt < 15000) rebuiltAfterReshuffle++;
    return reader;
  }

  // ---- Starting a song while another one is still starting ----
  // Starting a song empties SoundCloud's queue, then reads the list from the
  // top until it reaches that song. Meanwhile no song is current. Normally
  // that takes no time, but far down a long list it does (this script reads in
  // slices so that the page keeps responding). A second press in that moment
  // made SoundCloud read "the current song" of an empty queue: it stopped with
  // an error halfway, and so did every later press, in any list, until a
  // reload. For that one reading it now gets an empty stand-in instead, so the
  // new start goes through (and a player that was already stuck recovers).
  let queueReadAt = -Infinity; // When a queue reader last made progress.
  function protectPlayer(player) {
    if (!player || patched.has(player)) return Boolean(player);
    if (!['playSource', 'getCurrentQueueItem', 'stopListening'].every(name => typeof player[name] === 'function')) return false;
    patched.add(player);
    const playSource = player.playSource;
    let starting = null; // { sound, from }: the song being started.
    player.playSource = function (...args) {
      const getItem = player.getCurrentQueueItem;
      const sound = args[1] || null;
      const from = args[2]?.restoreUrl ?? null;
      if (Reflect.apply(getItem, player, [])) {
        starting = { sound, from };
        return Reflect.apply(playSource, this, args);
      }
      // The same song pressed again while the list is still being read towards
      // it: starting over would only make it take longer.
      if (sound && starting?.sound === sound && starting.from === from && performance.now() - queueReadAt < 1000) {
        stats.repeatsIgnored++;
        return undefined;
      }
      starting = { sound, from };
      // SoundCloud lets go of the old queue reader (stopListening) and then
      // reads the current song: only that one reading gets the stand-in.
      const stopListening = player.stopListening;
      let step = 'before';
      player.stopListening = function (...stopArgs) {
        if (step === 'before') step = 'next';
        return Reflect.apply(stopListening, this, stopArgs);
      };
      player.getCurrentQueueItem = function (...itemArgs) {
        const item = Reflect.apply(getItem, this, itemArgs);
        if (item || step !== 'next') return item;
        step = 'done';
        stats.startsRescued++;
        return { sound: undefined, explicit: false };
      };
      try { return Reflect.apply(playSource, this, args); } finally {
        player.stopListening = stopListening;
        player.getCurrentQueueItem = getItem;
      }
    };
    stats.playerGuarded = true;
    return true;
  }
  function patchPlayer(module, runtime) {
    const create = module.exports;
    if (typeof create !== 'function') return false;
    module.exports = function (...args) {
      const player = Reflect.apply(create, this, args);
      try { protectPlayer(player); } catch (error) { noteError('protecting the player', error); }
      return player;
    };
    // Set up late: the player already exists.
    for (const id of Object.keys(runtime?.c || {})) {
      const made = runtime.c[id]?.exports;
      try { if (made && typeof made === 'object' && typeof made.playSource === 'function' && typeof made.setInitialHistorySource === 'function') protectPlayer(made); } catch { /* Not the player. */ }
    }
    return true;
  }

  // A transparent stand-in for an exported function: same arguments, `this`,
  // `new` behavior, prototype and static properties, but readers it returns are guarded.
  function wrapFactory(original) {
    if (typeof original !== 'function' || factoryWrappers.has(original)) return original;
    const wrapper = function (...args) {
      const result = new.target
        ? Reflect.construct(original, args, new.target)
        : Reflect.apply(original, this, args);
      return guardReader(result, args);
    };
    try {
      for (const key of Reflect.ownKeys(original)) {
        if (['length', 'name', 'prototype', 'arguments', 'caller'].includes(key)) continue;
        Object.defineProperty(wrapper, key, Object.getOwnPropertyDescriptor(original, key));
      }
      if (original.prototype && typeof original.prototype === 'object') wrapper.prototype = original.prototype;
      Object.defineProperty(wrapper, 'name', { value: original.name, configurable: true });
    } catch { /* The wrapper still works without copied metadata. */ }
    factoryWrappers.add(wrapper);
    return wrapper;
  }
  function wrapGetter(getter, wrap = wrapFactory, name = '') {
    let source;
    let wrapper;
    return function () {
      const value = Reflect.apply(getter, this, []);
      if (typeof value !== 'function') return value;
      if (value !== source) {
        source = value;
        wrapper = wrap(value, name);
      }
      return wrapper;
    };
  }
  // Webpack's ES-module exports are getter-only properties that cannot be
  // replaced after the module has run. Give the module a loader whose export
  // helper wraps those getters as they are defined.
  function loaderFor(require, wrap = wrapFactory) {
    if (typeof require !== 'function' || typeof require.d !== 'function') return require;
    const define = require.d;
    const d = function (exports, name, getter) {
      if (typeof name === 'string' && typeof getter === 'function') {
        return Reflect.apply(define, this, [exports, name, wrapGetter(getter, wrap, name)]);
      }
      if (name && typeof name === 'object') {
        const definitions = {};
        for (const key of Object.keys(name)) definitions[key] = typeof name[key] === 'function' ? wrapGetter(name[key], wrap, key) : name[key];
        return Reflect.apply(define, this, [exports, definitions]);
      }
      return Reflect.apply(define, this, [exports, name, getter]);
    };
    return new Proxy(require, { get: (target, key) => (key === 'd' ? d : Reflect.get(target, key)) });
  }
  // Wrap exports that can still be changed after the module ran (plain
  // assignments, or configurable getters). Returns true if any export is protected.
  function wrapExports(exports) {
    if (!exports || (typeof exports !== 'object' && typeof exports !== 'function')) return false;
    let active = false;
    for (const name of Object.keys(exports)) {
      let descriptor;
      try { descriptor = Object.getOwnPropertyDescriptor(exports, name); } catch { continue; }
      if (!descriptor) continue;
      try {
        if (descriptor.get) {
          if (factoryWrappers.has(exports[name])) active = true;
          else if (descriptor.configurable && typeof exports[name] === 'function') {
            Object.defineProperty(exports, name, { get: wrapGetter(descriptor.get), enumerable: descriptor.enumerable, configurable: true });
            active = true;
          }
          continue;
        }
        const value = descriptor.value;
        if (typeof value !== 'function') continue;
        if (factoryWrappers.has(value)) { active = true; continue; }
        if (descriptor.writable) exports[name] = wrapFactory(value);
        else if (descriptor.configurable) Object.defineProperty(exports, name, { ...descriptor, value: wrapFactory(value) });
        else continue;
        active = true;
      } catch { /* Leave this export unchanged. */ }
    }
    return active;
  }
  function protectModule(module) {
    if (typeof module.exports === 'function') {
      module.exports = wrapFactory(module.exports);
      return true;
    }
    return wrapExports(module.exports);
  }

  // ===========================================================================
  // Finding SoundCloud's modules
  // ===========================================================================

  // Webpack modules may export the class or object directly, as `default`,
  // or as one of several named exports.
  function exported(exports, test) {
    const candidates = [exports];
    if (exports && (typeof exports === 'object' || typeof exports === 'function')) {
      for (const key of Object.keys(exports)) { try { candidates.push(exports[key]); } catch {} }
    }
    return candidates.find(value => { try { return value && test(value); } catch { return false; } });
  }
  // Every copy of SoundCloud's code loader seen on this page. Arriving from
  // some pages (e.g. Discover), SoundCloud starts a second loader that also
  // runs this script's bootstrap; remembering only the last one left the
  // script attached to a loader without SoundCloud's main code (no settings,
  // no API client, no list views: nothing worked until a reload).
  const loaders = [];
  const hooks = { boots: 0, found: {}, patched: {} };
  function addLoader(require) {
    if (typeof require !== 'function' || !require.m) return;
    if (!loaders.includes(require)) loaders.push(require);
    loader = require;
  }
  // SoundCloud's settings and Deferred type, from one loader's modules.
  const loaderDeps = new WeakMap();
  function depsIn(runtime) {
    let found = loaderDeps.get(runtime);
    if (!found) loaderDeps.set(runtime, found = { config: null, deferred: null, scanned: new WeakSet() });
    if (found.config && found.deferred) return found;
    for (const id of Object.keys(runtime.m || {})) {
      const factory = runtime.m[id];
      if (typeof factory !== 'function' || found.scanned.has(factory)) continue;
      found.scanned.add(factory);
      const text = Function.prototype.toString.call(factory);
      try {
        if (!found.config && ['api_v2_host', 'client_is_expiring', 'allowConfigOverride'].every(word => text.includes(word))) found.config = runtime(id);
        if (!found.deferred && ['deferFrom', 'mapEither', 'allTruthy'].every(word => text.includes(word))) found.deferred = runtime(id);
      } catch { /* Not loadable from this loader. */ }
      if (found.config && found.deferred) break;
    }
    return found;
  }
  // The loader that runs a module comes first, so its own settings are used.
  function dependencies(runtime) {
    for (const each of runtime ? [runtime, ...loaders.filter(other => other !== runtime)] : loaders) {
      if (config && deferred) return;
      const found = depsIn(each);
      if (!config && found.config) config = found.config;
      if (!deferred && found.deferred) deferred = found.deferred;
    }
  }
  // One factory may be present in multiple independent Webpack module tables.
  // Reuse its wrapper in each table, then check each runtime's own module cache.
  const factoryHooks = new WeakMap();
  const handledModules = new WeakSet();
  function installHook(kind, module, runtime, id) {
    if (!module || handledModules.has(module)) return false;
    handledModules.add(module);
    try {
      if (kind === 'probe') { probeModule(module, id); return false; }
      if (!applyPatch(kind, module, runtime)) {
        // A request hook may be waiting for settings or the Deferred module.
        if ((kind === 'api' || kind === 'backbone') && (!config || !deferred)) handledModules.delete(module);
        return false;
      }
      hooks.patched[kind] = (hooks.patched[kind] || 0) + 1;
      return true;
    } catch (error) {
      // A read-only export must not break SoundCloud's own module initialization.
      noteError('setting up ' + kind, error);
      return false;
    }
  }
  function lateSetup(runtime) {
    const cache = runtime.c;
    if (!cache) return;
    for (const id of Object.keys(cache)) {
      const record = factoryHooks.get(runtime.m?.[id]);
      if (!record) continue;
      const module = cache[id];
      if (!module || !(module.l || module.loaded)) continue;
      if (installHook(record.kind, module, runtime, id)) {
        hooks.lateSetups = (hooks.lateSetups || 0) + 1;
        if (record.kind === 'list') scheduleListRecovery();
      }
    }
  }
  let recoveryPending = false;
  function scheduleListRecovery() {
    if (!listViewActive || recoveryPending || hooks.rebuilt) return;
    recoveryPending = true;
    setTimeout(() => window.dispatchEvent(new Event('scroll')), 50);
    setTimeout(() => { recoveryPending = false; rebuildUntracked(); }, 700);
  }
  // Revisit cached modules after preloaded chunks have drained and when
  // dependencies arrive in another loader. Never run an unused list factory.
  let rescanPending = false;
  function scheduleLoaderCheck() {
    if (rescanPending) return;
    rescanPending = true;
    queueMicrotask(() => {
      rescanPending = false;
      for (const runtime of loaders) {
        scan(runtime.m);
        lateSetup(runtime);
      }
    });
  }
  // A list SoundCloud drew before the late setup may never register. Then ask
  // SoundCloud's router to show the current page again (as clicking its tab
  // would): the new list is made by the now set-up code. Once per page load.
  function rebuildUntracked() {
    if (!listViewActive || hooks.rebuilt) return;
    const list = document.querySelector('.collection__likesSection .lazyLoadingList__list');
    if (!list) return;
    if ([...liveViews].some(ref => ref.deref()?._listElement?.[0] === list)) return;
    const history = liveBackbone?.history;
    if (typeof history?.loadUrl !== 'function') return;
    hooks.rebuilt = 'page shown again so its list could be set up';
    try { history.loadUrl(history.fragment ?? history.getFragment?.()); } catch (error) { noteError('showing the page again after a late start', error); }
  }
  function applyPatch(kind, module, runtime) {
    if (runtime) {
      addLoader(runtime);
      // The API client is set up with the settings of the loader that runs it.
      if (kind === 'api') {
        const own = depsIn(runtime);
        if (own.config) config = own.config;
        if (own.deferred) deferred = own.deferred;
      }
    }
    dependencies(runtime);
    const exports = module.exports;
    if (kind === 'queue') {
      const active = protectModule(module);
      setQueueStatus(active ? 'active' : 'failed');
      return active;
    }
    if (kind === 'api') return patchAPI(exported(exports, value => typeof value.callEndpoint === 'function'));
    if (kind === 'backbone') return patchBackbone(exported(exports, value => typeof value.sync === 'function'));
    if (kind === 'list') return patchListView(exported(exports, value => typeof value.prototype?.getInitialDesiredLength === 'function'));
    if (kind === 'track') return patchTrack(exported(exports, value => typeof value.prototype?.getOrFetch === 'function'));
    if (kind === 'player') return patchPlayer(module, runtime);
    if (kind === 'filter') return patchFilters(exported(exports, value => typeof value.makeFilterGenerator === 'function'));
    return false;
  }
  function scan(modules) {
    for (const id of Object.keys(modules || {})) {
      const original = modules[id];
      // Read each factory's source once. SoundCloud ships thousands of modules
      // and this runs again for every chunk that loads.
      if (typeof original !== 'function') continue;
      if (inspected.has(original)) {
        const known = factoryHooks.get(original);
        if (known && original !== known.wrapped) modules[id] = known.wrapped;
        continue;
      }
      inspected.add(original);
      const text = Function.prototype.toString.call(original);
      // Modules mentioning shuffling are only looked into with detailed diagnostics on.
      const kind = SIGNATURES.find(([, words]) => words.every(word => text.includes(word)))?.[0]
        || (DEBUG && SHUFFLE_NAME.test(text) ? 'probe' : null);
      if (!kind) continue;
      const probeWrap = (value, name) => (SHUFFLE_NAME.test(name) ? probeShuffle(value, `m${id}.${name}`) : value);
      hooks.found[kind] = (hooks.found[kind] || 0) + 1;
      const wrapped = function (module, exports, require) {
        const loaderArg = kind === 'queue' ? loaderFor(require) : kind === 'probe' ? loaderFor(require, probeWrap) : require;
        const result = Reflect.apply(original, this, [module, exports, loaderArg]);
        installHook(kind, module, require, id);
        return result;
      };
      const record = { kind, wrapped };
      factoryHooks.set(original, record);
      factoryHooks.set(wrapped, record);
      inspected.add(wrapped);
      modules[id] = wrapped;
      if (kind === 'queue' && (queueStatus === 'waiting' || queueStatus === 'missing')) setQueueStatus('found');
    }
  }

  // Register a tiny Webpack 4 bootstrap. Before startup it waits in the normal
  // chunk array; after startup it executes immediately. Future module factories
  // are wrapped before the loader executes them. No network interception.
  // Whether SoundCloud's code was already running when this script started
  // (scripts are normally injected before any page code; see the diagnostics).
  hooks.start = {
    at: Math.round(performance.now()), ready: document.readyState,
    running: Array.isArray(window.webpackJsonp) && window.webpackJsonp.push !== Array.prototype.push,
    chunks: Array.isArray(window.webpackJsonp) ? window.webpackJsonp.length : 0,
  };
  const chunks = window.webpackJsonp = window.webpackJsonp || [];
  const bootId = `sc-likes-long-lists-${Date.now()}`;
  chunks.push([[bootId], { [bootId](module, exports, require) {
    hooks.boots++;
    addLoader(require);
    scan(require.m);
    lateSetup(require);
    // The runtime drains preloaded chunks directly, bypassing .push. Scan
    // once after that drain as well as before later chunks execute.
    scheduleLoaderCheck();
    const push = chunks.push;
    chunks.push = function (...payloads) {
      for (const payload of payloads) scan(payload?.[1]);
      scheduleLoaderCheck();
      return Reflect.apply(push, this, payloads);
    };
  } }, [[bootId]]]);

  startStep('song pages', () => {
    watchSongPages();
  });

  // Count overflows whether SoundCloud lets them escape or loses them in a promise.
  const OVERFLOW = /maximum call stack size exceeded|too much recursion/i;
  window.addEventListener('error', event => {
    if (OVERFLOW.test(event.message || event.error?.message || '')) stats.stackErrors++;
  });
  window.addEventListener('unhandledrejection', event => {
    if (OVERFLOW.test(String(event.reason?.message ?? event.reason ?? ''))) stats.stackErrors++;
  });
  window.setTimeout(() => {
    if (queueStatus === 'waiting') setQueueStatus('missing');
  }, 12000);

  // ---- Started too late ----
  // Normally this script starts before any of SoundCloud's code. Arriving
  // from some pages, the browser can run SoundCloud's code first (e.g. a page
  // prepared in the background); the parts this script adjusts are then
  // already set up without it, and nothing works until a reload. In that case
  // reload once, just as you would by hand - but not while music plays or
  // while you are typing or using the page (a notice says to reload instead),
  // not twice within a minute, and not in a tab you are not looking at (it
  // waits until you are).
  const LATE_RELOAD_KEY = 'sc-likes-long-lists-late-reload';
  function reloadPage() { location.reload(); }
  // The parts that matter most: the API client, list views and request
  // handling. Any found but not set up means SoundCloud already used it.
  const missingParts = () => ['api', 'list', 'backbone'].filter(kind => hooks.found[kind] && !hooks.patched[kind]);
  function checkLateStart() {
    if (!hooks.start.running) return;
    for (const runtime of loaders) {
      scan(runtime.m);
      lateSetup(runtime);
    }
    if (listViewActive) scheduleListRecovery();
    const missing = missingParts();
    if (!missing.length && (apiActive || listViewActive)) { hooks.late = ''; return; }
    const names = { api: 'API client', list: 'list views', backbone: 'request handling' };
    hooks.late = `started after SoundCloud${missing.length ? ` (${missing.map(kind => names[kind]).join(', ')} not set up)` : ''}`;
    if (document.hidden) {
      document.addEventListener('visibilitychange', () => setTimeout(checkLateStart, 500), { once: true });
      return;
    }
    const playing = playerRoot()?.querySelector('.playControl')?.classList.contains('playing');
    let last = 0;
    try { last = Number(sessionStorage.getItem(LATE_RELOAD_KEY)) || 0; } catch { /* Check that the cooldown can be written below. */ }
    // Never reload under you: not while music plays, and not while you type
    // or have just used the page.
    const busy = isEditable(document.activeElement) || (lastInputAt > 0 && performance.now() - lastInputAt < 5000);
    if (playing || busy) {
      hooks.late += playing ? ': reload the page when the music can stop' : ': reload the page when you are ready';
      toast('SoundCloud loaded before "Likes & Long Lists" could start, so its features are off on this page. Reload the page to turn them on.');
      return;
    }
    if (Date.now() - last < 60000) { hooks.late += ', again right after a reload'; return; }
    try {
      const stamp = String(Date.now());
      sessionStorage.setItem(LATE_RELOAD_KEY, stamp);
      if (sessionStorage.getItem(LATE_RELOAD_KEY) !== stamp) throw new Error('No reload cooldown');
    } catch {
      hooks.late += ', automatic reload skipped because session storage is unavailable';
      return;
    }
    reloadPage();
  }
  if (hooks.start.running) setTimeout(checkLateStart, 2500);

  // ===========================================================================
  // Panel
  // ===========================================================================

  // The panel opens with Alt+Shift+L.
  function watchPanelKeys() {
    document.addEventListener('keydown', event => {
      // Not while typing: on a Mac, Option+Shift+L types "Ò".
      if (isEditable(event.target)) return;
      if (event.altKey && event.shiftKey && (event.key === 'L' || event.key === 'l' || event.code === 'KeyL')) {
        event.preventDefault();
        void showPanel();
      }
    });
  }

  function shuffleButtonInfo() {
    const button = shuffleButton();
    if (!button) return 'not found';
    const attrs = ['class', 'aria-pressed', 'aria-checked', 'aria-label', 'title']
      .map(name => button.getAttribute(name) != null ? `${name}="${button.getAttribute(name)}"` : null).filter(Boolean).join(' ');
    return `found (${attrs}); reads as ${isShuffling(button) ? 'on' : 'off'}`;
  }
  // Diagnostics are meant to be shared: user IDs and usernames are left out.
  function maskPath(path) {
    const text = String(path);
    const first = text.split('/').filter(Boolean)[0];
    return first && !SONG_RESERVED.has(first) ? text.replace(/^\/[^/]+/, '/…') : text;
  }
  function scrubbed(text) {
    const me = account();
    const withoutMe = me ? text.replace(new RegExp(`\\b${me}\\b`, 'g'), '<you>') : text;
    return withoutMe.replace(/(\/users\/(?:soundcloud:users:)?)\d+/g, '$1<id>').replace(/soundcloud:users:\d+/g, 'soundcloud:users:<id>');
  }
  function diagnostics(info) {
    const liveReaders = [...readerControls].filter(ref => ref.deref() && !ref.deref().disposed).length;
    return scrubbed([
      `SoundCloud Likes & Long Lists 1.27.0 — ${new Date().toISOString()} — page ${maskPath(location.pathname)}`,
      `cache: ${storageFailed ? 'storage unavailable' : apiActive ? 'active' : 'waiting'}; saved ${info?.count ?? '?'} rows, ${info ? (info.bytes / 1048576).toFixed(1) : '?'} MiB; hits ${stats.hits}, server reads ${stats.misses}; refreshed in background ${stats.revalidated}; trimmed ${stats.trimmed}; songs without playback details remembered ${fieldMisses.size}${prefetchPauseUntil > Date.now() ? '; fetching ahead paused' : ''}; detailed diagnostics ${DEBUG ? 'on' : 'off'}; settings from ${layoutRunning() ? 'the Layout script' : 'this panel'}`,
      `code hooks: script started ${hooks.start.at} ms into the page (${hooks.start.ready}), SoundCloud's loader ${hooks.start.running ? `already running with ${hooks.start.chunks} chunks` : `not started (${hooks.start.chunks} chunks waiting)`}; loaders ${loaders.length} (bootstrap ran ${hooks.boots}×); found ${JSON.stringify(hooks.found)}; set up ${JSON.stringify(hooks.patched)}; settings ${config ? 'found' : 'not found'}${hooks.lateSetups ? `; set up late: ${hooks.lateSetups}` : ''}${hooks.rebuilt ? `; ${hooks.rebuilt}` : ''}${hooks.late ? `; ${hooks.late}` : ''}`,
      `startup problems: ${startupProblems.join(' | ') || 'none'}`,
      `last list: ${stats.lastList ? `${stats.lastList.pages} pages, ${stats.lastList.items} items, ${stats.lastList.ms} ms${stats.lastList.filled ? `; ${stats.lastList.filled}` : ''}` : 'none'}; views expanded ${stats.viewsExpanded}`,
      `likes check: ${stats.likes || 'not run'}; likes endpoints seen: ${[...likesEndpoints].map(([kind, name]) => `${kind}=${name}`).join(', ') || 'none'}; client id known: ${config?.get('client_id') || seenClientId ? 'yes' : 'no'}; sign-in cookie: ${oauthToken() ? 'yes' : 'no'}`,
      `full likes lists: ${[...likesLists.values()].map(list => `${list.catalog.state} ${list.catalog.saved} songs, open list ${list.next ? 'incomplete' : 'complete'}`).join(' | ') || 'none seen'}`,
      `queue fix: ${queueStatus}; readers protected ${stats.readers}, live ${liveReaders}, unprotected ${stats.unguarded}; batches ${stats.deferred}; stack errors ${stats.stackErrors}`,
      `player: ${stats.playerGuarded ? 'protected' : 'not protected'}; starts rescued ${stats.startsRescued}, repeated presses ignored ${stats.repeatsIgnored}`,
      `queue fills: ${drains.map(drain => `${drain.songs} songs in ${drain.seconds}s (${drain.outcome})`).join(' | ') || 'none'}; last fill: ${lastFill ? `${lastFill.songs} songs for "${lastFill.reason}", reshuffled ${lastFill.reshuffled ? 'yes' : 'no'}` : 'none'}`,
      `songs taken by the list on the page: ${[...liveViews].map(ref => ref.deref()).filter(view => view && !view.disposed && view.collection).map(view => { try { return `${taken(view.collection)} of ${fillableList(view.collection)?.models.length ?? '?'}`; } catch { return '?'; } }).join(' | ') || 'none seen'}`,
      `shuffle button: ${shuffleButtonInfo()}; open lists completed ${stats.listsCompleted}; reshuffles ${stats.reshuffles}; queues rebuilt right after a reshuffle ${rebuiltAfterReshuffle}`,
      `last fill note: ${lastFill?.note || 'none'}`,
      ...seamlessDiagnostics(),
      ...placeDiagnostics(),
      `filters search the artist shown: ${stats.filterArtist ? `yes (${stats.filterLists} list filter${stats.filterLists === 1 ? '' : 's'} widened so far)` : hooks.found.filter ? 'found, not set up yet' : 'SoundCloud\'s filter code not found'}`,
      `playlists by last played: ${playlistsByPlayedOn() ? 'on' : 'off'}; sorted ${sortStats.sorted}${sortStats.last ? ` (last ${sortStats.last})` : ''}${sortStats.problem ? `; last problem ${sortStats.problem}` : ''}`,
      ...listsDiagnostics(),
      `readers: ${readerLog.map(r => `#${r.n} ${new Date(r.created).toLocaleTimeString()} shuffle ${r.shuffle ? 'on' : 'off'} from likes ${r.likes ? 'yes' : 'no'} args(${r.args}) keys(${r.keys}) reads ${r.reads}, queue pauses ${r.queuePauses}, disposed ${r.disposedAfter == null ? 'no' : `after ${r.disposedAfter} ms${r.disposedInRead ? ' inside a read' : ''}`}, filled ${r.filled ?? '-'}`).join(' | ') || 'none'}`,
      `shuffle functions: ${!DEBUG ? 'not watched (detailed diagnostics are off)' : [...shuffleCalls].map(([label, entry]) => `${label} ×${entry.count} ${entry.last}`).join(' | ') || 'none called'}`,
      `next up items on page: ${document.querySelectorAll('.queue__itemWrapper, .queueItemView, .queue__item').length}`,
      `playback: instant ${stats.instantStarts}, waited ${stats.extraFetches}, prepared ${stats.prepared}; offscreen items ${Math.max(0, stats.offscreen)}`,
      `likes top-ups after page changes: ${stats.topUps}${stats.lastTopUp ? ` (last: ${stats.lastTopUp})` : ''}; added straight from the saved copy ${stats.topUpsDirect}; answered from the saved list by position ${stats.topUpsByPosition}${stats.topUpRoute ? `; last could not add directly: ${stats.topUpRoute}` : ''}${stats.topUpRequests.length ? `; requests during it: ${stats.topUpRequests.slice(0, 4).join(' | ')}` : ''}${stats.topUpSkip ? `; last not completed: ${stats.topUpSkip}` : ''}`,
      `window: lists ${stats.windowedLists}, drawn ${stats.windowDrawn}/${stats.windowTotal}, removed ${stats.windowRemoved}, rebuilds ${stats.windowRebuilds}, not windowed because: ${stats.windowSkip || '-'}; page elements now ${document.getElementsByTagName('*').length}`,
      `errors: ${recentErrors.map(error => `[${error.at}] ${error.where}: ${error.message}`).join(' | ') || 'none'}`,
    ].join('\n'));
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* Fall back below. */ }
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0;';
    document.body.append(area);
    area.select();
    let copied = false;
    try { copied = document.execCommand('copy'); } catch { /* Not available. */ }
    area.remove();
    return copied;
  }

  async function showPanel() {
    let info;
    try { info = await transaction('readonly', async (entries, control) => await requestResult(control.get('meta')) || initial()); }
    catch { storageError(); }
    const queueText = {
      waiting: 'SoundCloud has not loaded its queue module yet. It usually loads when you first press Play.',
      missing: 'SoundCloud has not loaded its queue module yet. It usually loads when you first press Play. If this still says "not found" after you press Play, this version does not recognize the current SoundCloud build.',
      found: 'The queue module was found and will be protected as soon as SoundCloud runs it.',
      active: 'Long lists are fed into the play queue in a flat loop, so Play cannot overflow the stack.',
      failed: 'The queue module loaded before it could be protected, so Play is not protected on this page. Reloading the page usually fixes this.',
    }[queueStatus];
    openPanel([
      'SoundCloud Likes & Long Lists 1.27.0',
      '',
      'SAVED LISTS',
      `Status: ${storageFailed ? 'storage unavailable; using server (tried again within a minute)' : apiActive ? 'active' : 'waiting for supported SoundCloud API'}`,
      ...(startupProblems.length ? [`Some parts could not start (everything else works): ${startupProblems.map(problem => problem.split(':')[0]).join(', ')}. Copy diagnostics for details.`] : []),
      ...(hooks.late ? [`This page loaded before the script could start, so its features are off here. ${/music/.test(hooks.late) ? 'Reload the page when the music can stop.' : 'Reloading the page will fix it.'}`] : []),
      `Saved pages/batches: ${info?.count ?? 'unknown'} · ${info ? (info.bytes / 1048576).toFixed(1) : '?'} MiB`,
      `Cache hits this page: ${stats.hits} · Server reads: ${stats.misses}`,
      `Refreshed in the background: ${stats.revalidated} · Old rows trimmed: ${stats.trimmed}`,
      `Last saved list opened: ${stats.lastList ? `${stats.lastList.pages} page(s) joined · ${stats.lastList.items} items · loaded in ${stats.lastList.ms} ms` : 'none yet'}`,
      `Last Likes check: ${stats.likes || 'not run yet'} · New likes added this page: ${stats.newLikes}`,
      '',
      'SHUFFLE',
      `Full Likes list: ${describeCatalogs()}`,
      `Queue filled for shuffle: ${lastFill ? `${lastFill.songs.toLocaleString()} songs (${lastFill.reason})` : 'not yet'} · Shuffles redone with every song: ${stats.reshuffles}`,
      `Shuffle button: ${shuffleButtonInfo()}`,
      '',
      'PLAY ON LONG LISTS',
      `Queue readers protected: ${stats.readers} · could not be protected: ${stats.unguarded} · Stack-overflow errors: ${stats.stackErrors}`,
      queueText,
      '',
      'PLAYBACK',
      `Songs that started without waiting: ${stats.instantStarts} · that had to wait: ${stats.extraFetches} · prepared in advance: ${stats.prepared}`,
      `List items off screen and skipped by the browser: ${Math.max(0, stats.offscreen)}`,
      `Filters also find songs by the artist shown (not just the uploader): ${stats.filterArtist ? 'yes' : 'not set up on this page (reload if it stays this way)'}`,
      `Likes completed after arriving from another page: ${stats.topUps}${stats.lastTopUp ? ` (last: ${stats.lastTopUp})` : ''}`,
      `Song changes: ${seamlessSummary()}`,
      `Long lists drawn as a window: ${stats.windowedLists} · songs on the page now: ${stats.windowDrawn} of ${stats.windowTotal} · removed so far: ${stats.windowRemoved}${stats.windowSkip ? ` · last long list not windowed: ${stats.windowSkip}` : ''}`,
      ...(recentErrors.length ? ['', 'RECENT PROBLEMS', ...recentErrors.slice(-5).map(error => `${error.at} · ${error.where}: ${error.message}`)] : []),
      '',
      'Shuffle on your Likes: the first time you open Likes, the rest of the list is saved in the background (one request per 200 songs, once). When you start a song from your Likes with shuffle on, SoundCloud\'s play queue is filled with the whole list and shuffle is switched off and on once, so it reshuffles with every song. Turning shuffle on in the middle of a song from your Likes takes effect from the next song you start there. Shuffling anything else is left to SoundCloud.',
      'Your whole saved list is loaded at once (so Play and shuffle cover every song). Long lists are drawn as a window: the scrollbar covers the whole list, only the songs around where you are exist on the page, and songs far away are removed to free memory and redrawn when you come back.',
      'New likes are added when you open Likes; unlikes further down stay until you use Refresh lists. Other saved lists show at once and are checked again in the background once over 15 minutes old; copies over a week old are not used. Saved data is kept under 150 MB, oldest first (your Likes are always kept). Audio and playback authorization are never saved.',
      layoutRunning()
        ? 'Getting the next song ready, ordering your playlists by last played and closing the gap between songs are set in Page layout (profile menu).'
        : `Without the SoundCloud Layout script, these are set here: getting the next song ready is ${ownSettings.preloadNext ? 'on' : 'off'}; ordering your playlists by last played is ${ownSettings.playlistsByPlayed ? 'on' : 'off'}.`,
      'Open this panel with Alt+Shift+L. If something does not work, use "Copy diagnostics" and paste the result into your report (user IDs and usernames are left out).',
    ].join('\n'), [
      ['Copy diagnostics', async panel => {
        const copied = await copyText(diagnostics(info));
        const note = panel.querySelector('[data-note]') || panel.appendChild(Object.assign(document.createElement('div'), { style: 'margin-top:10px;color:#9c9;' }));
        note.setAttribute('data-note', '');
        note.textContent = copied ? 'Diagnostics copied to the clipboard.' : 'Could not copy automatically.';
      }],
      ['Clear saved metadata', async () => { await invalidate(); await showPanel(); }],
      ['Refresh lists — reloads page', async () => { await invalidate(); location.reload(); }],
      ...(layoutRunning() ? [] : [
        [`Next song ready: turn ${ownSettings.preloadNext ? 'off' : 'on'}`, async () => { setOwnSetting('preloadNext', !ownSettings.preloadNext); await showPanel(); }],
        [`Playlists by last played: turn ${ownSettings.playlistsByPlayed ? 'off' : 'on'}`, async () => { setOwnSetting('playlistsByPlayed', !ownSettings.playlistsByPlayed); await showPanel(); }],
      ]),
      [`Detailed diagnostics: turn ${DEBUG ? 'off' : 'on'} — reloads page`, () => {
        try { if (DEBUG) localStorage.removeItem(DEBUG_KEY); else localStorage.setItem(DEBUG_KEY, '1'); } catch { /* Not available. */ }
        location.reload();
      }],
      ['Close', panel => panel.remove()],
    ]);
  }

  function mount() {
    startStep('panel shortcut', watchPanelKeys);
    startStep('watching the page', watchDom);
    startStep('list items', watchListItems);
    startStep('shuffle button', () => { watchShuffle(); setInterval(watchShuffle, 2000); });
  }
  whenReady(mount);

  // ---------------------------------------------------------------------------
  // DOM helpers (also used before the rest of the script starts)
  // ---------------------------------------------------------------------------

  function whenReady(callback) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', callback, { once: true });
    else callback();
  }
  function makeBadge() {
    const element = document.createElement('button');
    element.type = 'button';
    element.style.cssText = 'position:fixed;right:14px;bottom:112px;z-index:2147483645;padding:5px 9px;border:1px solid #666;border-radius:6px;background:#252525;color:#eee;font:12px/1.4 system-ui;cursor:pointer;';
    document.body.append(element);
    return element;
  }
  // A non-blocking panel. alert() would freeze the page while it is open.
  function openPanel(content, actions) {
    document.getElementById('sc-likes-long-lists-panel')?.remove();
    const panel = document.createElement('dialog');
    panel.id = 'sc-likes-long-lists-panel';
    panel.setAttribute('aria-label', 'SoundCloud Likes & Long Lists');
    panel.style.cssText = 'position:fixed;inset:0;margin:auto;max-width:500px;width:calc(100% - 32px);max-height:80vh;overflow:auto;background:#252525;color:#eee;border:1px solid #777;border-radius:10px;padding:24px;font:14px/1.6 system-ui;box-sizing:border-box;z-index:2147483647;';
    const text = document.createElement('div');
    text.style.whiteSpace = 'pre-line';
    text.textContent = content;
    panel.append(text);
    for (const [label, action] of actions) {
      const element = document.createElement('button');
      element.type = 'button';
      element.textContent = label;
      element.style.cssText = 'margin:16px 8px 0 0;padding:8px;background:#333;color:#fff;border:1px solid #999;border-radius:5px;font:inherit;cursor:pointer;';
      element.addEventListener('click', async () => {
        element.disabled = true;
        try { await action(panel); } catch { text.textContent += '\nThat did not work. SoundCloud will keep using the server.'; }
        finally { element.disabled = false; }
      });
      panel.append(element);
    }
    panel.addEventListener('keydown', event => { if (event.key === 'Escape') panel.remove(); });
    document.body.append(panel);
    if (typeof panel.show === 'function') panel.show(); else panel.setAttribute('open', '');
  }

  startEarly();
})();
