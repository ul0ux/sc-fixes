// ==UserScript==
// @name         SoundCloud Bottom Player Waveform
// @namespace    local.soundcloud.bottom-waveform
// @version      1.60.0
// @description  Real track waveforms in the bottom player, with SoundCloud's own seeking and live progress.
// @match        https://soundcloud.com/*
// @match        https://www.soundcloud.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @connect      soundcloud.com
// @connect      wave.sndcdn.com
// @noframes
// @license      MIT
// ==/UserScript==

// With "Harkonnen" on in "SoundCloud Layout" (and SoundCloud in dark mode),
// the waveform is drawn as fine veins growing from a line instead of bars.
// How bright, dense, tall and so on they are is set in that script's "Page
// layout" popup, under Waveform.

// Tampermonkey runs scripts in a sandbox that looks up every global name the
// slow way. The drawing uses these hundreds of thousands of times, so they are
// passed in once and are ordinary local names from there on.
((Math, Array, Number, Map, Float32Array, Float64Array, Path2D, performance, Infinity, undefined) => {
  'use strict';

  const READY = 'sc-bottom-waveform-ready';
  const LOADING = 'sc-bottom-waveform-loading';
  const HOVERING = 'sc-bottom-waveform-hovering';
  const TO_PLACEHOLDER_MS = 220; // Morph from the previous song's waveform to the placeholder.
  const TO_WAVEFORM_MS = 450;    // Morph from the placeholder to the real waveform.
  const PENDING_MS = 5000;       // After clicking a song, how long to wait for SoundCloud to switch to it.
  const PENDING_UNKNOWN_MS = 1500; // Same, when the click's song could not be identified (e.g. Next).
  // Clicks that start a song: play buttons, and playlist rows (clicked outside their links and buttons).
  const PLAY_CONTROL = '.sc-button-play, .playButton, .playableTile__playButton, [class*="__playButton"]';
  const SONG_ROW = '.trackItem, .compactTrackListItem, .trackList__item';
  const SONG_CONTAINER = '.soundList__item, .trackList__item, .badgeList__item, .soundBadgeList__item, .sound, .soundBadge, .trackItem, .compactTrackListItem, .playableTile, .queueItemView, .sound__header, .fullListenHero, .listenHero';
  const SKIP_CONTROL = '.skipControl__next, .skipControl__previous, .playControls__next, .playControls__prev';
  const RACING = 'sc-bottom-waveform-racing';
  const RACE_MS = 180; // The light's glide after a jump. While you scrub there is none.
  const PLAYER = 'sc-bottom-waveform-player';
  const HEIGHT = 38;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const CACHE_LIMIT = 20;
  const TICK_MS = 1000;       // Fallback check for track and player changes; changes are normally seen at once.
  const THEME_MS = 2000;      // Colors are re-read this often at most, unless the theme visibly changes.
  const HINT_WAIT = 600;      // How long to wait for a waveform address from the Likes & Long Lists script.
  const STORE_MAX = 2000;     // Waveforms kept between visits (about 2.4 KB each).
  const STORE_BUCKETS = 1800; // Points kept per saved waveform: all of SoundCloud's usual 1,800.
  const STORE_FORMAT = 'v2:'; // Marks waveforms saved whole; older, coarser copies are downloaded again.
  const GAP_FILL = 0.3;       // Dips narrower than about this share of a bar count as gaps between beats, not pauses.
  const SWEEP_EVERY = 200;    // Saved waveforms no index lists are removed this often (in saves).
  const FALLBACK_GRAY = 'rgba(128, 128, 128, 0.45)';
  const FALLBACK_ORANGE = '#ff5500';
  const cache = new Map();
  const colorMemo = new Map();
  let currentKey = '';
  let generation = 0;
  let samples = null;
  let wrapper = null;
  let timeline = null;
  let base = null;    // Unplayed waveform.
  let played = null;  // Played waveform, revealed with a clip as the song plays.
  let layerSignature = '';
  let lastClip = '';
  let hoverDirty = true;
  let glowLayer = null;      // The veins' glow where the light has got to (Harkonnen only).
  let needle = null;         // The point of light that marks where the song is (Harkonnen only).
  let lastProgress = 0, raceTimer = 0;
  let hoverLayer = null;     // The stretch you would jump over, shown while pointing at the waveform.
  let cursorLine = null;     // Thin line under the pointer.
  let timeTag = null;        // The time you would jump to.
  let hoverRatio = null;     // Where the pointer is along the waveform (0-1), or null.
  let hoverRect = null;
  let hoverQueued = false;
  let lastHoverClip = '';
  let observedBar = null;
  let unsupported = false;
  let wrapperWidth = 0;
  let colors = null;
  let themeCheckedAt = 0;
  let source = null;        // What is shown: { kind: 'placeholder' | 'waveform', key, samples }.
  let shown = null;         // Bar heights currently drawn (0-1), one per bar.
  let geometry = null;      // Size and colors of the current drawing.
  let shownVeined = false;  // Whether those heights were worked out for the veins.
  let morph = null;         // { from, to, start, duration } while changing shape.
  let frame = 0;
  let drawnSource = null;   // The source the drawn bars show (or are gliding towards).
  let failed = false;       // Loading failed: show SoundCloud's own bar until a retry.
  let pending = null;       // A song you just clicked, before SoundCloud switches to it.
  const inflight = new Map(); // Song -> its waveform download, so a song is never fetched twice at once.
  let loading = false;
  let attempts = 0;
  let retryAt = 0;

  // Follow SoundCloud's progress bar as it changes instead of waiting for the next poll.
  // A visible frame only needs the latest progress value. Hidden tabs
  // still publish silence information but never write canvas clip styles.
  let progressFrame = 0;
  const observer = new MutationObserver(() => {
    if (document.hidden || progressFrame) return;
    progressFrame = requestAnimationFrame(() => {
      progressFrame = 0;
      if (!document.hidden) updateProgress();
    });
  });
  // Track the player's width without forcing the browser to recalculate layout.
  const resizer = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    for (const entry of entries) {
      if (entry.target !== wrapper) continue;
      const box = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize;
      wrapperWidth = box?.inlineSize || entry.contentRect.width;
      hoverRect = null;
      if (source && !failed && !document.hidden && wrapper.closest('.playbackTimeline.is-scrubbable')) paint();
    }
  }) : null;
  // A theme switch changes classes or styles on <html> or <body>.
  const themeWatcher = new MutationObserver(records => {
    colors = null;
    if (records.some(r => r.attributeName === 'data-scl-wave')) applyLook();
    if (records.some(r => r.attributeName === 'data-scl' || r.attributeName === 'data-scl-night')) {
      reconcileAt = 0;
      scheduleBigScan();
    }
  });
  for (const element of [document.documentElement, document.body]) {
    if (element) themeWatcher.observe(element, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-scl', 'data-scl-night', 'data-scl-wave'] });
  }
  const probe = document.createElement('canvas').getContext('2d');
  // The Layout script's Harkonnen skin, which only shows in dark mode.
  // The line that follows the pointer on the song page.
  const HAND = 'linear-gradient(transparent, #d6d6d2 60%)';
  // Where the song is, in the bottom player: a small point of light on the veins'
  // line. On the big waveforms the edge between lit and dark veins shows it.
  function makeNeedle(page) {
    const needle = page.createElement('span');
    needle.className = 'sc-wf-needle';
    needle.setAttribute('aria-hidden', 'true');
    needle.append(page.createElement('i'));
    return needle;
  }
  // Shown in a row until its veins are in: the line, with a few faint strands on
  // it. They lie about where veins will be, so those grow out of something
  // that is already there. The same for every song.
  const GHOST = (() => {
    const strands = [];
    for (let strand = 0; strand < 6; strand++) {
      let path = '';
      for (let x = 0; x <= 728; x += 8) {
        const swell = 0.5 + 0.3 * Math.sin(x / 71 + 1.3) + 0.2 * Math.sin(x / 29 + 4), end = Math.min(1, x / 60, (728 - x) / 60);
        const height = strand * 3.1 * swell * end * (1 + 0.16 * Math.sin(x / (17 + strand * 5) + strand * 2));
        path += `${path ? 'L' : 'M'}${x} ${(40.5 - height).toFixed(1)}`;
      }
      strands.push(`<path d="${path}" stroke-opacity="${strand ? (0.15 - strand * 0.017).toFixed(3) : 0.3}"/>`);
    }
    const picture = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 728 60" preserveAspectRatio="none"><linearGradient id="a" gradientUnits="userSpaceOnUse" x2="728"><stop stop-color="#d6d6d2" stop-opacity="0"/><stop offset=".04" stop-color="#d6d6d2"/><stop offset=".94" stop-color="#d6d6d2"/><stop offset="1" stop-color="#d6d6d2" stop-opacity="0"/></linearGradient><g fill="none" stroke="url(#a)">${strands.join('')}</g></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(picture)}")`;
  })();
  const VEINED = 'html[data-scl~="harkonnen"][data-scl-night]';
  const BIG_READY = 'sc-big-ready';
  // The bottom player's vein climbs with the music: where it lies when all is
  // quiet and how far up it goes, in CSS pixels from the top of the drawing.
  // Their middle is the middle of the buttons and times beside it.
  const CLIMB_FOOT = 28;
  const CLIMB_TOP = 13;
  const isVeined = () => document.documentElement.matches(VEINED);

  // ---- How the veins look ----
  // Chosen in the SoundCloud Layout script, for the big waveforms and for the
  // bottom player's. It writes what differs from the usual 100 into
  // <html data-scl-wave="big.density:140 bar.light:80">, each from 0 to 200.
  // `least` and `most` are what a value of 0 and 200 multiply by.
  function readLook(text, kind) {
    const set = new Map();
    for (const [, owner, name, value] of (text || '').matchAll(/(\w+)\.(\w+):(\d+)/g)) if (owner === kind) set.set(name, Math.min(200, Number(value)));
    const big = kind === 'big';
    const factor = (name, least, most) => {
      const value = set.get(name) ?? 100;
      return value < 100 ? least + (1 - least) * value / 100 : 1 + (most - 1) * (value - 100) / 100;
    };
    const tips = set.get('tips') ?? 100;
    // How much light is left at each height, with the tips fading less or more.
    const fades = usual => {
      if (tips === 100) return usual;
      const brightest = Math.max(...usual.map(([, left]) => left)), part = Math.abs(tips - 100) / 100;
      return usual.map(([height, left]) => [height, tips < 100 ? left + (brightest - left) * part : left * (1 - 0.88 * part * height ** 0.7)]);
    };
    const look = {
      light: factor('light', 0.25, 2), rest: factor('contrast', big ? 1.61 : 2.2, 0.12),
      fall: factor('falloff', 0.1, 5), trail: factor('trail', 0, 2), glow: factor('glow', 0, 2.6), head: factor('head', 0, 1.66),
      density: factor('density', 0.3, 2.2), thick: factor('thick', 0.4, 2.2), height: factor('height', 0.35, big ? 1.22 : 1.7),
      loose: factor('loose', 0, 2.6), roots: factor('roots', 0, 1.6), tips: factor('tips', 0.25, 3),
      lit: fades(LIT_FADE), unlit: fades(UNLIT_FADE),
      // How strands grow, and what of the music the outline follows (big ones only).
      forks: factor('forks', 0, 2.1), curl: factor('curl', 0, 2.3), waves: factor('waves', 0, 3.6), lean: factor('lean', 0.26, 2.3),
      clumps: factor('clumps', 0, 2), dynamics: factor('dynamics', 0, 2), detail: factor('detail', 0, 2), sway: factor('sway', 0, 2), line: factor('line', 0, 2),
      climb: ((set.get('climb') ?? 100) - 100) / 100, // From -1 (sinks where it is loud) to 1 (climbs).
    };
    look.growth = [look.density, look.forks, look.curl, look.waves, look.clumps].join();
    look.shape = [look.growth, look.thick, look.height, look.loose, look.roots, look.lean, look.dynamics, look.detail, look.sway, look.line, look.climb].join(); // What it takes a new drawing for.
    look.tone = [look.light, look.tips].join(); // What only needs new paint.
    return look;
  }
  // Where the line lies in a big waveform (0 the top, 1 the bottom): where
  // SoundCloud has it, or down to the foot, or up towards the top.
  const lineAt = (usual, { line }) => (line === 1 ? usual : line < 1 ? usual + (0.93 - usual) * (1 - line) : usual * (1 - 0.42 * (line - 1)));
  // The rest is up to the styles below.
  function styleLook(element, kind, look) {
    for (const [name, value] of [['rest', kind === 'big' ? look.rest : 1], ['fall', look.fall], ['trail', look.trail], ['glow', look.glow], ['head', look.head]]) {
      if (value === 1) element.style.removeProperty(`--sc-${kind}-${name}`);
      else element.style.setProperty(`--sc-${kind}-${name}`, value.toFixed(3));
    }
    if (kind !== 'big') return;
    for (const [name, usual] of [['row', 0.67], ['page', 0.5]]) {
      if (look.line === 1) element.style.removeProperty(`--sc-line-${name}`);
      else element.style.setProperty(`--sc-line-${name}`, `${(lineAt(usual, look) * 100).toFixed(1)}%`);
    }
  }
  // How much of a vein's brightness is left at each height (0 the line, 1 the
  // top). The unlit part is dark already, so its peaks keep more of theirs.
  const LIT_FADE = [[0, 1], [0.25, 0.88], [0.6, 0.6], [1, 0.38]];
  const UNLIT_FADE = [[0, 0.75], [0.25, 0.8], [0.6, 0.78], [1, 0.62]];
  let lookText = null, looks = { big: readLook('', 'big'), bar: readLook('', 'bar') };

  const style = document.createElement('style');
  style.textContent = `
    .${PLAYER} > .playbackTimeline__timePassed,
    .${PLAYER} > .playbackTimeline__duration {
      flex: 0 0 5em !important;
      width: 5em;
      min-width: 5em;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .playbackTimeline__progressWrapper.${READY} {
      min-height: ${HEIGHT}px;
      box-sizing: border-box;
    }
    .${READY} > .playbackTimeline__progressBackground,
    .${READY} > .playbackTimeline__progressBar {
      opacity: 0 !important;
    }
    .${READY} > .playbackTimeline__progressHandle {
      top: calc(50% + ${Math.round(HEIGHT * 0.72 - HEIGHT / 2)}px);
      z-index: 2;
      pointer-events: none;
    }
    .sc-bottom-waveform-canvas {
      position: absolute;
      left: 0;
      top: 50%;
      transform: translateY(-50%);
      width: 100%;
      height: ${HEIGHT}px;
      pointer-events: none !important;
      display: block;
    }
    .sc-bottom-waveform-played {
      clip-path: inset(0 100% 0 0);
    }
    .sc-bottom-waveform-canvas {
      transition: opacity 350ms ease;
    }
    .${LOADING} > .sc-bottom-waveform-canvas {
      opacity: 0.5;
    }
    /* Pointing at the waveform previews the jump: the stretch between where the
       song is and where you point is drawn in faded orange, with a thin line and
       the time at the pointer. Seeking itself is still SoundCloud's own. */
    .${READY} > .sc-bottom-waveform-hover {
      clip-path: inset(0 100% 0 0);
      opacity: 0;
      transition: opacity 120ms ease;
    }
    .${HOVERING}.${READY} > .sc-bottom-waveform-hover {
      opacity: 0.42;
    }
    .sc-bottom-waveform-cursor, .sc-bottom-waveform-time {
      position: absolute;
      left: 0;
      pointer-events: none;
      opacity: 0;
      transition: opacity 120ms ease;
      z-index: 1;
    }
    .sc-bottom-waveform-cursor {
      top: calc(50% - ${HEIGHT / 2 - 15}px);
      width: 1px;
      height: ${Math.round(HEIGHT * 0.72 + HEIGHT * 0.72 * 0.26 - 15)}px;
      background: var(--sc-wf-ink, rgba(128, 128, 128, 0.7));
    }
    .sc-bottom-waveform-time {
      top: calc(50% - ${HEIGHT / 2}px);
      padding: 0 5px;
      border-radius: 3px;
      background: var(--sc-wf-accent, #ff5500);
      color: #fff;
      font: 600 10px/15px system-ui, -apple-system, "Segoe UI", sans-serif;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.02em;
      white-space: nowrap;
    }
    .${HOVERING}.${READY} > .sc-bottom-waveform-cursor,
    .${HOVERING}.${READY} > .sc-bottom-waveform-time {
      opacity: 1;
    }
    /* The times take only the room they need, so both sit equally far from the
       waveform. Their digits are all one width, so nothing shifts as they run. */
    ${VEINED} .${PLAYER} > :is(.playbackTimeline__timePassed, .playbackTimeline__duration) { flex: 0 0 auto !important; width: auto; min-width: 2.3em; }
    ${VEINED} .sc-bottom-waveform-cursor { top: calc(50% + ${CLIMB_TOP - HEIGHT / 2 - 2}px); height: ${CLIMB_FOOT - CLIMB_TOP + 2}px; }
    /* The playhead rides on the vein. */
    ${VEINED} .${READY} > .playbackTimeline__progressHandle { top: calc(50% + ${CLIMB_FOOT - HEIGHT / 2}px); }
    ${VEINED} .sc-bottom-waveform-time {
      top: calc(50% - 26px); font-weight: 400; letter-spacing: 0; /* The threads fade out behind the time. */
      background: linear-gradient(90deg, transparent, #000 25%, #000 75%, transparent) !important;
    }
    /* Light in a fibre. What is to come is dark glass; the light has a soft,
       glowing front instead of a cut, which has all but faded where the song is. */
    @property --sc-wf-at { syntax: '<percentage>'; inherits: true; initial-value: 0%; }
    .sc-bottom-waveform-glow { display: none; }
    ${VEINED} .${RACING} { transition: --sc-wf-at ${RACE_MS}ms cubic-bezier(.2, .8, .2, 1), --sc-wf-now ${RACE_MS}ms cubic-bezier(.2, .8, .2, 1); }
    ${VEINED} .${READY} > .sc-bottom-waveform-played {
      /* What was played long ago cools down a little. */
      --lit: linear-gradient(90deg, rgb(0 0 0 / calc(1 - 0.5 * var(--sc-bar-trail, 1))) calc(var(--sc-wf-at) - max(62%, 160px * var(--sc-bar-fall, 1))), rgb(0 0 0 / calc(1 - 0.4 * var(--sc-bar-trail, 1))) calc(var(--sc-wf-at) - max(42%, 120px * var(--sc-bar-fall, 1))), rgb(0 0 0 / calc(1 - 0.22 * var(--sc-bar-trail, 1))) calc(var(--sc-wf-at) - max(18%, 92px * var(--sc-bar-fall, 1))), #000 calc(var(--sc-wf-at) - 30px * var(--sc-bar-fall, 1)), rgb(0 0 0 / 84%) calc(var(--sc-wf-at) - 15px * var(--sc-bar-fall, 1)), rgb(0 0 0 / 40%) calc(var(--sc-wf-at) - 2px * var(--sc-bar-fall, 1)), rgb(0 0 0 / 9%) calc(var(--sc-wf-at) + 5px * (.5 + .5 * var(--sc-bar-fall, 1))), transparent calc(var(--sc-wf-at) + 9px * (.5 + .5 * var(--sc-bar-fall, 1))));
      clip-path: none !important; -webkit-mask-image: var(--lit); mask-image: var(--lit);
    }
    ${VEINED} .${READY} > .sc-bottom-waveform-glow {
      --front: linear-gradient(90deg, transparent calc(var(--sc-wf-at) - 84px * var(--sc-bar-fall, 1)), rgb(0 0 0 / 30%) calc(var(--sc-wf-at) - 36px * var(--sc-bar-fall, 1)), #000 calc(var(--sc-wf-at) - 9px * var(--sc-bar-fall, 1)), rgb(0 0 0 / 60%) calc(var(--sc-wf-at) - 1px * var(--sc-bar-fall, 1)), rgb(0 0 0 / 12%) calc(var(--sc-wf-at) + 5px * (.5 + .5 * var(--sc-bar-fall, 1))), transparent calc(var(--sc-wf-at) + 9px * (.5 + .5 * var(--sc-bar-fall, 1))));
      display: block; opacity: calc(.38 * var(--sc-bar-glow, 1)); filter: blur(2px);
      -webkit-mask-image: var(--front); mask-image: var(--front);
    }
    @property --sc-wf-now { syntax: '<percentage>'; inherits: true; initial-value: 0%; }
    ${VEINED} .${READY}:not(.${LOADING}) > .sc-wf-needle { display: block; top: calc(50% + ${CLIMB_FOOT - HEIGHT / 2}px); left: var(--sc-wf-now); } /* Its height follows the vein: see placeNeedle. */
    ${VEINED} .${RACING} > .sc-wf-needle { transition: top ${RACE_MS}ms cubic-bezier(.2, .8, .2, 1); }
    /* It takes the place of SoundCloud's round handle. */
    ${VEINED} .${READY}:not(.${LOADING}) > .playbackTimeline__progressHandle { opacity: 0 !important; }
    @media (prefers-reduced-motion: reduce) {
      ${VEINED} .${RACING}, ${VEINED} .${RACING} > .sc-wf-needle { transition: none; }
    }
    /* The big waveforms. */
    .sc-big { display: none; position: absolute; inset: 0; width: 100% !important; height: 100% !important; pointer-events: none; opacity: 0; transition: opacity 220ms ease-out; }
    ${VEINED} .sc-big { display: block; filter: none !important; } /* Gray already: a filter would cost a drawing pass for each, in every frame. */
    /* The mark for where the song is. */
    .sc-wf-needle { display: none; position: absolute; left: var(--sc-wf-at); width: 0; pointer-events: none; contain: layout style; }
    /* A small point of light. */
    .sc-wf-needle > i {
      opacity: calc(.6 * var(--sc-bar-head, 1)); position: absolute; top: -12px; left: -24px; width: 48px; height: 24px;
      background:
        radial-gradient(circle 1.7px at 50% 50%, #d6d6d2 60%, rgb(214 214 210 / 40%) 80%, transparent),
        radial-gradient(circle 8px at 50% 50%, rgb(214 214 210 / 30%), rgb(214 214 210 / 9%) 50%, transparent);
    }
    /* What is still to come of the playing song steps back. */
    ${VEINED} .sc-big-playing.${BIG_READY} > .sc-big-base { opacity: calc(.62 * var(--sc-big-rest, 1)); }
    ${VEINED} .sc-big-frame.sc-big-playing.${BIG_READY} > .sc-big-base { opacity: calc(.74 * var(--sc-big-rest, 1)); } /* Finer strands need less dimming. */
    ${VEINED} .${BIG_READY} > .sc-big-base, ${VEINED} .sc-big-playing > .sc-big { opacity: 1; }
    ${VEINED} .${BIG_READY} > .waveform__scene > canvas:first-of-type { opacity: 0 !important; }
    /* Until the veins are in, a faint outline is shown and never SoundCloud's bars (unless they cannot be read). */
    ${VEINED} :is(.sound__waveform, .fullHero__waveform) .waveform:not(.sc-big-plain) > .waveform__scene > canvas:first-of-type { opacity: 0 !important; filter: none !important; -webkit-mask: none !important; mask: none !important; }
    ${VEINED} :is(.sound__waveform, .fullHero__waveform) .waveform::before {
      content: ""; position: absolute; inset: 0; pointer-events: none; transform: translateY(calc(var(--sc-line-row, 67%) - 67%));
      background: ${GHOST} 0 0 / 100% 100% no-repeat; transition: opacity 240ms ease, visibility 0s;
    }
    ${VEINED} :is(.sound__waveform, .fullHero__waveform) .waveform:is(.sc-big-plain, .${BIG_READY})::before { opacity: 0; visibility: hidden; transition: opacity 240ms ease, visibility 0s 240ms; }
    /* Veins that come in while you look grow up from the line. */
    ${VEINED} .sc-big-arriving > .sc-big { transform-origin: 50% var(--sc-line-row, 67%); animation: sc-big-grow 320ms cubic-bezier(.16, 1, .3, 1); }
    @keyframes sc-big-grow { from { opacity: 0; transform: scaleY(.3); } }
    ${VEINED} :is(.waveform, [data-scl-wave-preview]) > .sc-big-lit {
      --lit: linear-gradient(90deg, rgb(0 0 0 / calc(1 - 0.4 * var(--sc-big-trail, 1))) calc(var(--sc-wf-at) - max(62%, 140px * var(--sc-big-fall, 1))), rgb(0 0 0 / calc(1 - 0.3 * var(--sc-big-trail, 1))) calc(var(--sc-wf-at) - max(42%, 100px * var(--sc-big-fall, 1))), rgb(0 0 0 / calc(1 - 0.1 * var(--sc-big-trail, 1))) calc(var(--sc-wf-at) - max(24%, 60px * var(--sc-big-fall, 1))), #000 calc(var(--sc-wf-at) - max(12%, 26px * var(--sc-big-fall, 1))), #000 calc(var(--sc-wf-at) - 25px * var(--sc-big-fall, 1)), rgb(0 0 0 / 84%) calc(var(--sc-wf-at) - 13px * var(--sc-big-fall, 1)), rgb(0 0 0 / 36%) calc(var(--sc-wf-at) - 3px * var(--sc-big-fall, 1)), rgb(0 0 0 / 10%) calc(var(--sc-wf-at) + 2px * (.5 + .5 * var(--sc-big-fall, 1))), transparent calc(var(--sc-wf-at) + 5px * (.5 + .5 * var(--sc-big-fall, 1))));
      -webkit-mask-image: var(--lit); mask-image: var(--lit);
    }
    @media (prefers-reduced-motion: reduce) {
      ${VEINED} .${RACING} { transition: none; }
      ${VEINED} .sc-big-arriving > .sc-big { animation: none; }
      .sc-bottom-waveform-canvas, .sc-bottom-waveform-cursor, .sc-bottom-waveform-time { transition: none; }
    }
  `;
  document.head.append(style);

  // SoundCloud's rebuilt pages (the new song page, for one) are a separate site
  // shown in a frame. Their waveform is an SVG of bars in a slider; the element
  // around that slider is treated like any other big waveform here.
  const FRAMED = 'html[data-scl-veins]';
  const FRAME_WAVE = '[role="slider"]:has(> svg clipPath)';
  const FRAME_STYLES = `
    @property --sc-wf-at { syntax: '<percentage>'; inherits: true; initial-value: 0%; }
    ${style.textContent.slice(style.textContent.indexOf('.sc-big { display: none;'), style.textContent.indexOf('@media (prefers-reduced-motion', style.textContent.indexOf('.sc-big { display: none;')))
      .replaceAll(VEINED, FRAMED).replaceAll(':is(.waveform, [data-scl-wave-preview]) >', '.sc-big-frame >').replaceAll('.waveform >', '.sc-big-frame >')}
    ${FRAMED} .${RACING} { transition: --sc-wf-at ${RACE_MS}ms cubic-bezier(.2, .8, .2, 1), --sc-wf-now ${RACE_MS}ms cubic-bezier(.2, .8, .2, 1); }
    /* Its bars, line and marker make way; the slider itself stays on top and works as before. */
    ${FRAMED} :not(.sc-big-plain) > ${FRAME_WAVE} > :is(svg, [role="presentation"]) { opacity: 0 !important; }
    ${FRAMED} .sc-big-hand { position: absolute; top: calc(var(--sc-line-page, 50%) - 38%); height: 38%; left: 0; width: 1px; background: ${HAND}; opacity: 0; pointer-events: none; transition: opacity 120ms ease; }
    ${FRAMED} :not(.sc-big-plain):hover > .sc-big-hand { opacity: .7; }
    /* A song that is loud to its last second ends softly. */
    ${FRAMED} .sc-big-frame > .sc-big-base { -webkit-mask-image: linear-gradient(90deg, #000 95%, transparent); mask-image: linear-gradient(90deg, #000 95%, transparent); }
    html:not([data-scl-veins]) :is(.sc-big, .sc-big-hand) { display: none; }
    @media (prefers-reduced-motion: reduce) { ${FRAMED} .${RACING} { transition: none; } }
  `;

  function trackKey(value) {
    try {
      const url = new URL(value, location.origin);
      if (!['soundcloud.com', 'www.soundcloud.com'].includes(url.hostname)
          || url.protocol !== 'https:') return '';
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts.length < 2 || parts.length > 3
          || (parts.length === 3 && !parts[2].startsWith('s-'))) return '';
      // Preserve private-track secret links, but discard tracking parameters.
      const secret = url.searchParams.get('secret_token');
      return `https://soundcloud.com/${parts.join('/')}${secret ? `?secret_token=${encodeURIComponent(secret)}` : ''}`;
    } catch {
      return '';
    }
  }

  // "artist/track" for any form of a track link, with or without a secret segment.
  function trackPath(value) {
    const key = trackKey(value);
    return key ? new URL(key).pathname.split('/').filter(Boolean).slice(0, 2).join('/').toLowerCase() : '';
  }

  // The bottom player, found once and reused. It sits at the very end of the
  // page, so searching the whole page for anything in it means walking past
  // every song drawn above it, several times a second.
  let cachedPlayer = null, playerLookedAt = 0;
  function player() {
    if (cachedPlayer?.isConnected) return cachedPlayer;
    if (Date.now() - playerLookedAt < 1000) return null;
    playerLookedAt = Date.now();
    cachedPlayer = document.querySelector('.playControls');
    return cachedPlayer;
  }
  // Search inside the player (or, before it exists, the page).
  function inPlayer(selector) {
    return (player() || document).querySelector(selector);
  }
  let lastTrackHref, lastTrackKey = '';
  function activeTrack() {
    const href = inPlayer('.playbackSoundBadge__titleLink')?.getAttribute('href');
    if (lastTrackHref !== href) {
      lastTrackHref = href;
      lastTrackKey = href ? trackKey(href) : '';
    }
    return lastTrackKey;
  }

  function request(url, anonymous = false) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'GET', url, anonymous, timeout: 15000,
        onload(response) {
          if (response.status >= 200 && response.status < 300) {
            resolve({ text: response.responseText, url: response.finalUrl || url });
          } else reject(new Error(`Request failed (${response.status})`));
        },
        onerror: () => reject(new Error('Network error')),
        ontimeout: () => reject(new Error('Request timed out')),
        onabort: () => reject(new Error('Request cancelled')),
      });
    });
  }

  // Extract the JSON array that starts at `start`, ignoring any code after it.
  function jsonArray(text, start) {
    if (text[start] !== '[') return null;
    let depth = 0, inString = false, escaped = false;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (inString) {
        if (escaped) escaped = false;
        else if (char === '\\') escaped = true;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === '[' || char === '{') depth++;
      else if (char === ']' || char === '}') {
        depth--;
        if (depth === 0) return text.slice(start, index + 1);
      }
    }
    return null;
  }

  function findTrack(html, urls) {
    const wanted = new Set(urls.map(trackPath).filter(Boolean));
    for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
      const script = match[1];
      const marker = /(?:window\.)?__sc_hydration\s*=\s*/.exec(script);
      if (!marker) continue;
      try {
        const json = jsonArray(script, marker.index + marker[0].length);
        const entries = json ? JSON.parse(json) : null;
        if (!Array.isArray(entries)) continue;
        const track = entries.filter(entry => entry?.hydratable === 'sound').map(entry => entry.data)
          .find(item => item?.waveform_url && wanted.has(trackPath(item.permalink_url)));
        if (track) return track;
      } catch { /* An unrelated or incomplete hydration script is not track data. */ }
    }
    throw new Error('Track waveform unavailable');
  }

  function waveformURL(value) {
    const url = new URL(value);
    // Some tracks point at the PNG rendering. The same waveform is also served as JSON.
    if (url.hostname === 'wave.sndcdn.com' && url.pathname.endsWith('.png')) {
      url.pathname = url.pathname.replace(/\.png$/, '.json');
    }
    if (url.protocol !== 'https:' || url.hostname !== 'wave.sndcdn.com' || !url.pathname.endsWith('.json')) {
      throw new Error('Unsupported waveform URL');
    }
    return url.href;
  }

  function validateSamples(data) {
    if (!Array.isArray(data?.samples) || data.samples.length < 2 || data.samples.length > 100000
        || !data.samples.every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
      throw new Error('Invalid waveform data');
    }
    const peak = data.samples.reduce((max, value) => Math.max(max, value), 1);
    const scale = Math.max(peak, Number(data.height) || 0);
    return data.samples.map(value => value / scale);
  }

  // The waveform address published by the Likes & Long Lists script for the
  // song that is starting. Avoids downloading the song's whole web page.
  function hintElement() {
    return document.getElementById('sc-waveform-hints');
  }
  function waveformHint(key) {
    const path = trackPath(key);
    try {
      const hints = JSON.parse(hintElement()?.textContent || '[]');
      const hint = Array.isArray(hints) ? hints.find(item => item?.path === path) : null;
      return typeof hint?.waveform === 'string' ? hint.waveform : null;
    } catch {
      return null;
    }
  }

  // Waveforms kept between visits, one byte per point. Kept whole: shrinking
  // them (as older versions did, to 1,000 peaks) smoothed short pauses away.
  const canStore = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
  function encodeSamples(values) {
    // Longer waveforms are reduced the same way the bars are, keeping their pauses.
    const kept = values.length > STORE_BUCKETS ? waveformHeights(values, STORE_BUCKETS) : values;
    let binary = '';
    for (let index = 0; index < kept.length; index++) {
      binary += String.fromCharCode(Math.round(Math.max(0, Math.min(1, kept[index] || 0)) * 255));
    }
    return STORE_FORMAT + btoa(binary);
  }
  function decodeSamples(text) {
    // Saved by an older version, at a coarser resolution: download it again.
    if (!text.startsWith(STORE_FORMAT)) return null;
    const binary = atob(text.slice(STORE_FORMAT.length));
    if (binary.length < 2) return null;
    const values = new Array(binary.length);
    for (let index = 0; index < binary.length; index++) values[index] = binary.charCodeAt(index) / 255;
    return values;
  }
  function storedSamples(key) {
    const path = trackPath(key);
    if (!canStore || !path) return null;
    try {
      const text = GM_getValue(`wf:${path}`, null);
      return typeof text === 'string' ? decodeSamples(text) : null;
    } catch {
      return null;
    }
  }
  function storeSamples(key, values) {
    const path = trackPath(key);
    if (!canStore || !path) return;
    try {
      GM_setValue(`wf:${path}`, encodeSamples(values));
      const index = GM_getValue('wf-index', []);
      const order = (Array.isArray(index) ? index : []).filter(item => item !== path);
      order.push(path);
      while (order.length > STORE_MAX) {
        const evicted = order.shift();
        if (typeof GM_deleteValue === 'function') GM_deleteValue(`wf:${evicted}`);
      }
      GM_setValue('wf-index', order);
      sweepOrphans(order);
    } catch { /* Keeping it for this visit only is fine. */ }
  }
  // Two tabs saving at the same moment can each write the index without the
  // other's song, leaving a saved waveform that no index lists (and so is
  // never removed). Now and then (on the first save of a visit, then every
  // SWEEP_EVERY saves), those are removed; a song removed by mistake is
  // simply downloaded again.
  let savesSinceSweep = Infinity;
  function sweepOrphans(order) {
    if (typeof GM_listValues !== 'function' || typeof GM_deleteValue !== 'function') return;
    if (++savesSinceSweep < SWEEP_EVERY) return;
    savesSinceSweep = 0;
    const listed = new Set(order.map(path => `wf:${path}`));
    for (const name of GM_listValues()) {
      if (typeof name === 'string' && name.startsWith('wf:') && !listed.has(name)) GM_deleteValue(name);
    }
  }

  async function downloadWaveform(key) {
    const sources = [];
    const hint = waveformHint(key);
    if (hint) sources.push(async () => hint);
    sources.push(async () => {
      const page = await request(key);
      return findTrack(page.text, [key, page.url]).waveform_url;
    });
    let failure;
    for (const source of sources) {
      try {
        const address = waveformURL(await source());
        return validateSamples(JSON.parse((await request(address, true)).text));
      } catch (error) {
        failure = error;
      }
    }
    throw failure;
  }

  function remember(key, values) {
    cache.delete(key);
    cache.set(key, values);
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value);
  }
  function waitForHint(key, ms) {
    return new Promise(resolve => {
      const until = Date.now() + ms;
      const check = () => (waveformHint(key) || Date.now() >= until ? resolve() : setTimeout(check, 50));
      check();
    });
  }
  // The song's waveform from memory, from the saved copy, or downloaded.
  // Started as early as the click, and shared with the normal load after it.
  function fetchSamples(key) {
    const known = cache.get(key) || storedSamples(key);
    if (known) { remember(key, known); return Promise.resolve(known); }
    if (inflight.has(key)) return inflight.get(key);
    const promise = (async () => {
      // Give the Likes & Long Lists script a moment to publish this song's
      // waveform address, if it is installed, before downloading the page.
      if (hintElement()) await waitForHint(key, HINT_WAIT);
      const values = await downloadWaveform(key);
      storeSamples(key, values);
      remember(key, values);
      return values;
    })().finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
  }

  async function loadTrack(key, token) {
    loading = true;
    attempts++;
    try {
      const result = await fetchSamples(key);
      // Track changes can finish loading out of order.
      if (token !== generation || activeTrack() !== key) return;
      samples = result;
      failed = false;
      setSource({ kind: 'waveform', key, samples: result });
      tick();
    } catch {
      if (token === generation) {
        retryAt = Date.now() + 30000;
        // Show SoundCloud's own timeline while the waveform cannot be loaded.
        failed = true;
        queueMicrotask(tick);
      }
    } finally {
      if (token === generation) loading = false;
    }
  }

  // A color the canvas accepts, or the fallback for invalid or fully transparent values.
  function usableColor(value, fallback) {
    const memoKey = `${value}|${fallback}`;
    if (colorMemo.has(memoKey)) return colorMemo.get(memoKey);
    let result = fallback;
    if (probe && value) {
      probe.fillStyle = '#010203';
      probe.fillStyle = value;
      const normalized = String(probe.fillStyle);
      const invalid = normalized === '#010203' && value.trim().toLowerCase() !== '#010203';
      const transparent = /^rgba\(.*,\s*0(?:\.0+)?\)$/.test(normalized);
      if (!invalid && !transparent) result = value;
    }
    if (colorMemo.size > 50) colorMemo.clear();
    colorMemo.set(memoKey, result);
    return result;
  }

  // A color as [r, g, b, a], via the canvas (which accepts any CSS color).
  function rgba(color) {
    if (!probe) return [128, 128, 128, 1];
    probe.fillStyle = '#000000';
    probe.fillStyle = color;
    const value = String(probe.fillStyle);
    if (value.startsWith('#')) return [1, 3, 5].map(index => parseInt(value.slice(index, index + 2), 16)).concat(1);
    const parts = value.match(/[\d.]+/g)?.map(Number) || [128, 128, 128, 1];
    return [parts[0], parts[1], parts[2], parts[3] ?? 1];
  }
  function themeColors(bar) {
    const styles = getComputedStyle(wrapper);
    const text = styles.color.match(/\d+(?:\.\d+)?/g);
    const textGray = text && text.length >= 3 ? `rgba(${text[0]}, ${text[1]}, ${text[2]}, 0.45)` : FALLBACK_GRAY;
    const primary = styles.getPropertyValue('--primary-rgb').trim();
    const gray = usableColor(primary ? `rgba(${primary}, 0.45)` : '', usableColor(textGray, FALLBACK_GRAY));
    const orange = usableColor(getComputedStyle(bar).backgroundColor, FALLBACK_ORANGE);
    // The played bars get a little depth: the accent at the bottom, a lighter
    // tone of it at the top.
    const [r, g, b] = rgba(orange);
    const lift = value => Math.round(value + (255 - value) * 0.28);
    const [ir, ig, ib] = rgba(gray);
    const veined = isVeined();
    return {
      veined,
      // Threads cover far less than bars, so what is to come can stay faint.
      gray: veined ? `rgba(${ir}, ${ig}, ${ib}, 0.41)` : gray,
      orange,
      highlight: `rgb(${lift(r)}, ${lift(g)}, ${lift(b)})`,
      ink: `rgba(${ir}, ${ig}, ${ib}, 0.75)`,
    };
  }

  function detach() {
    observer.disconnect();
    cancelAnimationFrame(progressFrame);
    progressFrame = 0;
    observedBar = null;
    cancelAnimationFrame(frame);
    frame = 0;
    // Finish a glide in progress, so a rebuilt player continues from its end.
    if (morph) { shown = morph.to; veinMix = glideVeins(morph.veins, morph.seed, 1); morph = null; }
    wrapper?.classList.remove(READY, LOADING);
    timeline?.classList.remove(PLAYER);
    timeline = null;
    wrapper?.classList.remove(HOVERING);
    base?.remove();
    played?.remove();
    hoverLayer?.remove();
    cursorLine?.remove();
    timeTag?.remove();
    glowLayer?.remove();
    needle?.remove();
    lastNow = '';
    base = played = hoverLayer = cursorLine = timeTag = glowLayer = needle = null;
    geometry = null;
    hoverRatio = hoverRect = null;
    hoverDirty = true;
    layerSignature = lastClip = lastHoverClip = '';
  }

  function progressRatio(bar) {
    // SoundCloud normally sets the bar's width as a percentage; read it without forcing layout.
    const inline = bar.style.width.trim();
    if (inline.endsWith('%')) {
      const percent = parseFloat(inline);
      if (Number.isFinite(percent)) return Math.max(0, Math.min(1, percent / 100));
    }
    const width = wrapperWidth || wrapper.getBoundingClientRect().width;
    // While you scrub it is in pixels.
    if (inline.endsWith('px') && width > 0) return Math.max(0, Math.min(1, parseFloat(inline) / width));
    return width > 0 ? Math.max(0, Math.min(1, bar.getBoundingClientRect().width / width)) : 0;
  }

  let lastNow = '';
  let scrubbing = false, scrubbed = -Infinity; // Dragging along the player's waveform, and when that last was.
  function updateProgress() {
    if (!wrapper || !played?.isConnected || !observedBar?.isConnected) return;
    const progress = progressRatio(observedBar);
    const pointing = hoverRatio !== null && wrapper.classList.contains(HOVERING) ? hoverRatio : null;
    // Pointing behind the playhead: what you would skip back over fades out.
    const playedTo = pointing === null ? progress : Math.min(progress, pointing);
    const clip = `inset(0 ${((1 - playedTo) * 100).toFixed(2)}% 0 0)`;
    if (clip !== lastClip) {
      played.style.clipPath = clip;
      lastClip = clip;
      // The light's front, for the styles above. After a jump it races there.
      // While you scrub, and just after, it stays right under the pointer.
      if (timeline?.classList.contains('is-dragging')) scrubbed = performance.now();
      const direct = scrubbing || performance.now() - scrubbed < 400;
      const racing = !direct && Math.abs(progress - lastProgress) > 0.015;
      if (direct) wrapper.classList.remove(RACING);
      else if (racing && geometry?.veined) {
        wrapper.classList.add(RACING);
        clearTimeout(raceTimer);
        raceTimer = setTimeout(() => wrapper?.classList.remove(RACING), RACE_MS + 60);
      }
      wrapper.style.setProperty('--sc-wf-at', `${(playedTo * 100).toFixed(2)}%`);
      moveBig(progress, racing, direct);
      lastProgress = progress;
    }
    // The light stays with the song, also while you point at an earlier spot.
    const nowAt = `${(progress * 100).toFixed(2)}%`;
    if (nowAt !== lastNow) { wrapper.style.setProperty('--sc-wf-now', (lastNow = nowAt)); placeNeedle(progress); }
    if (hoverLayer) {
      if (pointing !== null && hoverDirty) copyHover();
      if (pointing === null && lastHoverClip === 'inset(0 100.00% 0 0.00%)') return;
      const from = pointing === null ? 0 : Math.min(progress, pointing);
      const to = pointing === null ? 0 : Math.max(progress, pointing);
      const hoverClip = `inset(0 ${((1 - to) * 100).toFixed(2)}% 0 ${(from * 100).toFixed(2)}%)`;
      if (hoverClip !== lastHoverClip) {
        hoverLayer.style.clipPath = hoverClip;
        lastHoverClip = hoverClip;
      }
    }
  }

  // ---- Pointing at the waveform ----
  // Seconds shown by one of the player's clocks; negative when it shows the
  // time remaining ("-2:31").
  function clockSeconds(element) {
    const text = element?.querySelector('[aria-hidden="true"]')?.textContent || element?.textContent || '';
    const match = text.match(/(-)?((?:\d+:)?\d+:\d{2})/);
    if (!match) return NaN;
    const seconds = match[2].split(':').reduce((total, value) => total * 60 + Number(value), 0);
    return match[1] ? -seconds : seconds;
  }
  // The song's length, also when SoundCloud shows the time remaining instead.
  let durationKey, durationAt = -Infinity, durationValue;
  function songLength() {
    const now = performance.now();
    if (durationKey === currentKey && now - durationAt < 250 && durationValue > 0) return durationValue;
    durationAt = now;
    durationKey = currentKey;
    return durationValue = readSongLength();
  }
  function readSongLength() {
    const shown = clockSeconds(inPlayer('.playbackTimeline__duration'));
    if (!(shown < 0)) return shown;
    return clockSeconds(inPlayer('.playbackTimeline__timePassed')) - shown;
  }
  function clockText(seconds) {
    const total = Math.max(0, Math.round(seconds));
    const hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60, rest = String(total % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
  }
  function renderHover() {
    hoverQueued = false;
    if (!wrapper || !played?.isConnected) return;
    const on = hoverRatio !== null && source?.kind === 'waveform';
    wrapper.classList.toggle(HOVERING, on);
    updateProgress();
    if (!on || !cursorLine || !timeTag) return;
    const width = hoverRect?.width || wrapperWidth;
    const x = hoverRatio * width;
    cursorLine.style.transform = `translateX(${Math.round(x)}px)`;
    const length = songLength();
    const text = Number.isFinite(length) && length > 0 ? clockText(hoverRatio * length) : '';
    if (timeTag.textContent !== text) timeTag.textContent = text;
    timeTag.style.display = text ? '' : 'none';
    // Keep the tag inside the waveform without measuring it (digits are fixed-width).
    const half = (text.length * 6.2 + 10) / 2;
    timeTag.style.transform = `translateX(${Math.round(Math.max(0, Math.min(width - 2 * half, x - half)))}px)`;
  }
  function scheduleHover() {
    if (hoverQueued) return;
    hoverQueued = true;
    requestAnimationFrame(renderHover);
  }
  const hoverWatched = new WeakSet();
  function watchHover(target) {
    if (!target || hoverWatched.has(target)) return;
    hoverWatched.add(target);
    target.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse' || target !== wrapper) return;
      // Measured once per visit of the pointer, not on every move.
      if (!hoverRect) hoverRect = target.getBoundingClientRect();
      if (!hoverRect.width) return;
      hoverRatio = Math.max(0, Math.min(1, (event.clientX - hoverRect.left) / hoverRect.width));
      scheduleHover();
    }, { passive: true });
    target.addEventListener('pointerdown', event => {
      if (event.button === 0 && target === wrapper) { scrubbing = true; scrubbed = performance.now(); }
    }, { passive: true });
    target.addEventListener('pointerleave', () => {
      if (scrubbing) return; // SoundCloud keeps following the pointer, so the line and time do too.
      hoverRatio = null;
      hoverRect = null;
      scheduleHover();
    }, { passive: true });
  }

  window.addEventListener('pointermove', event => {
    if (!scrubbing || !wrapper || wrapper.contains(event.target)) return;
    if (!hoverRect) hoverRect = wrapper.getBoundingClientRect();
    if (!hoverRect.width) return;
    hoverRatio = Math.max(0, Math.min(1, (event.clientX - hoverRect.left) / hoverRect.width));
    scheduleHover();
  }, { passive: true });
  function endScrub(event) {
    if (!scrubbing) return;
    scrubbing = false;
    scrubbed = performance.now();
    if (event.pointerType === 'mouse' && event.type === 'pointerup' && wrapper?.contains(event.target)) return;
    hoverRatio = null;
    hoverRect = null;
    scheduleHover();
  }
  for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, endScrub, true);
  // Dragging off the waveform must not select text on the page.
  document.addEventListener('selectstart', event => { if (scrubbing) event.preventDefault(); }, true);

  // Real waveform, fitted to the number of bars without hiding its pauses.
  // Showing the loudest moment of each bar's stretch (as before) let one loud
  // beat next to a break fill the break in, so stops, breakdowns and the
  // silence before a drop disappeared. Now:
  //  1. Dips much narrower than a bar (the short gaps between beats) are
  //     filled in from the music on either side, so busy passages stay solid
  //     instead of ragged. Wider dips keep their exact shape and position.
  //  2. Each bar averages its whole stretch, every moment counting by how much
  //     of the stretch it covers, with quiet moments weighing more than in a
  //     plain average. A pause filling a third of a bar visibly lowers it;
  //     a longer one takes the bar down to the floor.
  //  3. The bars are scaled so the tallest matches the song's loudest moment,
  //     as before, so quiet songs still look quiet.
  function waveformHeights(values, count) {
    const total = values.length;
    const heights = new Float32Array(count);
    if (!total || !count) return heights;
    const span = total / count; // Points per bar (less than one when bars outnumber points).
    const level = Float32Array.from(values, value => value || 0);
    let loudest = 0;
    for (let index = 0; index < total; index++) loudest = Math.max(loudest, level[index]);
    // 1. Fill short gaps: lift each point to the loudest point near it, then
    // lower it to the quietest of those lifted points. Gaps up to twice the
    // reach wide are filled; wider ones come back unchanged.
    const reach = Math.round(span * GAP_FILL / 2);
    if (reach > 0) {
      const lifted = new Float32Array(total);
      for (let index = 0; index < total; index++) {
        let high = 0;
        const last = Math.min(total - 1, index + reach);
        for (let near = Math.max(0, index - reach); near <= last; near++) high = Math.max(high, level[near]);
        lifted[index] = high;
      }
      for (let index = 0; index < total; index++) {
        let low = Infinity;
        const last = Math.min(total - 1, index + reach);
        for (let near = Math.max(0, index - reach); near <= last; near++) low = Math.min(low, lifted[near]);
        level[index] = low;
      }
    }
    // 2. Average each bar's stretch; a point straddling two bars counts
    // partly in each. Averaging square roots (and squaring the result) lets
    // quiet moments pull a bar down more than a plain average would.
    let tallest = 0;
    for (let index = 0; index < count; index++) {
      const start = index * span, end = start + span;
      let sum = 0, weight = 0;
      for (let point = Math.floor(start); point < end && point < total; point++) {
        const share = Math.min(end, point + 1) - Math.max(start, point);
        if (share <= 0) continue;
        sum += share * Math.sqrt(level[point]);
        weight += share;
      }
      heights[index] = weight > 0 ? (sum / weight) ** 2 : 0;
      tallest = Math.max(tallest, heights[index]);
    }
    // 3. Keep the song's overall loudness.
    if (tallest > 0) {
      const scale = loudest / tallest;
      for (let index = 0; index < count; index++) heights[index] = Math.min(1, heights[index] * scale);
    }
    return heights;
  }
  // Placeholder: a calm, waveform-like shape that is the same every time for
  // a given song, so it does not flicker while the real one loads.
  function placeholderHeights(key, count) {
    let seed = 2166136261;
    for (let index = 0; index < key.length; index++) seed = Math.imul(seed ^ key.charCodeAt(index), 16777619);
    const random = () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
    const phases = [random(), random(), random()].map(value => value * Math.PI * 2);
    const heights = new Float32Array(count);
    for (let index = 0; index < count; index++) {
      const x = count > 1 ? index / (count - 1) : 0.5;
      const swell = 0.5 + 0.22 * Math.sin(Math.PI * 2 * 1.3 * x + phases[0])
        + 0.14 * Math.sin(Math.PI * 2 * 4.7 * x + phases[1]) + 0.08 * Math.sin(Math.PI * 2 * 13 * x + phases[2]);
      const envelope = 0.6 + 0.4 * Math.sin(Math.PI * x);
      heights[index] = Math.max(0.14, Math.min(0.7, swell * 0.75 * envelope + random() * 0.08));
    }
    return heights;
  }
  // Very brief pauses in otherwise steady music. They do not shape the veins:
  // the gap is bridged, and the veins break off there and grow back instead.
  // Returns the bridged values and where to cut (0-1 across).
  function bridgePauses(values) {
    const total = values.length, step = Math.max(1, Math.round(total / 300)), count = Math.floor(total / step);
    const bars = new Float32Array(count);
    for (let i = 0; i < count; i++) { for (let j = 0; j < step; j++) bars[i] += values[i * step + j] || 0; bars[i] /= step; }
    const around = 6, longest = Math.max(2, Math.round(count * 0.016));
    let cuts = [];
    const scratch = new Float32Array(around);
    function middle(start) {
      for (let i = 0; i < around; i++) scratch[i] = bars[start + i];
      return scratch.sort()[around >> 1];
    }
    // Loud on both sides, about equally, and without holes of its own: a choppy
    // passage, a change of section or a fade-out is not a pause.
    function steady(start, level) {
      let low = 0;
      for (let i = 0; i < around; i++) if (bars[start + i] < level * .72 && ++low > 1) return false;
      return true;
    }
    for (let i = around; i < count - around; i++) {
      const before = i - around, left = middle(before);
      if (left < 0.25 || bars[i] >= left * 0.62) continue;
      let end = i + 1;
      while (end < count && end - i <= longest && bars[end] < left * 0.62) end++;
      if (end - i > longest || end + around > count) { i = end - 1; continue; }
      const after = end, right = middle(after);
      if (Math.min(left, right) < Math.max(left, right) * 0.7 || !steady(before, left) || !steady(after, right)) { i = end - 1; continue; }
      const level = Math.min(left, right);
      // As deep as it really gets, wherever the steps happen to fall.
      let lowest = 1;
      for (let at = (i - 1) * step + 1; at < end * step; at++) {
        let sum = 0;
        for (let j = 0; j < step; j++) sum += values[at + j] || 0;
        lowest = Math.min(lowest, sum / step);
      }
      // Only when the music all but stops: a dip that stays audible is just a dip.
      if (lowest > level * 0.36) { i = end - 1; continue; }
      // To the sample, since a step is a good part of so short a pause.
      const loud = (at, least) => (values[at - 1] || 0) + (values[at] || 0) + (values[at + 1] || 0) >= least * 3;
      let from = i * step, to = end * step;
      if (step > 1) {
        for (let at = (i + 1) * step; at > (i - 1) * step; at--) if (loud(at - 2, left * 0.6)) { from = at; break; }
        for (let at = Math.max(from + 1, (end - 2) * step); at < (end + 1) * step; at++) if (loud(at + 1, right * 0.6)) { to = at; break; }
      }
      cuts.push({ from: from / (count * step), to: to / (count * step), left, right, first: i * step, last: end * step });
      i = end - 1;
    }
    // Music that stops again and again has a rhythm there, not pauses: four or
    // more close together are left as they are.
    const runs = [];
    for (const cut of cuts) {
      const run = runs[runs.length - 1];
      if (run && cut.from - run[run.length - 1].to < 0.06) run.push(cut); else runs.push([cut]);
    }
    cuts = runs.filter(run => run.length < 4).flat();
    if (!cuts.length) return { values, cuts };
    const bridged = Float32Array.from(values);
    for (const { first, last, left, right } of cuts) for (let i = first; i < last; i++) bridged[i] = left + (right - left) * (i - first + 0.5) / (last - first);
    return { values: bridged, cuts };
  }
  const veinCuts = new Map(); // The bottom player's: drawing (seed) -> its cuts.
  // Waveform sample arrays are immutable. Share the pause analysis with the
  // settings preview and reuse it after a resize. Do not pin evicted songs.
  const pauseCache = new WeakMap();
  function pausesFor(samples) {
    let result = pauseCache.get(samples);
    if (!result) { result = bridgePauses(samples); pauseCache.set(samples, result); }
    return result;
  }
  function targetHeights(count) {
    const real = source?.kind === 'waveform';
    if (geometry?.veined && real) {
      const { values, cuts } = pausesFor(source.samples), seed = veinSeed(source.key);
      veinCuts.delete(seed);
      veinCuts.set(seed, cuts);
      if (veinCuts.size > 6) veinCuts.delete(veinCuts.keys().next().value);
      return climbHeights(values, count);
    }
    return real ? waveformHeights(source.samples, count) : placeholderHeights(source?.key || '', count);
  }
  // For the veins: the song as sections. Finds where the energy shifts and
  // stays shifted, gives each section a height by comparing it with the song's
  // other sections, and closes to the line between them. Only differences
  // within the song count, so it works for songs that are loud throughout.
  function sectionHeights(values, count) {
    // Plain averages, so the gaps between beats count: in a loud song they are
    // most of what tells a lighter section from a heavier one.
    const energy = new Float32Array(count);
    for (let index = 0; index < count; index++) {
      const start = Math.floor(index * values.length / count);
      const end = Math.max(start + 1, Math.floor((index + 1) * values.length / count));
      let sum = 0;
      for (let point = start; point < end; point++) sum += values[point] || 0;
      energy[index] = sum / (end - start);
    }
    // The split into sections that fits best, where every extra section has to
    // explain a fair share of how much the song varies.
    const sums = new Float64Array(count + 1), squares = new Float64Array(count + 1);
    for (let index = 0; index < count; index++) {
      sums[index + 1] = sums[index] + energy[index];
      squares[index + 1] = squares[index] + energy[index] ** 2;
    }
    const spreadOf = (from, to) => squares[to] - squares[from] - (sums[to] - sums[from]) ** 2 / (to - from);
    const shortest = Math.max(3, Math.round(count * 0.035)), price = spreadOf(0, count) * 0.03;
    const cost = new Float64Array(count + 1).fill(Infinity), cameFrom = new Int32Array(count + 1);
    cost[0] = 0;
    for (let to = shortest; to <= count; to++) {
      cost[to] = spreadOf(0, to) + price;
      // No feasible partition ends before the shortest permitted section.
      for (let from = shortest; from <= to - shortest; from++) {
        const total = cost[from] + spreadOf(from, to) + price;
        if (total < cost[to]) { cost[to] = total; cameFrom[to] = from; }
      }
    }
    const sections = [];
    for (let to = count; to > 0; to = cameFrom[to]) {
      const from = cameFrom[to];
      sections.unshift({ from, to, mean: (sums[to] - sums[from]) / (to - from) });
      if (from >= to) break;
    }
    // A pause shorter than the shortest section still ends when the music
    // returns: give back what was only taken to make up the length.
    for (let index = 1; index < sections.length - 1; index++) {
      const quiet = sections[index], before = sections[index - 1], after = sections[index + 1];
      if (quiet.to - quiet.from > shortest + 1 || quiet.mean > 0.75 * Math.min(before.mean, after.mean)) continue;
      const least = energy.subarray(quiet.from, quiet.to).reduce((low, value) => Math.min(low, value)), loud = mean => least + (mean - least) * 0.55;
      if (least > 0.5 * Math.min(before.mean, after.mean)) continue;
      while (quiet.to - quiet.from > 2 && energy[quiet.to - 1] > loud(after.mean)) after.from = --quiet.to;
      while (quiet.to - quiet.from > 2 && energy[quiet.from] > loud(before.mean)) before.to = ++quiet.from;
      for (const section of [before, quiet, after]) section.mean = (sums[section.to] - sums[section.from]) / (section.to - section.from);
    }
    // Heights: half by how far apart the sections are, half by their order.
    const means = sections.map(section => section.mean).sort((a, b) => a - b);
    const least = means[0], most = means[means.length - 1], range = Math.max(most - least, 0.0001);
    const result = new Float32Array(count);
    for (const { from, to, mean } of sections) {
      const order = means.length > 1 ? means.indexOf(mean) / (means.length - 1) : 1;
      const apart = means.length > 1 ? (mean - least) / range : 1;
      // Only real quiet goes all the way down to the line.
      const audible = Math.min(1, mean / Math.max(0.0001, 0.25 * most));
      // An S-curve pushes the lighter and heavier sections away from each other.
      const place = 0.5 * order + 0.5 * apart, pushed = (place * place * (3 - 2 * place)) ** 1.35;
      const height = (0.13 + 0.87 * pushed) * audible;
      for (let index = from; index < to; index++) {
        // Some of what happens inside the section, such as a build-up.
        const inside = Math.max(-0.3, Math.min(0.3, (energy[index] - mean) / range * 0.4)) * height;
        // Pinch where one section meets the next.
        const edge = Math.min(from ? index - from + 0.5 : Infinity, to < count ? to - index - 0.5 : Infinity);
        result[index] = Math.max(0, Math.min(1, height + inside)) * (1 - 0.8 * Math.exp(-((edge / 1.6) ** 2)));
      }
    }
    return result;
  }

  // Draw the layers from bar heights: grey for what is still to come, orange
  // for what has played, faded orange for the jump preview. Playback itself
  // only moves clips; nothing is redrawn while a song plays.
  // Hover uses the played bitmap with a separate CSS clip and opacity.
  // Do not touch its backing store until a pointer actually needs it.
  function copyHover() {
    if (hoverLayer.width !== played.width) hoverLayer.width = played.width;
    if (hoverLayer.height !== played.height) hoverLayer.height = played.height;
    const ctx = hoverLayer.getContext('2d');
    ctx.clearRect(0, 0, played.width, played.height);
    ctx.drawImage(played, 0, 0);
    hoverDirty = false;
  }

  function draw(heights) {
    if (!geometry || !base || !played) return;
    if (geometry.veined) { drawVeins(heights); return; }
    const { pixelWidth, pixelHeight, unit, baseline, count, gray, orange, highlight } = geometry;
    const maxHeight = baseline - 2 * unit;
    // Both layers share the outline. Reuse the horizontal coordinates and
    // corner radii across the entire morph, including high-DPI redraws.
    if (!geometry.columns) {
      geometry.columns = Array.from({ length: count }, (_, i) => {
        const x = Math.round(i * pixelWidth / count);
        const width = Math.max(1, Math.round((i + 1) * pixelWidth / count) - x - unit);
        const r = Math.min(width / 2, unit * 1.5);
        return { x, width, radii: [r, r, 0, 0] };
      });
    }
    const shared = typeof Path2D === 'function';
    const bars = shared && new Path2D(), reflection = shared && new Path2D();
    function trace(path, mirror) {
      for (let i = 0; i < count; i++) {
        const { x, width, radii } = geometry.columns[i];
        const height = Math.max(unit, Math.round(heights[i] * maxHeight));
        if (mirror) path.rect(x, baseline + unit, width, Math.max(unit, Math.round(height * .26)));
        else if (path.roundRect) path.roundRect(x, baseline - height, width, height, radii);
        else path.rect(x, baseline - height, width, height);
      }
    }
    if (shared) { trace(bars, false); trace(reflection, true); }
    for (const layer of [base, played]) {
      if (layer.width !== pixelWidth) layer.width = pixelWidth;
      if (layer.height !== pixelHeight) layer.height = pixelHeight;
      const ctx = layer.getContext('2d');
      ctx.clearRect(0, 0, pixelWidth, pixelHeight);
      const color = layer === played ? orange : gray;
      if (layer === played && highlight && !geometry.gradient) {
        const fill = ctx.createLinearGradient(0, baseline - maxHeight, 0, baseline);
        fill.addColorStop(0, highlight);
        fill.addColorStop(1, orange);
        geometry.gradient = fill;
      }
      ctx.fillStyle = layer === played && geometry.gradient || color;
      if (shared) ctx.fill(bars);
      else { ctx.beginPath(); trace(ctx, false); ctx.fill(); }
      ctx.globalAlpha = .3;
      ctx.fillStyle = color;
      if (shared) ctx.fill(reflection);
      else { ctx.beginPath(); trace(ctx, true); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
    hoverDirty = true;
    if (hoverLayer && hoverRatio !== null && wrapper?.classList.contains(HOVERING)) copyHover();
  }

  // The same heights as veins: a line flows along the bottom and sprigs of fine
  // branches grow from it, wandering, forking and thinning out to nothing.
  // Each sprig stands as tall as the music around it is loud. Where the song
  // falls silent only the line is left.
  // Every song has a drawing of its own, worked out from its address, so it
  // looks the same each time you play it.
  function veinSeed(key) {
    const name = trackPath(key || '') || key || '';
    let hash = 2166136261;
    for (let index = 0; index < name.length; index++) hash = Math.imul(hash ^ name.charCodeAt(index), 16777619);
    return hash | 0;
  }
  // The drawings on screen and how far each has grown (0-1): one, or two while
  // the last song's veins sink back and the next song's come up.
  let veinMix = [];
  function settleVeins(key) { veinMix = [{ seed: veinSeed(key), grown: 1 }]; }
  function glideVeins(from, target, eased) {
    const start = from.some(entry => entry.seed === target) ? from : [...from, { seed: target, grown: 0 }];
    return start.map(({ seed, grown }) => ({ seed, grown: grown + ((seed === target ? 1 : 0) - grown) * eased }))
      .filter(entry => entry.grown > 0.001);
  }
  // A song's sprigs for a player of this width (in CSS pixels).
  const veinPlans = new Map();
  // `rich` is for the big waveforms: longer, heavier strands that fork more,
  // with fine capillaries between them.
  function planVeins(width, song, rich = false, look = looks.bar) {
    const { density, forks, curl, waves, clumps } = look;
    const name = `${width}:${song}:${rich}:${look.growth}`;
    if (veinPlans.has(name)) {
      const hit = veinPlans.get(name);
      veinPlans.delete(name);
      veinPlans.set(name, hit);
      return hit;
    }
    const dice = seed => () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
    const random = dice(song);
    // What differs from song to song: how close the sprigs stand, how far they
    // reach, how often they fork and where the line sways.
    const spacing = (9 + random() * 5) * (rich ? 1.35 : 1), reachOut = (78 + random() * 34) * (rich ? 1.35 : 1);
    const forking = (0.03 + random() * 0.03) * (rich ? 1.7 : 1), deepest = rich ? 3 : 2, weight = rich ? 0.95 * (0.6 + 0.8 * random()) : 0.7;
    const phase = random() * 6.28, phase2 = random() * 6.28;
    const flow = x => 1.1 * Math.sin(x / 47 + phase) + 0.6 * Math.sin(x / 19 + phase2);
    const sprigs = [];
    // Strands have different characters: most sweep up and settle, some start
    // low and curl upwards, some leap up and arch over, some wave.
    const SWEEP = { start: 1, settle: 0.3, turn: 0.05, wave: 0.04 };
    const CURL = { start: 0.3, settle: 1.9, turn: 0.034, wave: 0.02 };
    const ARCH = { start: 1.5, settle: -0.15, turn: 0.06, wave: 0.02 };
    const WAVE = { start: 0.9, settle: 0.5, turn: 0.05, wave: 0.1 };
    const dices = random;
    const grow = (sprig, x, y, angle, length, thickness, level, parent = null, random = dices) => {
      const { settle: rest, turn, wave } = sprig.kind;
      // A fork on the big waveforms first runs along inside the strand it leaves.
      const shared = rich && parent ? parent.points.slice(-7, -1).map(point => [...point]) : [];
      const points = [...shared, [x, y]], thread = { points, thickness, level, parent, joint: shared.length };
      let settle = sprig.lean * rest * (0.5 + random());
      // Straight on, or further round than usual.
      if (curl !== 1) { const straight = sprig.lean * sprig.kind.start; settle = straight + (settle - straight) * curl; }
      const over = Math.max(0, curl - 1), steepest = 0.85 + 0.42 * over, lowest = -0.5 - 0.6 * over, bend = turn * (1 + 0.5 * over);
      const steps = length / 3;
      for (let step = 0; step < steps; step++) {
        angle += (settle - angle) * bend + (random() - 0.5) * 0.13 * waves + wave * waves * Math.sin(step / 5 + level * 2);
        angle = Math.max(lowest, Math.min(steepest, angle)); // Never hooks back on itself.
        x += Math.cos(angle) * 3;
        y = Math.max(0, y + Math.sin(angle) * 3);
        points.push([x, y]);
        const roll = level < deepest && step > 3 ? random() : 1;
        if (roll < forking * Math.max(1, forks)) {
          // Forks beyond the usual draw on dice of their own, and those there is
          // no wish for grow unseen: so the rest of the drawing stays as it is.
          const own = roll < forking ? random : dice(song ^ (roll * 4294967296));
          grow(roll < forking * forks ? sprig : { ...sprig, threads: [] }, x, y, angle + (own() < 0.5 ? 0.42 : -0.36), length * (0.45 + own() * 0.25), thickness * 0.7, level + 1, thread, own);
        }
      }
      if (points.length - shared.length > 4) sprig.threads.push(thread);
    };
    for (let root = -20; root < width - 10; root += spacing * (0.4 + random() * 1.2) / density) {
      const pickKind = random(), lean = 0.34 + random() * 0.3;
      const kind = pickKind < 0.28 ? CURL : pickKind < 0.28 + 0.18 ? ARCH : pickKind < 0.28 + 0.34 ? WAVE : SWEEP;
      const sprig = { root, kind, lean, threads: [], length: 0, stratum: 0.74 + random() * 0.4 };
      grow(sprig, 0, 0, lean * kind.start, reachOut * (0.6 + random() * 0.8), rich ? (random() < 0.3 ? 1.75 : 0.85) * weight : weight, 0);
      // Same height for all, then a little shorter or taller each.
      let top = 1;
      for (const { points } of sprig.threads) for (const [x, y] of points) { top = Math.max(top, y); sprig.length = Math.max(sprig.length, x); }
      const scale = (0.78 + 0.27 * random()) / Math.max(top, 7);
      for (const thread of sprig.threads) for (const point of thread.points) point[1] *= scale;
      sprigs.push(sprig);
    }
    // Capillaries: short, fine, and close together.
    for (let root = 2; rich && root < width - 8; root += 5 * (0.4 + random() * 1.2) / density) {
      const lean = 0.3 + random() * 0.45, kind = [CURL, CURL, SWEEP, ARCH, WAVE][Math.floor(random() * 5)];
      const sprig = { root, kind, lean, threads: [], length: 0, stratum: 0.45 + random() * 0.7, hair: true };
      grow(sprig, 0, 0, lean * kind.start, 22 + random() * 34, 0.4, 1);
      let top = 1;
      for (const { points } of sprig.threads) for (const [x, y] of points) { top = Math.max(top, y); sprig.length = Math.max(sprig.length, x); }
      const scale = (0.4 + 0.6 * random()) / Math.max(top, 5);
      for (const thread of sprig.threads) for (const point of thread.points) point[1] *= scale;
      sprigs.push(sprig);
    }
    if (clumps !== 1) {
      // Evenly in a row, or gathered in tufts.
      const spot = n => { const value = Math.sin((n + (song >>> 0) % 877) * 91.173) * 43758.5453; return value - Math.floor(value); }, apart = 66 + 30 * spot(0.5);
      for (const kind of [sprigs.filter(sprig => !sprig.hair), sprigs.filter(sprig => sprig.hair)]) kind.forEach((sprig, index) => {
        const { root } = sprig;
        if (clumps < 1) { sprig.root = root + (-20 + (index + 0.5) * (width + 10) / kind.length - root) * (1 - clumps); return; }
        let center = 0, nearest = Infinity;
        for (let tuft = Math.floor(root / apart) - 1; tuft <= root / apart + 2; tuft++) {
          const at = (tuft + 0.6 * spot(tuft)) * apart;
          if (Math.abs(at - root) < nearest) { nearest = Math.abs(at - root); center = at; }
        }
        sprig.root = center + (root - center) * (1 - 0.9 * (clumps - 1));
      });
    }
    const plan = { sprigs, flow };
    if (veinPlans.size >= 7) veinPlans.delete(veinPlans.keys().next().value);
    veinPlans.set(name, plan);
    return plan;
  }
  const TIERS = [1, 0.9, 0.8]; // Main strands, their forks, and the forks of those.
  const fadeAt = (fades, height) => {
    const last = fades.length - 1;
    for (let i = 1; i <= last; i++) if (height <= fades[i][0]) {
      const [low, from] = fades[i - 1], [high, to] = fades[i];
      return from + (to - from) * Math.max(0, height - low) / (high - low);
    }
    return fades[last][1];
  };
  // Strands that come loose. At every big drop some of those that reach the
  // edge lift away, a few fall, and the rest thin out, so that the space after
  // the drop is open. Along steady stretches a strand lifts away now and then.
  // Shortens or removes the strands concerned and returns the loose ends.
  // In low waveforms, as in lists, they are shorter and fewer (`size` below 1):
  // at full length they would lie across the gaps and hide the song's shape.
  // Everywhere they are as big as the peak they leave: short and low from a
  // small one, at full length only from one that is both long and loud.
  function breakAway(placed, ceiling, width, seed, lofty = 1, wild = 1, size = 1) {
    const loose = [], edges = [];
    const chance = n => { const value = Math.sin((n + (seed >>> 0) % 997) * 12.9898) * 43758.5453; return value - Math.floor(value); };
    const whole = size < 1 ? 90 : 150; // How long a peak has to be for that, in CSS pixels.
    const peakAt = (x, tall) => {
      let from = x, to = x;
      while (from > 0 && x - from < whole && ceiling[from - 1] > tall * 0.5) from--;
      while (to < width && to - x < whole && ceiling[to + 1] > tall * 0.5) to++;
      return Math.min(1, 0.12 + 0.88 * (to - from) / whole) * Math.min(1, 0.4 + 0.6 * tall / 0.75);
    };
    const release = ({ strand, at }, number, room, lift, dice) => {
      if (wild < 1 && chance(dice * 41 + number * 13 + strand.sprig) >= wild) return false;
      const [startX, startUp] = strand.spots[at], before = strand.spots[Math.max(0, at - 4)];
      const luck = [1, 2, 3, 4].map(part => chance(dice * 31 + number * 7 + part));
      const length = room * size * (0.65 + 0.7 * luck[0]);
      // Most sag a little and then curl upwards; about one in five arches over.
      const arches = luck[3] < 0.2, power = 1.5 + 1.1 * luck[2], sag = arches ? 0 : 0.03 + 0.09 * luck[1];
      const rise = lift * lofty * size * (0.75 + 0.5 * luck[1]);
      // It leaves in the direction the strand was going, then bends its own way.
      const going = Math.max(0, Math.min(0.09, (startUp - before[1]) / Math.max(1, startX - before[0]))), bend = Math.min(8, 0.15 / Math.max(0.001, going));
      const spots = [];
      for (let along = 0; along <= length && startX + along < width; along += 2) {
        const t = along / length;
        const curve = arches ? Math.sin(Math.PI / 2 * t * 1.35) * 0.8 : t ** power;
        spots.push([startX + along, startUp + going * bend * (1 - Math.exp(-along / bend)) * (1 - 0.6 * t) - sag * Math.sin(Math.PI * t) * (1 - t) + rise * curve]);
      }
      if (spots.length > 3) loose.push({ spots, lead: strand.spots.slice(Math.max(0, at - 3), at), from: strand.thick * (1 - 0.88 * at / strand.full), of: strand.source, tier: strand.tier });
      return true;
    };
    const most = Math.max(size < 1 ? 1 : 4, Math.round((size < 1 ? 1.5 : 4) * wild)), least = size < 1 ? 1 : Math.max(3, most - 1), lifted = count => Math.max(0.14, 0.62 - 0.15 * count);
    let drops = 0;
    for (let x = 12; x < width - 46; x++) {
      const here = ceiling[x], after = ceiling[x + 22];
      if (here < 0.3 || after > here * 0.62 || here - after < 0.16) continue;
      // The edge itself: where it starts to fall away from its highest point.
      let edge = x, top = here;
      while (edge < x + 30 && ceiling[edge] >= top * 0.86) { top = Math.max(top, ceiling[edge]); edge++; }
      drops++;
      edges.push(edge);
      // How far the open space after the drop goes.
      let room = 14;
      while (room < 90 && edge + room < width && ceiling[edge + room] < top * 0.6) room++;
      // Thin out what grows in it, a whole sprig at a time.
      for (let index = placed.length - 1; index >= 0; index--) {
        const { spots, sprig, root } = placed[index];
        if (root > edge - 4 && root < edge + room - 8 && chance(sprig * 3 + 0.5) > 0.35) placed.splice(index, 1);
      }
      const arriving = [];
      for (const strand of placed) {
        const at = strand.spots.findIndex(spot => spot[0] >= edge);
        if (at < 4 + (strand.source?.joint ?? 0) || strand.spots[at][1] < here * 0.3) continue;
        arriving.push({ strand, at });
      }
      // Every strand here ended just short of the edge: let the nearest carry on.
      if (!arriving.length) {
        const near = placed.map(strand => ({ strand, at: strand.spots.length - 1 }))
          .filter(({ strand, at }) => at > 3 && edge - strand.spots[at][0] < 45 && edge > strand.spots[at][0] - 4 && strand.spots[at][1] > here * 0.2)
          .sort((a, b) => b.strand.spots[b.at][0] - a.strand.spots[a.at][0]);
        arriving.push(...near.slice(0, 2));
      }
      arriving.sort((a, b) => b.strand.spots[b.at][1] - a.strand.spots[a.at][1]);
      const big = peakAt(Math.max(0, edge - 6), top), reachOut = Math.max(12, Math.min(52, Math.max(18, room)) * big);
      const many = Math.max(1, Math.round(most * (0.35 + 0.65 * big))), few = Math.min(least, many);
      let released = 0, falls = 0;
      arriving.forEach((arrival, order) => {
        const { strand, at } = arrival;
        // At least one falls. Up to four fly, each a little less than the last.
        if (order % 2 === 0 && arriving.length > 1 && released < many) {
          arrival.end = Math.max(4, at - Math.round(chance(drops * 17 + order) * 4));
          arrival.broke = release({ strand, at: arrival.end }, released, reachOut, lifted(released) * big, drops);
          released++;
        } else if (falls < 3) falls++;
        else arrival.end = Math.max(4, at - 3 + Math.round(chance(drops * 23 + order) * 5)); // Just ends here.
      });
      const falling = arriving.filter(arrival => arrival.end === undefined);
      for (let extra = 0; released < few && falling.length; extra++, released++) {
        const { strand, at } = falling[extra % falling.length];
        release({ strand, at: Math.max(4, at - extra) }, released, reachOut, lifted(released) * big, drops);
      }
      for (const { strand, end, broke } of arriving) {
        if (end === undefined || end >= strand.spots.length - 1) continue;
        strand.spots.length = end + 1;
        if (!broke) strand.full = end; // Tapers to its new end.
        // Nothing may grow from the part that is gone.
        const last = strand.spots[end][0];
        for (let index = placed.length - 1; index >= 0; index--) {
          if (placed[index].sprig === strand.sprig && placed[index].spots[0][0] > last + 1) placed.splice(index, 1);
        }
      }
      x = edge + 18; // On to the next drop.
    }
    // Now and then one lifts away where there is no drop.
    // A spot that does not suit is passed over for the next one along.
    const apart = Math.min(78, width / 6) / Math.max(1, wild) * (size < 1 ? 1.7 : 1);
    for (let x = 24 + chance(3) * 30, number = 0; x < width - 40; x += 6) {
      if (ceiling[Math.round(x)] < 0.2 || edges.some(edge => x > edge - 26 && x < edge + 34)) continue;
      const passing = [];
      for (const strand of placed) {
        const at = strand.spots.findIndex(spot => spot[0] >= x);
        if (at > 4 && at < strand.spots.length - 1) passing.push({ strand, at });
      }
      if (!passing.length) continue;
      passing.sort((a, b) => b.strand.spots[b.at][1] - a.strand.spots[a.at][1]);
      const chosen = passing[Math.min(passing.length - 1, Math.floor(chance(number * 9 + 4) * 3))];
      // With many of them, they stay lower and run longer where it is quiet.
      const many = Math.max(0, Math.min(1, (wild - 1) * 2)), low = 1 - many * (1 - Math.min(1, 0.22 + 0.9 * ceiling[Math.round(x)]));
const big = peakAt(Math.round(x), ceiling[Math.round(x)]);
      release(chosen, number, Math.max(12, 34 * big) * (1 + 0.7 * many), big * (0.3 + 0.3 * chance(number * 13 + 2)) * low, 70);
      number++;
      x += apart * (0.6 + 0.9 * chance(number * 5 + 11));
    }
    return loose;
  }
  // A strand needs room to climb, so where the music comes in, the strands that
  // start there are only up a good while after it. This finds each such spot and
  // how late the strands are there: how much of them there is and how high they
  // stand, taken together, halfway up against the music halfway up.
  function lateRises(placed, level, width) {
    const step = 3, mass = new Float32Array(Math.floor(width / step) + 1);
    for (const { spots, hair, shown, thick } of placed) {
      if (hair) continue;
      for (let index = 1, at = Math.ceil(spots[0][0] / step); index < spots.length; index++) {
        const [ax, ay] = spots[index - 1], [bx, by] = spots[index];
        for (; at < mass.length && at * step <= bx; at++) if (at >= 0) mass[at] += thick * (shown?.[index] ?? 1) * (ay + (by - ay) * (at * step - ax) / Math.max(0.01, bx - ax));
      }
    }
    const bulk = mass.map((_, at) => {
      let sum = 0;
      for (let near = -3; near <= 3; near++) sum += mass[Math.max(0, Math.min(mass.length - 1, at + near))];
      return sum / 7;
    });
    const levelAt = x => level[Math.max(0, Math.min(width, Math.round(x)))], bulkAt = x => bulk[Math.max(0, Math.min(bulk.length - 1, Math.round(x / step)))];
    const steep = x => levelAt(x + 12) - levelAt(x - 12), rises = [];
    for (let x = 24; x < width - 40; x++) { // At the very start there is nowhere to go.
      if (steep(x) < 0.15 || levelAt(x - 12) > 0.66 * levelAt(x + 12)) continue; // Not for a wobble inside a loud part.
      let at = x;
      for (let next = x; next < Math.min(width - 12, x + 26); next++) if (steep(next) > steep(at)) at = next;
      if (steep(at) < 0.24) { x = at + 12; continue; } // Too small to notice the delay.
      // How long it stays loud.
      const high = Math.max(levelAt(at + 12), levelAt(at + 24));
      let end = at + 24;
      while (end < width && levelAt(end) > high * 0.62) end++;
      // Halfway up from the strands' height before it to their usual height after it.
      let low = Infinity, up = at - 12;
      const after = [];
      for (let near = Math.max(0, at - 24); near <= at + 6; near += step) low = Math.min(low, bulkAt(near));
      for (let far = at + 21; far <= Math.min(end - 8, at + 170); far += step) after.push(bulkAt(far));
      const top = after.sort((a, b) => a - b)[Math.floor(after.length * 0.6)] || 0;
      while (up < at + 130 && bulkAt(up) < low + (top - low) * 0.5) up += step;
      if (top > low * 1.25) rises.push({ at, end, late: Math.max(0, Math.min(up - at + 5, 66, (end - at - 30) * 0.5, at * 0.6)) });
      x = Math.max(at + 26, x);
    }
    return rises;
  }
  // How far to the left a sprig goes for that, by where it starts: all of it
  // where the music comes in, then less and less along the loud stretch, so that
  // its end stays where it is. Whole sprigs move, so the slopes stay; only what
  // reaches the end of the loud stretch holds on to its place there.
  function earlier(rises) {
    const smooth = t => { const at = Math.max(0, Math.min(1, t)); return at * at * (3 - 2 * at); };
    return (root, x) => {
      let most = 0;
      for (const { at, end, late } of rises) {
        if (root < at - 12 || root > end) continue;
        const over = Math.max(24, Math.min(end - at - late * 0.6 - 35, late * 5)); // What starts near the end stays.
        most = Math.max(most, late * smooth((root - at + 12) / 12) * (1 - smooth((root - at - late * 0.6) / over)) * (1 - smooth((x - Math.max(at + 20, end - 138)) / Math.max(30, Math.min(130, end - at - 28)))));
      }
      return most;
    };
  }
  // Works out every strand for a waveform and returns them as paths, each with
  // its strength and how it fades. `mix` is which drawings to use and how far
  // each has grown; `rich` adds what only the big waveforms have room for.
  // Keeps the big waveforms from filling up. The rows of a list are low, so there
  // the strands are steeper, and more of them go while the rest stay stronger. A song whose strands stand close and
  // heavy gets finer ones throughout, so that it keeps its weave and its detail;
  // what is still too much over a stretch goes as whole sprigs, forks and all.
  // Some sprigs come out of nothing in mid-air instead of from the line: what is
  // below stays unseen, and they fade in from there. Mostly where the music
  // comes in at once; what crosses such a spot lets go of the line before it.
  // Sets how much of its thickness each point of a strand keeps.
  function liftOff(placed, loose, ceiling, width, seed) {
    const chance = n => { const value = Math.sin((n + (seed >>> 0) % 929) * 53.717) * 43758.5453; return value - Math.floor(value); };
    const smooth = value => { const at = Math.max(0, Math.min(1, value)); return at * at * (3 - 2 * at); };
    const riseAt = x => ceiling[Math.min(width, x + 11)] - ceiling[x - 11], jumps = [];
    for (let x = 26; x < width - 30; x++) {
      if (riseAt(x) < 0.17) continue;
      let best = x;
      for (let at = x; at < Math.min(width - 11, x + 30); at++) if (riseAt(at) > riseAt(best)) best = at;
      jumps.push(best);
      x = best + 30;
    }
    const sprigs = new Map();
    for (const strand of placed) if (!strand.hair) { if (!sprigs.has(strand.sprig)) sprigs.set(strand.sprig, []); sprigs.get(strand.sprig).push(strand); }
    for (const [number, strands] of sprigs) {
      const main = strands.reduce((a, b) => (b.spots.length > a.spots.length ? b : a)).spots;
      const startX = main[0][0], endX = main[main.length - 1][0];
      const jump = jumps.find(at => startX < at + 6 && endX > at + 34);
      if (chance(number * 3 + 0.4) > (jump ? 0.86 : 0.2)) continue;
      const peak = main.reduce((most, [, up]) => Math.max(most, up), 0), dice = chance(number * 5 + 0.8);
      let from = main.find(([, up]) => up >= peak * (0.2 + 0.4 * dice))[0];
      if (jump) from = Math.max(from, jump - 6 + 16 * dice);
      const fade = Math.max(22, (endX - from) * 0.5), off = jump && startX < jump - 24 ? jump - 14 + 8 * dice : -1;
      if (endX - from < 28) continue;
      // Whatever carries a loose strand has to be there by then.
      if (loose.some(({ of, spots }) => spots[0][0] > off - 14 && spots[0][0] < from + fade * 0.7 && strands.some(({ source }) => source === of))) continue;
      for (const strand of strands) strand.shown = strand.spots.map(([x]) => (x < off ? smooth((off - x) / 20) : smooth((x - from) / fade)));
    }
    // The hairs and short ones that would climb up at such a spot.
    placed.forEach((strand, index) => {
      const { spots, source, shown } = strand, startX = spots[0][0], endX = spots[spots.length - 1][0];
      const jump = shown ? undefined : jumps.find(at => startX < at + 8 && endX > at + 12), dice = chance(index * 7 + 0.3);
      if (jump === undefined || chance(index * 11 + 0.9) > 0.88 || loose.some(({ of }) => of === source)) return;
      const from = Math.min(jump + 8 + 16 * dice, endX - 10), fade = Math.max(10, (endX - from) * 0.5), off = startX < jump - 20 ? jump - 12 + 8 * dice : -1;
      strand.shown = spots.map(([x]) => (x < off ? smooth((off - x) / 14) : smooth((x - from) / fade)));
    });
  }
  function thinOut(placed, ceiling, width, reach, { most, finest }) {
    const step = 12, columns = Math.ceil(width / step) + 1;
    const room = Float32Array.from({ length: columns }, (_, at) => Math.max(0.25, ceiling[Math.min(ceiling.length - 1, Math.round((at + 0.5) * step))]) * reach);
    const load = new Float32Array(columns), over = strand => [Math.floor(strand.spots[0][0] / step), Math.floor(strand.spots[strand.spots.length - 1][0] / step)];
    for (const strand of placed) for (let [at, to] = over(strand); at <= to; at++) load[at] += strand.thick / room[at];
    const crowd = Float32Array.from(load).sort()[Math.floor(columns * 0.8)];
    const slim = crowd > most ? Math.max(finest, (most / crowd) ** 0.6) : 1, top = 1.8;
    for (const strand of placed) {
      // No strand is a slab: the heaviest are held back most, hairs hardly at all.
      const thick = strand.thick * (strand.hair ? Math.max(0.75, slim) : slim);
      strand.thick = Math.max(0.22, top * Math.tanh(thick / top));
    }
    if (slim === 1) return placed;
    const sprigs = new Map();
    for (const strand of placed) { if (!sprigs.has(strand.sprig)) sprigs.set(strand.sprig, []); sprigs.get(strand.sprig).push(strand); }
    const turn = ([number, strands]) => (strands[0].hair ? 1 : 0) + (number * 0.618034) % 1;
    const kept = new Set();
    load.fill(0);
    for (const entry of [...sprigs].sort((a, b) => turn(a) - turn(b))) {
      let full = 0, spans = 0;
      for (const strand of entry[1]) for (let [at, to] = over(strand); at <= to; at++) { full += load[at]; spans++; }
      if (full / spans > most * 0.8) continue;
      kept.add(entry[0]);
      for (const strand of entry[1]) for (let [at, to] = over(strand); at <= to; at++) load[at] += strand.thick / room[at];
    }
    return placed.filter(strand => kept.has(strand.sprig));
  }
  // Makes strands grow out of something. A main one starts as a hair running
  // along the line, swells as it peels away, then tapers; a fork starts inside
  // the strand it leaves and is never the thicker of the two. A fork whose
  // strand is gone, or broke off before it, goes too.
  function graft(placed, seed, bent = false) {
    const chance = n => { const value = Math.sin((n + (seed >>> 0) % 883) * 45.164) * 43758.5453; return value - Math.floor(value); };
    const smooth = t => { const at = Math.max(0, Math.min(1, t)); return at * at * (3 - 2 * at); };
    const grafted = new Map(), result = [];
    for (const strand of [...placed].sort((a, b) => a.rank - b.rank)) {
      const { spots, full, thick, source } = strand, last = spots.length - 1;
      if (last < 2) continue;
      const startX = spots[0][0], endX = spots[last][0], whole = (endX - startX) * full / last;
      let drawn, girth;
      if (source.parent) {
        const parent = grafted.get(source.parent), joint = spots[Math.min(last, source.joint)][0];
        if (!parent || joint > parent.endX - 1) continue;
        // How thick the other one is where they part.
        let near = 0;
        while (near < parent.drawn.length - 1 && parent.drawn[near][0] < joint) near++;
        const own = Math.min(thick, parent.girth[near] * 0.86);
        drawn = spots;
        girth = spots.map(([x]) => own * (0.1 + 0.9 * smooth((x - startX) / Math.max(4, (joint - startX) * 1.9))) * (1 - 0.88 * Math.max(0, x - joint) / Math.max(1, whole)));
      } else {
        const peel = Math.min((strand.hair ? 7 : 15) + (strand.hair ? 6 : 15) * chance(strand.sprig), (endX - startX) * 0.4, bent ? Math.max(3, 0.45 * (spots.reduce((top, spot) => (spot[1] > top[1] ? spot : top))[0] - startX)) : Infinity), lead = peel * 1.3; // Off the line before it arches over.
        let after = 0;
        while (after < last && spots[after][0] < startX + peel) after++;
        const [joinX, joinUp] = spots[after], from = Math.max(0, startX - lead), span = Math.max(4, joinX - from);
        drawn = [];
        for (let along = 0; along < span - 1; along += 2.5) drawn.push([from + along, joinUp * (along / span) ** 2.3]);
        drawn.push(...spots.slice(after));
        girth = drawn.map(([x]) => thick * (0.1 + 0.9 * smooth((x - from) / span)) * (1 - 0.88 * Math.max(0, x - startX) / Math.max(1, whole)));
      }
      const done = { ...strand, spots: drawn, girth, drawn, endX, full: drawn.length - 1 + (full - last) };
      grafted.set(source, done);
      result.push(done);
    }
    return result;
  }
  function layVeins(heights, { width, unit, line, reach, mix, cuts = [], rich = null, look = looks.big }) {
    const count = heights.length;
    // Loudness per CSS pixel, fading in and out at the ends.
    const swing = new Float32Array(width + 1);
    for (let x = 0; x <= width; x++) {
      const at = Math.max(0, Math.min(count - 1, x / width * count - 0.5));
      const left = Math.floor(at), right = Math.min(count - 1, left + 1);
      swing[x] = heights[left] + (heights[right] - heights[left]) * (at - left);
    }
    // A sliding sum keeps the same clipped windows at both ends.
    const blur = (values, radius) => {
      const out = new Float32Array(values.length);
      let left = 0, right = 0, sum = 0;
      for (let x = 0; x < values.length; x++) {
        if (left < x - radius) sum -= values[left++];
        while (right <= x + radius && right < values.length) sum += values[right++];
        out[x] = sum / (right - left);
      }
      return out;
    };
    const soft = look.detail < 1 ? 1 + 5 * (1 - look.detail) : 1 - 0.6 * (look.detail - 1); // Fewer details: softer outlines.
    const level = blur(swing, Math.round(2 * soft));
    // The most a vein may rise: just over the section it is in, with the
    // pinches between sections rounded into soft valleys.
    const ceiling = blur(blur(swing, Math.round(3 * soft)), Math.round(3 * soft))
      .map((value, x) => Math.min(1, value * 1.12, x / 14, (width - x) / 24));
    const pick = (values, x) => values[Math.max(0, Math.min(width, Math.round(x)))];
    const plans = mix.map(({ seed, grown }) => ({ ...planVeins(width, seed, !!rich, look), grown, seed }));
    const grownAll = plans.reduce((sum, plan) => sum + plan.grown, 0);
    // How far the line swings: up to a tenth or so of its height.
    const swinging = look.sway <= 1 ? look.sway : 1 + (look.sway - 1) * Math.max(3, line * 0.085);
    // The line itself may follow the music: up with it, or down under it.
    let rises = null;
    const { climb } = look, under = rich ? rich.below * (climb < 0 ? 1 + 0.75 * climb : 1) : 0;
    if (rich && climb) {
      const loud = blur(blur(level, 11), 11), most = loud.reduce((top, value) => Math.max(top, value), 0.001);
      const by = climb > 0 ? climb * reach * 0.52 : climb * rich.below * 0.8;
      rises = loud.map((value, x) => value / most * by * Math.min(1, x / 30, (width - x) / 30));
    }
    const sway = x => {
      let sum = 0;
      for (let i = 0; i < plans.length; i++) sum += plans[i].flow(x) * plans[i].grown;
      return line + sum / grownAll * swinging - (rises ? pick(rises, x) : 0);
    };
    // The big ones ask for this tens of thousands of times: look it up there.
    const swayAt = rich && new Float32Array(width + 60);
    if (swayAt) for (let x = 0; x < swayAt.length; x++) swayAt[x] = sway(x);
    const flow = rich ? x => { const at = Math.max(0, x), left = at | 0; return swayAt[left] + (swayAt[left + 1] - swayAt[left]) * (at - left); } : sway;
    // Brief pauses: every strand thins out to a fine tip at a spot of its own,
    // and comes back from one a little further on. Which spot follows from where
    // the strand starts and ends. Only the line runs on.
    let holes = [];
    const spread = Math.max(6, Math.min(15, reach * 0.12));
    const fold = value => Math.abs((value % 2 + 2) % 2 - 1); // Even over 0-1, without jumps.
    const breaks = points => {
      const first = points[0][0], end = points[points.length - 1][0], found = [];
      for (const [from, to] of holes) {
        if (end < from - spread * 4 || first > to + spread * 5) continue;
        const dice = fold(first * 0.37 + end * 0.23), other = fold(first * 0.29 - end * 0.41 + 0.6), third = fold(first * 0.53 + end * 0.19 + 0.3);
        // The breaks lie beside one another, not in one column; a few threads
        // only thin out and hold on across.
        // They leave softly, and are back all at once when the music is.
        const back = 3 + 2.5 * dice, on = to - 3 + spread * 1.1 * (other - 0.6), off = Math.min(from + spread * (0.4 - 1.3 * third), on - spread * (0.4 + 0.9 * third));
        // No specks: what would only show for a moment on either side stays away.
        found.push([first > off - 9 ? first - 99 : off, spread * (0.9 + 1.3 * other), end < on + 11 ? end + 99 : on, back, third > 0.4 && third < 0.54 ? 0.34 : 0]);
      }
      return found;
    };
    const kept = (found, x) => {
      let left = 1, more = 0;
      for (const [off, out, on, back, least] of found) {
        const part = x < (off + on) / 2 ? (off - x) / out : (x - on) / back;
        left = Math.min(left, Math.max(least, Math.min(1, part) > 0 ? Math.min(1, part) ** 0.8 : 0));
        if (x > on && x < on + 60) more = Math.max(more, 0.32 * Math.exp((on - x) / 20)); // A little stronger at first.
      }
      return left * (1 + more);
    };
    // Thinner strands stop at a hair: anything finer breaks up into dashes.
    const girthOf = look.thick < 1 ? wide => Math.max(wide * look.thick, Math.min(wide, 0.27)) : look.thick > 1 ? wide => wide * look.thick : wide => wide;
    // A tapering thread as one filled shape: out along one side, back along the other.
    let backX = new Float64Array(128), backY = new Float64Array(128);
    const thread = (path, points, thick) => {
      const last = points.length - 1, found = holes.length ? breaks(points) : holes;
      if (backX.length <= last) { backX = new Float64Array(last + 64); backY = new Float64Array(last + 64); }
      for (let index = 0; index <= last; index++) {
        const point = points[index], a = points[index ? index - 1 : 0], b = points[index < last ? index + 1 : last];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        const half = girthOf(thick(index / last)) / 2 / (Math.sqrt(dx * dx + dy * dy) || 1);
        const own = found.length ? half * kept(found, point[0]) : half;
        const nx = -dy * own, ny = dx * own;
        if (index) path.lineTo((point[0] + nx) * unit, (point[1] + ny) * unit); else path.moveTo((point[0] + nx) * unit, (point[1] + ny) * unit);
        backX[index] = (point[0] - nx) * unit;
        backY[index] = (point[1] - ny) * unit;
      }
      for (let index = last; index >= 0; index--) path.lineTo(backX[index], backY[index]);
      // Left open on purpose: filling closes it, and closePath() is very slow on
      // a path that already holds many strands.
    };
    const stem = new Path2D(), tiers = TIERS.map(() => new Path2D()), free = [];
    const comeback = cuts.map(({ to, seed }) => ({ x: to * width, run: 40 + 0.7 * reach, share: 0.8 * (seed === undefined ? 1 : plans.find(plan => plan.seed === seed)?.grown || 0) }));
    const back = new Path2D(), roots = new Path2D(), hairs = new Path2D(), detail = rich && blur(rich.detail(width), 1);
    const trunk = rich?.tall ? 1.35 : 1; // On the song page the line has more to carry.
    for (const [offset, sway, thickness] of [[0, 0, 0.8 * trunk], [0.2, 1.4, 0.4], [-0.2, 1.9, 0.3]]) {
      const points = [];
      for (let x = 0; x <= width; x += 3) points.push([x, flow(x) + offset + sway * Math.sin(x / (31 + sway * 12) + sway * 4)]);
      thread(stem, points, t => thickness * Math.min(1, 0.1 + t * 14, 0.1 + (1 - t) * 14));
    }
    for (const { sprigs, grown, seed } of plans) {
      holes = cuts.filter(cut => cut.seed === undefined || cut.seed === seed).map(({ from, to }) => [from * width, Math.max(to * width, from * width + 2)]);
      let placed = [];
      let firstPeak = 0, secondPeak = 0, thirdPeak = 0;
      sprigs.forEach(({ root, threads, length, stratum, hair }, number) => {
        // As big as the section it mostly grows in.
        let size = 0;
        for (const part of [0.08, 0.16, 0.24, 0.32, 0.4]) size += pick(hair ? detail : level, root + length * part) / 5;
        const stretch = (0.55 + 0.3 * size) * (rich?.steep ?? 1) * look.lean;
        // Quiet sections: thinner, fainter, and with half as many sprigs.
        const thin = number % 2 ? Math.max(0, Math.min(1, (size - 0.2) / 0.25)) : 1;
        const fine = Math.min(1, size * 5) * (0.45 + 0.5 * size) * thin * Math.min(1, grown * 2);
        if (fine < 0.02) return;
        threads.forEach((source, strand) => {
          const { points, thickness, level: fork } = source;
          const spots = [];
          // Strands come down a drop one after another, not all along one path.
          const lag = ((number * 4.326 + (rich ? 0 : strand * 2.674)) % 1) * 13 - 3; // On the big ones a sprig stays together.
          for (const [x, y] of points) {
            const at = root + x * stretch;
            if (at < 0) continue;
            if (at > width) break;
            // Each sprig has its own headroom, so the tops do not all run along one edge.
            const own = Math.max(0.001, y * size * 1.4), limit = Math.max(0.001, Math.min(pick(ceiling, at - lag) * stratum, at / 14, (width - at) / 24));
            const up = (own ** -4 + limit ** -4) ** -0.25;
            spots.push([at, up]);
          }
          if (spots.length <= 4) return;
          // Preserve the previous sample while smoothing in place.
          let peak = Math.max(spots[0][1], spots[spots.length - 1][1]);
          for (let pass = 0; pass < 2; pass++) {
            let previous = spots[0][1];
            for (let i = 1; i < spots.length - 1; i++) {
              const current = spots[i][1];
              spots[i][1] = (previous + 2 * current + spots[i + 1][1]) / 4;
              previous = current;
              if (pass) peak = Math.max(peak, spots[i][1]);
            }
          }
          if (peak >= firstPeak) { thirdPeak = secondPeak; secondPeak = firstPeak; firstPeak = peak; }
          else if (peak >= secondPeak) { thirdPeak = secondPeak; secondPeak = peak; }
          else if (peak > thirdPeak) thirdPeak = peak;
          placed.push({ spots, tier: size < 0.4 || hair ? 2 : Math.min(2, fork), hair, thick: thickness * fine * (rich?.bold ?? 1), full: spots.length - 1, sprig: number, root, source, rank: hair ? fork - 1 : fork });
        });
      });
      // Every song's peaks end at the same height: measured by its third tallest
      // vein, so that one odd strand cannot hold the others down.
      const full = Math.max(0.001, placed.length >= 3 ? thirdPeak : placed.length === 2 ? secondPeak : firstPeak);
      for (const { spots } of placed) for (const spot of spots) {
        const up = spot[1] / full;
        spot[1] = up > 0.85 ? 0.85 + 0.15 * Math.tanh((up - 0.85) / 0.15) : up;
      }
      const scale = reach * grown * (rich && climb > 0 ? 1 - 0.45 * climb : 1);
      if (rich) placed = thinOut(placed, ceiling, width, reach, rich);
      let loose = breakAway(rich ? placed.filter(strand => !strand.hair) : placed, ceiling, width, seed, rich ? 0.45 : 1, look.loose, rich && !rich.tall ? 0.42 : 1);
      if (rich) {
        placed = graft(placed, seed, look.curl !== 1 || look.waves !== 1 || look.lean !== 1);
        const there = new Map(placed.map(strand => [strand.source, strand]));
        loose = loose.filter(({ of, spots }) => there.has(of) && spots[0][0] <= there.get(of).endX + 4);
        // Whatever carries a loose strand stays solid up to where it leaves.
        for (const { of, spots: [[startX]] } of loose) {
          const { spots, girth } = there.get(of), firstX = spots[0][0], firm = Math.max(0.36, Math.min(0.46, Math.max(...girth)));
          for (let at = 0; at < spots.length && spots[at][0] <= startX + 2; at++) {
            const along = (spots[at][0] - firstX) / Math.max(1, startX - firstX);
            girth[at] = Math.max(girth[at], firm * Math.min(1, along * 1.6));
          }
        }
      }
      liftOff(placed, loose, ceiling, width, seed);
      // Again for what is left over: moving some of them changes what stands where.
      const moves = [], returns = [], gone = new Map(), sooner = (root, x) => moves.reduce((sum, move) => sum + move(root, x - sum), 0), music = rich && blur(blur(level, 5), 5);
      for (let pass = 0; rich && pass < 3; pass++) {
        const rises = lateRises(placed, music, width);
        // Not too far in all, unless the loud stretch is long: what is pinned at its
        // end would be drawn out into streaks.
        for (const rise of rises) { const before = gone.get(rise.at) || 0; rise.late = Math.min(rise.late, Math.max(46, Math.min(66, (rise.end - rise.at) * 0.2)) - before); gone.set(rise.at, before + rise.late); }
        const move = earlier(rises);
        if (!rises.some(({ late }) => late > 2)) break;
        moves.push(move);
        if (!pass) for (const rise of rises) {
          returns.push(rise);
          const quiet = pick(music, rise.at - 14), full = pick(music, rise.at + 16);
          comeback.push({ x: rise.at - 3, run: 50 + 0.8 * reach, soft: 9, share: 0.6 * Math.min(1, Math.max(0, full - quiet - 0.2) / 0.3) });
        }
        const shares = new Map(), shift = (spots, root, share) => (move(root, root) > 0.5 ? spots.map(([x, up]) => [Math.max(0, x - move(root, x) * share), up]) : spots);
        for (const strand of placed) {
          const share = strand.hair ? 0.5 : 1;
          shares.set(strand.source, [strand.root, share]);
          strand.spots = shift(strand.spots, strand.root, share);
        }
        for (const strand of loose) if (shares.has(strand.of)) {
          const own = shares.get(strand.of);
          strand.lead = shift(strand.lead, ...own);
          strand.spots = shift(strand.spots, ...own);
        }
      }
      // The quiet before stays clear all the same: what was moved into it keeps
      // low there, and comes up just before the music does, one after another.
      const wait = (spots, root, sprig) => {
        const rise = returns.find(({ at, end }) => root >= at - 12 && root < end);
        if (!rise || spots[0][0] > rise.at) return spots;
        const lead = 9 + 22 * ((sprig * 4.326) % 1);
        const next = spots.map(([x, up]) => {
          if (x > rise.at + 12) return [x, up];
          const most = Math.max(0.02, pick(ceiling, x + lead)), over = up / most;
          return [x, over > 0.5 ? most * (0.5 + 0.5 * Math.tanh((over - 0.5) / 0.5)) : up];
        });
        // Rounded, so that it bends up and over instead of turning a corner.
        for (let pass = 0; pass < 14; pass++) {
          let previous = next[0][1];
          for (let index = 1; index < next.length - 1 && next[index][0] < rise.at + 45; index++) {
            const current = next[index][1];
            next[index][1] = (previous + 2 * current + next[index + 1][1]) / 4;
            previous = current;
          }
        }
        return next;
      };
      if (returns.length) {
        const own = new Map(placed.map(({ source, root, sprig }) => [source, [root, sprig]]));
        for (const strand of placed) strand.spots = wait(strand.spots, strand.root, strand.sprig);
        for (const strand of loose) if (own.has(strand.of)) {
          strand.lead = strand.lead.length ? wait(strand.lead, ...own.get(strand.of)) : strand.lead;
          strand.spots = wait(strand.spots, ...own.get(strand.of));
        }
      }
      if (rich) for (const { girth, shown } of placed) if (shown) for (let at = 0; at < girth.length; at++) girth[at] *= shown[at];
      if (rich) embroider({ placed, loose, width, unit, line, reach, scale, seed, flow, thread, detail, pick, back, roots, tiers, look, sooner, low: !rich.tall, below: under, whole: x => holes.every(([from, to]) => x < from - spread * 1.5 || x > to + spread * 3) });
      for (const { spots, tier, thick, full, hair, girth, shown } of placed) {
        if (girth) { thread(hair ? hairs : tiers[tier], spots.map(([x, up]) => [x, flow(x) - up * scale]), t => girth[Math.round(t * (girth.length - 1))]); continue; }
        const kept = (spots.length - 1) / full; // Less than 1 for a strand that broke.
        thread(hair ? hairs : tiers[tier], spots.map(([x, up]) => [x, flow(x) - up * scale]), t => thick * (1 - 0.88 * t * kept) * (shown ? shown[Math.round(t * (shown.length - 1))] : 1));
      }
      // A loose strand is the same strand going on: it starts as thick and as
      // bright as that one is there, and its light carries on to the tip.
      for (const { spots, lead, from, of, tier, bead } of loose) {
        const [startX, startUp] = spots[0], strand = rich && placed.find(({ source }) => source === of);
        let start = from;
        if (strand) { const near = strand.spots.findIndex(([x]) => x >= startX); start = strand.girth[near < 0 ? strand.girth.length - 1 : near]; }
        const shown = Math.min(1, grown * 2), run = [...lead, ...spots].map(([x, up]) => [x, flow(x) - up * scale]);
        const joint = lead.length / (run.length - 1), tip = Math.min(rich ? 0.36 : 0.26, Math.max(start, 0.3)), path = new Path2D();
        thread(path, run, t => { const at = Math.max(0, (t - joint) / (1 - joint)); return (start + (tip - start) * at * (2 - at)) * shown; });
        const [endX, endY] = run[run.length - 1];
        if (bead && endX <= width - 6 && endY >= 2 && holes.every(([from, to]) => endX < from - spread * 1.5 || endX > to + spread * 3)) { path.moveTo((endX + bead) * unit, endY * unit); path.arc(endX * unit, endY * unit, bead * unit, 0, Math.PI * 2); }
        free.push([path, TIERS[tier], { from: startX, to: endX, height: startUp * grown }]);
      }
    }
    const all = [[back, 0.3], [roots, 0.62 * look.roots, 'down'], [hairs, 0.5], [tiers[2], TIERS[2]], [tiers[1], TIERS[1]], [tiers[0], TIERS[0]], [stem, 0.85]].slice(rich ? 0 : 3).concat(free);
    return Object.assign(all, { comeback, stem });
  }
  // Where the music returns after a pause the drawing starts at its brightest,
  // and settles within `run` pixels: it is laid over itself once more there.
  let patch = null;
  function lightUp(layer, spots, unit) {
    const context = layer.getContext('2d');
    for (const { x, run, share, soft = 2 } of spots) {
      const left = Math.max(0, Math.round((x - 5 - soft) * unit)), across = Math.min(layer.width - left, Math.round((run + 5 + soft) * unit));
      if (!(share > 0.02) || across < 2) continue;
      patch ??= typeof document === 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
      patch.width = across;
      patch.height = layer.height;
      const paint = patch.getContext('2d'), fade = paint.createLinearGradient(0, 0, across, 0), start = soft * unit / across;
      fade.addColorStop(0, 'transparent');
      for (const [at, left] of [[0, 1], [0.22, 0.8], [0.5, 0.4], [0.78, 0.1], [1, 0]]) fade.addColorStop(start + (1 - start) * at, `rgba(0, 0, 0, ${(left * Math.min(1, share)).toFixed(3)})`);
      paint.drawImage(layer, -left, 0);
      paint.globalCompositeOperation = 'destination-in';
      paint.fillStyle = fade;
      paint.fillRect(0, 0, across, layer.height);
      context.globalCompositeOperation = 'lighter';
      context.drawImage(patch, left, 0);
      context.globalCompositeOperation = 'source-over';
    }
  }
  // Reuse the same gradient stops across frames of a song transition.
  // Weak keys let discarded list canvases release their paints.
  const veinPaints = new WeakMap();
  function fillVeins(layer, color, paths, { pixelWidth, pixelHeight, unit, line, reach, below = 0, fades, gain = 1, glass = false }) {
    if (layer.width !== pixelWidth) layer.width = pixelWidth;
    if (layer.height !== pixelHeight) layer.height = pixelHeight;
    const context = layer.getContext('2d');
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, pixelWidth, pixelHeight);
    // Where threads cross, keep the brighter one instead of adding them up.
    context.globalCompositeOperation = 'lighten';
    const signature = [color, unit, line, reach, below, gain, glass].join(':');
    let paint = veinPaints.get(layer);
    if (!paint || paint.signature !== signature || paint.fades !== fades) {
      paint = { signature, fades, colors: rgba(color), gradients: [] };
      veinPaints.set(layer, paint);
    }
    let last = null;
    for (let i = 0; i < paths.length; i++) {
      const [path, strength, kind] = paths[i];
      let entry = paint.gradients[i];
      if (!entry || entry.strength !== strength || entry.kind !== kind) {
        const [r, g, b, a] = paint.colors;
        const along = typeof kind === 'object';
        const fade = along ? context.createLinearGradient(kind.from * unit, 0, kind.to * unit, 0) : context.createLinearGradient(0, line * unit, 0, (kind === 'down' ? line + below : line - reach) * unit);
        // A loose strand: from the light of the strand it leaves, slowly up to a soft glow.
        const first = along && fadeAt(fades, kind.height), glow = along && first + Math.max(0, 0.55 - first) * 0.6;
        for (const [stop, left] of (along ? [[0, first], [0.2, first + (glow - first) * 0.12], [0.65, first + (glow - first) * 0.85], [1, glow]] : fades)) {
          // Over a picture a faint strand has to be see-through: dark grey would be a dark line there.
          const light = a * strength * left * gain * (glass ? 0.86 : 1);
          fade.addColorStop(stop, glass ? `rgba(${r}, ${g}, ${b}, ${light.toFixed(3)})` : `rgb(${[r, g, b].map(value => Math.round(value * light)).join(', ')})`);
        }
        entry = paint.gradients[i] = { strength, kind, fade };
      }
      if (path === paths.stem) { last = entry.fade; continue; }
      context.fillStyle = entry.fade;
      context.fill(path);
    }
    if (paths.comeback?.length) lightUp(layer, paths.comeback, unit);
    if (last) { // The line itself stays the same all along.
      context.globalCompositeOperation = 'lighten';
      context.fillStyle = last;
      context.fill(paths.stem);
    }
    context.globalCompositeOperation = 'source-over';
  }
  // The bottom player's waveform: one vein that climbs and falls with the
  // music, with threads that part from it and hairs that hang from it.
  // How loud each moment is, compared with the rest of this song: its quietest
  // parts lie low and its loudest reach the top, whatever the song.
  function climbHeights(values, count) {
    let energy = new Float32Array(count);
    for (let index = 0; index < count; index++) {
      const start = Math.floor(index * values.length / count), end = Math.max(start + 1, Math.floor((index + 1) * values.length / count));
      let sum = 0;
      for (let point = start; point < end; point++) sum += 1 - (1 - Math.min(1, values[point] || 0)) ** (2 / 3); // As SoundCloud draws them.
      energy[index] = sum / (end - start);
    }
    for (let pass = 0; pass < 2; pass++) {
      energy = energy.map((value, index) => (energy[Math.max(0, index - 1)] + 2 * value + energy[Math.min(count - 1, index + 1)]) / 4);
    }
    const loudest = energy.reduce((most, value) => Math.max(most, value), 0.0001);
    const order = energy.filter(value => value > loudest * 0.2).sort();
    const high = order[Math.floor(order.length * 0.96)] ?? loudest;
    // A song that is loud all the way stays up: small differences are not blown up.
    const low = Math.min(order[Math.floor(order.length * 0.04)] ?? 0, high - Math.max(0.1, high * 0.2));
    return energy.map(value => {
      const place = Math.max(0, Math.min(1, (value - low) / (high - low)));
      const height = 0.2 + 0.8 * (place * place * (3 - 2 * place) * 0.6 + place * 0.4);
      // Only real quiet goes all the way down.
      return Math.max(0.03, (height * Math.min(1, value / Math.max(0.0001, low * 0.9))) * 1.05 - 0.05);
    });
  }
  // How far up the vein is at a spot (0-1 across), in CSS pixels from the top.
  function climbAt(heights, share, width, look = looks.bar) {
    const at = Math.max(0, Math.min(1, share)) * (heights.length - 1), index = Math.floor(at);
    const height = heights[index] + ((heights[index + 1] ?? heights[index]) - heights[index]) * (at - index);
    const ease = value => { const part = Math.max(0, Math.min(1, value)); return part * part * (3 - 2 * part); };
    return CLIMB_FOOT - (CLIMB_FOOT - CLIMB_TOP) * look.height * height * ease(share * width / 9) * ease((1 - share) * width / 9);
  }
  // Which hairs and threads a song has. That does not depend on how loud it is,
  // so nothing jumps about while one song's shape glides into the next.
  const climbPlans = new Map();
  function planClimb(width, seed, look) {
    const name = `${width}:${seed}:${look.density}:${look.loose}`;
    if (climbPlans.has(name)) {
      const plan = climbPlans.get(name);
      climbPlans.delete(name);
      climbPlans.set(name, plan);
      return plan;
    }
    let state = seed | 0;
    const random = () => {
      state = (state + 0x6D2B79F5) | 0;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    };
    const hairs = [], threads = [];
    for (let x = 3; x < width - 2; x += (0.9 + random() * 1.5) / look.density) {
      hairs.push({ x, long: random() < 0.3 ? 0.97 : 0.2 + 0.65 * random(), lean: 2 + 9 * random(), bow: (random() - 0.5) * 2.4, light: 0.32 + 0.5 * random() ** 1.5 });
    }
    for (let left = Math.round(width / 11 * look.loose); left > 0; left--) {
      threads.push({ x: width * random(), long: 26 + 64 * random(), drop: 2 + 8.5 * random(), light: 0.45 + 0.4 * random(), phase: 6.3 * random() });
    }
    const plan = { hairs, threads };
    climbPlans.set(name, plan);
    if (climbPlans.size > 6) climbPlans.delete(climbPlans.keys().next().value);
    return plan;
  }
  let climbUps = new Float32Array(0);
  const bendsByCount = new Map();
  function bendTable(count, tips) {
    let table = bendsByCount.get(count);
    if (!table || table.tips !== tips) {
      const points = Array.from({length: count + 1}, (_, i) => {
        const t = i / count;
        return { t, lean: t ** 1.6, bow: Math.sin(t * Math.PI), fade: (1 - t) ** (.75 * tips) };
      });
      table = { tips, points };
      bendsByCount.set(count, table);
    }
    return table.points;
  }
  let climbSketch = null; // Drawn here once in white, then tinted for each layer.
  function drawVeins(heights) {
    if (!veinMix.length) settleVeins(source?.key);
    drawClimb([base, played, glowLayer], heights, { ...geometry, mix: veinMix, look: looks.bar });
    hoverDirty = true;
    if (hoverLayer && hoverRatio !== null && wrapper?.classList.contains(HOVERING)) copyHover();
    if (observedBar?.isConnected) placeNeedle(progressRatio(observedBar));
  }
  function drawClimb([base, played, glowLayer], heights, { pixelWidth, pixelHeight, gray, mix, look }) {
    climbSketch ??= document.createElement('canvas');
    if (climbSketch.width !== pixelWidth) climbSketch.width = pixelWidth;
    if (climbSketch.height !== pixelHeight) climbSketch.height = pixelHeight;
    const context = climbSketch.getContext('2d'), scale = pixelHeight / HEIGHT, width = pixelWidth / scale;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    context.globalCompositeOperation = 'source-over';
    context.clearRect(0, 0, pixelWidth, pixelHeight);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.globalCompositeOperation = 'lighten'; // Where threads cross, the brighter one shows.
    context.strokeStyle = '#fff';
    context.lineJoin = 'round';
    // The vein's height at every half pixel, looked up from here on.
    const length = Math.ceil(width * 2) + 2;
    if (climbUps.length !== length) climbUps = new Float32Array(length);
    const ups = climbUps;
    for (let i = 0; i < length; i++) ups[i] = climbAt(heights, i / 2 / width, width, look);
    const vein = x => ups[Math.max(0, Math.min(ups.length - 1, Math.round(x * 2)))];
    // A strand through points, each stretch with its own width and light.
    const strand = (count, point, thick, light) => {
      let [bx, by] = point(0), ax = bx, ay = by;
      for (let index = 1; index <= count; index++) {
        const [cx, cy] = point(index), mx = (bx + cx) / 2, my = (by + cy) / 2, share = index / count, strength = light(share, cx);
        if (strength > 0.012) {
          context.globalAlpha = Math.min(1, strength);
          context.lineWidth = thick(share) * look.thick;
          context.beginPath();
          context.moveTo(ax, ay);
          context.quadraticCurveTo(bx, by, mx, my);
          context.stroke();
        }
        ax = mx; ay = my; bx = cx; by = cy;
      }
    };
    // The same in one go, without seams, where width and light stay the same.
    const cord = (count, point, thick, light, closed) => {
      let drawing = false, [ax, ay] = point(0);
      context.globalAlpha = light;
      context.lineWidth = thick * look.thick;
      context.beginPath();
      for (let index = 1; index <= count; index++) {
        const [x, y] = point(index);
        if (closed && closed(x)) drawing = false;
        else {
          if (!drawing) context.moveTo(ax, ay);
          context.lineTo(x, y);
          drawing = true;
        }
        ax = x; ay = y;
      }
      context.stroke();
    };
    // Brief pauses: what hangs from the vein is gone there, and the vein itself
    // thins out to a faint thread for a moment.
    const openIn = seeds => {
      const holes = seeds.flatMap(seed => (veinCuts.get(seed) || []).map(({ from, to }) => [from * width, Math.max(to * width, from * width + 2)]));
      if (!holes.length) return null;
      return x => {
        let left = 1;
        for (let i = 0; i < holes.length; i++) {
          // Leaves softly, and is back all at once when the music is.
          const [from, to] = holes[i], on = to - 1.5, off = Math.min(from + 1, on - 4);
          if (x <= off - 7 || x >= on + 2) continue;
          const part = x < (off + on) / 2 ? (off - x) / 7 : (x - on) / 2;
          if (part <= 0) return 0;
          left = Math.min(left, part * part * (3 - 2 * part));
        }
        return left;
      };
    };
    // While one song's drawing gives way to the next both are drawn, in fewer steps.
    const [bends, stride] = mix.length > 1 ? [3, 6] : [7, 3];
    const bend = bendTable(bends, look.tips);
    for (const { seed, grown } of mix) {
      const { hairs, threads } = planClimb(Math.round(width), seed, look), open = openIn([seed]);
      for (const { x, long, lean, bow, light } of hairs) {
        const top = vein(x), room = CLIMB_FOOT - top, strength = light * grown * (open ? open(x) : 1);
        if (room < 2 || strength < 0.02) continue;
        const run = room * long, aside = -lean * run / 30, curve = bow * Math.min(1, run / 14);
        // Avoid one array and multiple transcendental functions per segment.
        let ax = x, ay = top, bx = x, by = top;
        for (let i = 1; i <= bends; i++) {
          const { t, lean, bow, fade } = bend[i];
          const cx = x + aside * lean + curve * bow, cy = top + run * t;
          const mx = (bx + cx) / 2, my = (by + cy) / 2;
          const alpha = strength * fade;
          if (alpha <= .012) break;
          context.globalAlpha = Math.min(1, alpha);
          context.lineWidth = .95 * (1 - .65 * t) * look.thick;
          context.beginPath();
          context.moveTo(ax, ay);
          context.quadraticCurveTo(bx, by, mx, my);
          context.stroke();
          ax = mx; ay = my; bx = cx; by = cy;
        }
      }
      for (const { x, long, drop, light, phase } of threads) {
        const run = Math.min(long, width - 3 - x), steps = Math.floor(run / stride);
        if (steps < 3) continue;
        strand(steps, index => {
          const at = x + index * stride, t = Math.min(1, at / long - x / long), part = Math.min(1, t * 1.4);
          return [at, Math.min(CLIMB_FOOT, vein(at) + drop * part * part * (3 - 2 * part) * (1 + 0.25 * Math.sin(at / 9 + phase)))];
        }, t => 1 - 0.7 * t, (t, at) => light * grown * (open ? open(at) : 1) * (1 - t) ** (0.7 * look.tips));
      }
    }
    // The vein: a few threads wound together.
    const steps = Math.floor(width / 2), open = openIn(mix.filter(({ grown }) => grown > 0.5).map(({ seed }) => seed));
    for (const [aside, thick, light, turn] of [[0, 1.35, 1, 13], [1.3, 0.75, 0.8, 17], [-1.2, 0.7, 0.7, 11], [2.1, 0.6, 0.5, 23]]) {
      const point = index => { const x = index / steps * width; return [x, vein(x) + aside * Math.sin(x / turn + aside * 2)]; };
      cord(steps, point, thick, light, open && (x => open(x) < 0.8)); // The two overlap a little.
      if (open) strand(steps, point, () => thick, (t, x) => { const left = open(x); return left < 1 ? light * (aside ? left : 0.28 + 0.72 * left) : 0; });
    }
    // Brightest where the music returns: after such a pause, and where the vein
    // climbs from a quiet part to a loud one.
    const comeback = mix.flatMap(({ seed, grown }) => (veinCuts.get(seed) || []).map(({ to }) => ({ x: to * width, run: 46, share: 0.75 * grown })));
    for (let x = 16; x < width - 20; x += 2) {
      const climb = at => (vein(at - 7) - vein(at + 7)) / (CLIMB_FOOT - CLIMB_TOP);
      if (climb(x) < 0.3) continue;
      let at = x;
      for (let next = x; next < x + 16; next += 2) if (climb(next) > climb(at)) at = next;
      comeback.push({ x: at + 1, run: 52, soft: 7, share: 0.75 * Math.min(1, (climb(at) - 0.2) / 0.4) });
      x = at + 24;
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.globalAlpha = 1;
    lightUp(climbSketch, comeback, scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.globalCompositeOperation = 'lighten';
    // A trace of the ground below it.
    strand(Math.ceil(width / 6), index => [Math.min(width, index * 6), CLIMB_FOOT + 0.3], () => 0.6, () => 0.16);
    const dimmed = (color, by) => { if (by === 1) return color; const [r, g, b, a] = rgba(color); return `rgba(${r}, ${g}, ${b}, ${Math.min(1, a * by).toFixed(3)})`; };
    for (const [layer, color, more] of [[base, dimmed(gray, look.light * look.rest)], [played, dimmed('#e6e6e1', Math.min(1, look.light)), look.light - 1], [glowLayer, '#fff']]) {
      if (!layer) continue;
      if (layer.width !== pixelWidth) layer.width = pixelWidth;
      if (layer.height !== pixelHeight) layer.height = pixelHeight;
      const paint = layer.getContext('2d');
      paint.globalCompositeOperation = 'copy';
      paint.drawImage(climbSketch, 0, 0);
      if (more > 0) { // Brighter than it was drawn: once more over itself.
        paint.globalCompositeOperation = 'source-over';
        paint.globalAlpha = Math.min(1, more);
        paint.drawImage(climbSketch, 0, 0);
        paint.globalAlpha = 1;
      }
      paint.globalCompositeOperation = 'source-in';
      paint.fillStyle = color;
      paint.fillRect(0, 0, pixelWidth, pixelHeight);
      paint.globalCompositeOperation = 'source-over';
    }
  }
  // The ball sits on the vein, wherever that is right now.
  function placeNeedle(progress) {
    if (!needle || !geometry?.veined || !shown) return;
    const top = `calc(50% + ${(climbAt(shown, progress, geometry.pixelWidth * HEIGHT / geometry.pixelHeight) - HEIGHT / 2).toFixed(1)}px)`;
    if (needle.style.top !== top) needle.style.top = top;
  }
  // The finer work on the big waveforms: a second layer behind for depth,
  // threads that run from one vein to the next, roots under the line, and a
  // few beads where strands end.
  function embroider({ placed, loose, width, unit, line, reach, scale, seed, flow, thread, detail, pick, back, roots, tiers, look, sooner, low, below, whole }) {
    const chance = n => { const value = Math.sin((n + (seed >>> 0) % 911) * 78.233) * 43758.5453; return value - Math.floor(value); };
    const mains = placed.filter(strand => !strand.hair && strand.spots.length > 6);
    // Every strand's height at each whole pixel, so that neighbors are quick to find.
    const known = mains.map(({ spots }) => {
      const first = Math.ceil(spots[0][0]), ups = new Float32Array(Math.max(0, Math.floor(spots[spots.length - 1][0]) - first + 1));
      for (let index = 1, at = 0; index < spots.length && at < ups.length; index++) {
        const [ax, ay] = spots[index - 1], [bx, by] = spots[index];
        while (at < ups.length && first + at <= bx) { ups[at] = ay + (by - ay) * (first + at - ax) / Math.max(0.01, bx - ax); at++; }
      }
      return { first, ups };
    });
    // Preserve strand order, including ties, while ignoring distant strands.
    const buckets = Array.from({ length: (width >> 5) + 1 }, () => []);
    for (let i = 0; i < known.length; i++) {
      const { first, ups } = known[i];
      const last = Math.min(width, first + ups.length - 1);
      for (let bin = Math.max(0, first >> 5); bin <= (last >> 5); bin++) buckets[bin].push(i);
    }
    const heightAt = (index, x) => {
      const { first, ups } = known[index], at = Math.round(x) - first;
      return at >= 0 && at < ups.length ? ups[at] : null;
    };
    // Behind: echoes of the main strands, drifted aside and a little taller.
    mains.forEach(({ spots, girth, tier }, index) => {
      if (tier > 1 && index % 2) return;
      const aside = 5 + 9 * chance(index), taller = 1.04 + 0.16 * chance(index + 0.4);
      thread(back, spots.map(([x, up]) => [x + aside, flow(x) - up * taller * scale]), t => girth[Math.round(t * (girth.length - 1))] * 0.95);
    });
    // Links, from one vein over to its neighbor.
    for (let x = 10, number = 0; x < width - 40; number++, x += (7 + 13 * chance(number * 3 + 1)) / look.density) {
      const reachOver = 12 + 20 * chance(number * 3 + 2);
      const near = [];
      for (const strand of buckets[Math.round(x) >> 5]) {
        const up = heightAt(strand, x);
        if (up !== null && up > 0.05) near.push({ strand, up });
      }
      near.sort((a, b) => a.up - b.up);
      if (near.length < 2) continue;
      const from = near[Math.floor(chance(number * 7) * (near.length - 1))];
      const over = near.filter(({ up, strand }) => strand !== from.strand && Math.abs(up - from.up) > 0.06 && Math.abs(up - from.up) < 0.45);
      const to = over[Math.floor(chance(number * 11) * over.length)];
      const end = to && heightAt(to.strand, x + reachOver);
      if (end == null) continue;
      const points = [], belly = (chance(number * 5) - 0.5) * 0.14;
      for (let t = 0; t <= 1.001; t += 0.1) {
        const eased = t * t * (3 - 2 * t);
        points.push([x + reachOver * t, flow(x + reachOver * t) - (from.up + (end - from.up) * eased + belly * Math.sin(Math.PI * t)) * scale]);
      }
      // Fullest where it joins, thinnest in the middle.
      thread(tiers[1], points, t => (0.5 - 0.28 * Math.sin(Math.PI * t)) * Math.min(1, 0.2 + t * 6, 0.2 + (1 - t) * 6));
    }
    // Roots: a sparser growth under the line, with a drawing of its own.
    if (look.roots) planVeins(width, seed + 7919, true, look).sprigs.forEach(({ root, threads, hair }, number) => {
      if (hair ? number % 3 : number % 4 === 3) return;
      const size = pick(detail, root + 14);
      if (size < 0.05) return;
      for (const { points, thickness } of threads) {
        const run = [];
        for (const [x, y] of points) {
          const at = root + x * 0.62 * look.lean;
          if (at < 2 || at > width - 4) continue;
          const to = Math.max(2, at - 0.6 * sooner(root, at));
          run.push([to, flow(to) + Math.min(1, y * 0.95) * Math.min(1, size * 1.25, at / 14, (width - at) / 24) * below]);
        }
        if (run.length > 4) thread(roots, run, t => thickness * 0.62 * (0.4 + 0.6 * size) * Math.min(1, 0.15 + t * 5) * (1 - 0.88 * t));
      }
    });
    // Beads at the ends of the loose strands and of a few others. Each belongs
    // to its strand: same light, and the strand reaches it without fading away.
    loose.forEach((strand, index) => { if (chance(index * 17 + 3) < (low ? 0.4 : 0.6)) strand.bead = (0.7 + 0.45 * chance(index + 0.7)) * (low ? 0.75 : 1); });
    mains.forEach(({ spots, full, girth, tier }, index) => {
      if (spots.length - 1 !== full || chance(index * 19 + 5) >= 0.09) return;
      const [x, up] = spots[spots.length - 1], y = flow(x) - up * scale, radius = 0.55 + 0.3 * chance(index + 0.9);
      if (x > width - 6 || y < 2 || !whole(x)) return;
      for (let at = girth.length >> 1; at < girth.length; at++) girth[at] = Math.max(girth[at], Math.min(0.32, girth[girth.length >> 1]));
      tiers[tier].moveTo((x + radius) * unit, y * unit);
      tiers[tier].arc(x * unit, y * unit, radius * unit, 0, Math.PI * 2);
    });
  }

  // Change what is shown. With something already drawn, the bars glide from
  // their current heights to the new ones; otherwise the new shape appears at once.
  function setSource(next) {
    source = next;
    if (wrapper) wrapper.classList.toggle(LOADING, next.kind !== 'waveform');
    startMorph();
  }
  function startMorph() {
    if (!geometry || !shown || drawnSource === source) return;
    drawnSource = source;
    const to = targetHeights(geometry.count);
    if (reducedMotion?.matches) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
      morph = null;
      settleVeins(source?.key);
      shown = to;
      draw(shown);
      return;
    }
    morph = {
      from: Float32Array.from(shown),
      veins: veinMix,
      seed: veinSeed(source?.key),
      to,
      start: performance.now(),
      duration: source?.kind === 'waveform' ? TO_WAVEFORM_MS : TO_PLACEHOLDER_MS,
    };
    if (!frame) frame = requestAnimationFrame(animate);
  }
  function animate(now) {
    frame = 0;
    if (!morph || !geometry || morph.to.length !== shown?.length) { morph = null; return; }
    const progress = Math.min(1, Math.max(0, (now - morph.start) / morph.duration));
    const eased = 1 - (1 - progress) ** 3;
    for (let index = 0; index < shown.length; index++) {
      shown[index] = morph.from[index] + (morph.to[index] - morph.from[index]) * eased;
    }
    veinMix = glideVeins(morph.veins, morph.seed, eased);
    draw(shown);
    if (progress < 1) frame = requestAnimationFrame(animate);
    else morph = null;
  }

  function makeLayer(extraClass) {
    const layer = document.createElement('canvas');
    layer.className = `sc-bottom-waveform-canvas${extraClass ? ` ${extraClass}` : ''}`;
    layer.setAttribute('aria-hidden', 'true');
    return layer;
  }

  function paint() {
    if (unsupported) return;
    const bar = wrapper.querySelector('.playbackTimeline__progressBar');
    if (!bar) { detach(); return; }
    // Proportional time digits otherwise change the flex space every second,
    // changing the number of waveform bars and making the peaks stretch/jump.
    timeline = wrapper.closest('.playbackTimeline');
    if (timeline && !timeline.classList.contains(PLAYER)) timeline.classList.add(PLAYER);
    // ResizeObserver keeps this current; measure directly only before its first report.
    const width = wrapperWidth || wrapper.getBoundingClientRect().width;
    if (width <= 0) return;
    if (!base?.isConnected || !played?.isConnected || !hoverLayer?.isConnected ||
        !cursorLine?.isConnected || !timeTag?.isConnected) {
      base?.remove();
      played?.remove();
      hoverLayer?.remove();
      cursorLine?.remove();
      timeTag?.remove();
      glowLayer?.remove();
      needle?.remove();
      base = makeLayer('');
      hoverLayer = makeLayer('sc-bottom-waveform-hover');
      played = makeLayer('sc-bottom-waveform-played');
      if (!base.getContext('2d') || !played.getContext('2d') || !hoverLayer.getContext('2d')) { unsupported = true; detach(); return; }
      cursorLine = document.createElement('span');
      cursorLine.className = 'sc-bottom-waveform-cursor';
      cursorLine.setAttribute('aria-hidden', 'true');
      timeTag = document.createElement('span');
      timeTag.className = 'sc-bottom-waveform-time';
      timeTag.setAttribute('aria-hidden', 'true');
      glowLayer = makeLayer('sc-bottom-waveform-glow');
      needle = makeNeedle(document);
      lastNow = '';
      wrapper.append(base, hoverLayer, played, glowLayer, needle, cursorLine, timeTag);
      watchHover(wrapper);
      layerSignature = lastClip = lastHoverClip = '';
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    // Reading computed styles forces a style recalculation, so do it rarely.
    if (!colors || Date.now() - themeCheckedAt > THEME_MS) {
      colors = themeColors(bar);
      themeCheckedAt = Date.now();
    }
    const { gray, orange, highlight, ink, veined } = colors;
    const signature = `${width}:${dpr}:${gray}:${orange}:${veined}`;
    if (signature !== layerSignature) {
      const count = Math.max(1, Math.floor(width / 3));
      wrapper.style.setProperty('--sc-wf-accent', orange);
      wrapper.style.setProperty('--sc-wf-ink', ink);
      geometry = {
        count, gray, orange, highlight, veined,
        pixelWidth: Math.max(1, Math.round(width * dpr)),
        pixelHeight: Math.round(HEIGHT * dpr),
        unit: Math.max(1, Math.round(dpr)), // One CSS pixel, in device pixels.
        baseline: Math.round(HEIGHT * 0.72 * dpr),
      };
      // A new size starts from the current target; a theme change keeps the shape.
      if (!shown || shown.length !== count || shownVeined !== veined) {
        shownVeined = veined;
        shown = targetHeights(count);
        settleVeins(source?.key);
        morph = null;
        drawnSource = source;
      }
      draw(shown);
      lastClip = '';
      layerSignature = signature;
      // The song changed while nothing was drawn: glide to it now.
      startMorph();
    }
    wrapper.classList.toggle(LOADING, source?.kind !== 'waveform');
    if (observedBar !== bar) {
      observer.disconnect();
      observer.observe(bar, { attributes: true, attributeFilter: ['style'] });
      observedBar = bar;
    }
    if (!wrapper.classList.contains(READY)) wrapper.classList.add(READY);
    updateProgress();
  }

  // ---- The big waveforms, in lists and on song pages (Harkonnen only) ----
  // SoundCloud has already drawn each of these, so the shape is read from its
  // own canvas: nothing is downloaded. The veins go underneath, SoundCloud's
  // bars are hidden, and its clicks, comments and times keep working on top.
  const BIG = '.sound__waveform .waveform, .fullHero__waveform .waveform';
  const playingWaves = new Set();
  const nearbyWaves = new Set();
  const bigs = new Map(); // Waveform element -> what is known and drawn for it.
  const bigSizes = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
    for (const { target, contentRect } of entries) {
      const big = bigs.get(target);
      if (big && Math.abs(contentRect.width - big.width) > 1) { big.width = big.tries = big.retryAt = 0; queueBig(); }
    }
  }) : null;
  const bigNear = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
    for (const entry of entries) {
      const big = bigs.get(entry.target);
      if (!big) continue;
      big.near = entry.isIntersecting;
      if (big.near) {
        nearbyWaves.add(entry.target);
        if (!big.width) big.tries = big.retryAt = 0; // Whatever was wrong last time: look again.
      }
      else nearbyWaves.delete(entry.target);
      // Far off screen: let go of the canvases, but remember the song's shape.
      if (!big.near && (big.width || big.paths)) {
        for (const name of ['base', 'lit']) { big[name]?.remove(); big[name] = null; }
        entry.target.classList.remove(BIG_READY, 'sc-big-playing');
        big.width = big.asked = 0;
        big.paths = null;
        big.drawn = false;
        playingWaves.delete(entry.target);
      }
    }
    queueBig();
  }, { rootMargin: '1500px 0px' }) : null;
  // Shapes already read, by song: a row that comes back needs no waiting.
  const bigShapes = new Map();
  // SoundCloud draws its bars only once a row is on screen. The Likes & Long
  // Lists script marks each row with the address of its waveform, so the shape
  // can be worked out before that, exactly as SoundCloud will draw it.
  const earlyWaves = new Map(); // Address -> its samples (0-1), or null while they are on their way.
  const linesSeen = new Map();  // Height of a waveform -> where SoundCloud had its line.
  function earlyShape(element, width, height, here = false) {
    const address = element.closest('[data-sc-wave]')?.getAttribute('data-sc-wave');
    if (!address) return null;
    const samples = earlyWaves.get(address);
    if (samples === undefined && !here) loadEarly(address);
    if (!samples) return null;
    const count = Math.max(8, Math.floor(width / 3)), bars = new Float32Array(count);
    for (let index = 0; index < count; index++) bars[index] = 1 - (1 - samples[Math.min(samples.length - 1, Math.floor(index * 3 / width * samples.length))]) ** (2 / 3);
    return bars.some(bar => bar > 0.04) ? { bars, line: linesSeen.get(height) ?? 0.683 } : null;
  }
  function loadEarly(address) {
    let url;
    earlyWaves.set(address, null);
    try { url = waveformURL(address); } catch { return; }
    // From the browser's cache if it is there already.
    fetch(url, { credentials: 'omit' }).then(response => (response.ok ? response.json() : Promise.reject(new Error(String(response.status)))))
      .catch(async () => JSON.parse((await request(url, true)).text))
      .then(data => {
        earlyWaves.set(address, Float32Array.from(validateSamples(data)));
        if (earlyWaves.size > 400) earlyWaves.delete(earlyWaves.keys().next().value);
        for (const element of nearbyWaves) { const big = bigs.get(element); if (big && !big.width && big.retryAt < Infinity) big.retryAt = 0; }
        queueBig();
      }).catch(() => { /* SoundCloud's own bars are read once they are there. */ });
  }
  // Bar heights (0-1) and the line they stand on, from SoundCloud's canvas.
  // Null while it is still empty, or if the browser does not allow reading it.
  function readBars(canvas, width) {
    const { width: across, height: down } = canvas;
    if (!across || !down) return null;
    let data;
    try { data = canvas.getContext('2d').getImageData(0, 0, across, down).data; } catch { return null; }
    const ratio = across / width, count = Math.max(8, Math.floor(width / 3));
    const alphaAt = (x, y) => data[(y * across + x) * 4 + 3];
    // Bars are 2px of every 3: look at the middle of each.
    const columns = Array.from({ length: count }, (_, index) => Math.min(across - 1, Math.round((index * 3 + 1) * ratio)));
    let strongest = 0;
    scan: for (let y = 0; y < down; y += 2) for (const x of columns) {
      strongest = Math.max(strongest, alphaAt(x, y));
      if (strongest === 255) break scan;
    }
    if (strongest < 12) return null;
    const solid = strongest * 0.4;
    // The thin gap between the bars and their reflection.
    let line = Math.round(down * 0.66), emptiest = Infinity;
    for (let y = Math.round(down * 0.5); y < down * 0.85; y++) {
      let filled = 0;
      for (const x of columns) if (alphaAt(x, y) > solid) filled++;
      if (filled < emptiest) { emptiest = filled; line = y; if (!filled) break; }
    }
    if (emptiest > count * 0.5) line = Math.round(down * 0.66);
    const bars = Float32Array.from(columns, x => {
      for (let y = 0; y < line; y++) if (alphaAt(x, y) > solid) return (line - y) / line;
      return 0;
    });
    return bars.some(height => height > 0.04) ? { bars, line: line / down } : null;
  }
  // The same, from the bars of a rebuilt page.
  function readFrameBars(element) {
    const svg = element.querySelector(':scope > [role="slider"] > svg'), box = svg?.viewBox.baseVal;
    const rects = svg?.querySelector(':scope > g > g')?.children;
    if (!box?.height || !rects?.length) return null;
    // The top half of the bars: they all end on the line.
    const line = rects[0].y.baseVal.value + rects[0].height.baseVal.value;
    if (!(line > 0)) return null;
    const bars = Float32Array.from(rects, rect => Math.min(1, rect.height.baseVal.value / line));
    return bars.some(height => height > 0.04) ? { bars, line: line / box.height, sign: frameSign(element) } : null;
  }
  // Tells whether those bars have changed since they were read, without reading them all.
  function frameSign(element) {
    const slider = element.querySelector(':scope > [role="slider"]'), rects = slider?.querySelector(':scope > svg > g > g')?.children;
    if (!rects?.length) return '';
    const some = [0.13, 0.31, 0.47, 0.62, 0.88].map(at => rects[Math.floor(at * rects.length)].getAttribute('height'));
    return `${rects.length} ${slider.getAttribute('aria-valuemax')} ${some}`;
  }
  // How far the song is, by that page's own slider.
  function frameProgress(element) {
    const slider = element.querySelector(':scope > [role="slider"]'), whole = Number(slider?.getAttribute('aria-valuemax'));
    return whole > 0 ? Math.max(0, Math.min(1, Number(slider.getAttribute('aria-valuenow')) / whole)) : 0;
  }
  // The song a big waveform belongs to, as "artist/track" ('' if unclear).
  function bigSong(element) {
    if (bigs.get(element)?.framed) return trackPath(songKey(element.ownerDocument.location.pathname.replace(/^\/n(?=\/)/, '')));
    if (element.closest('.fullHero')) return trackPath(songKey(location.href));
    const container = element.closest('.sound, .soundList__item, .searchItem');
    return container ? trackPath(songIn(container)) : '';
  }
  // Artists can put a picture behind the waveform.
  const bigOnPicture = element => !!element.closest('.visualSound, section:has(> [role="presentation"])');
  // Sets show whichever of their songs is playing.
  const bigIsSet = element => !!(element.closest('.fullHero') ? /\/sets\//.test(location.pathname) : element.closest('.playlist'));
  let pathKey, pathValue;
  function bigPlaying(element, big) {
    if (big.framed) return frameProgress(element) > 0;
    if (!currentKey) return false;
    if (pathKey !== currentKey) { pathKey = currentKey; pathValue = trackPath(currentKey); }
    if (!bigIsSet(element)) return big.song === pathValue;
    const container = element.closest('.fullHero') ? document.querySelector('.l-main, #content') : element.closest('.playlist');
    return !!container?.querySelector('.trackItem.active, .compactTrackListItem.active');
  }
  function bigLayer(element, big, name) {
    if (big[name]?.isConnected) return big[name];
    const layer = document.createElement('canvas');
    layer.className = `sc-big sc-big-${name}`;
    layer.setAttribute('aria-hidden', 'true');
    // Under SoundCloud's own layers, in the order: base, lit.
    element.insertBefore(layer, element.querySelector(':scope > :not(.sc-big)'));
    return (big[name] = layer);
  }
  function waveformProfile(heard) {
    const { values: bars, cuts } = bridgePauses(heard);
    const sections = sectionHeights(bars, bars.length);
    // How this moment compares with the rest of the song, for the finer strands.
    const order = bars instanceof Float32Array ? bars.slice().sort() : Float32Array.from(bars).sort();
    const low = order[Math.floor(bars.length * 0.05)], high = order[Math.floor(bars.length * 0.98)];
    const near = bars.map(value => Math.max(0, Math.min(1, (value - low * 0.7) / Math.max(0.08, high - low * 0.7))) ** 1.3 * Math.min(1, value / 0.06));
    return { sections, near, cuts };
  }
  // The outline: the song's sections, with more or less of every moment in
  // them, and the quiet parts lower or higher.
  function outline({ sections, near }, { detail, dynamics }) {
    const part = 0.45 * Math.min(2, detail) * (detail > 1 ? 1 + 0.1 * (detail - 1) : 1);
    const shift = value => {
      if (dynamics === 1) return value;
      if (dynamics > 1) return value ** (1 + 1.5 * (dynamics - 1));
      return value + (0.7 * Math.min(1, value / 0.12) - value) * (1 - dynamics);
    };
    return {
      heights: sections.map((value, index) => shift((1 - part) * value + part * near[index] * (0.35 + 0.65 * value))),
      fine: near.map((value, index) => shift(value * (0.4 + 0.6 * sections[index]))),
    };
  }
  // Every strand of a big waveform, for its bars (see readBars) and its size.
  function composeBig(shape, { width, height, unit, seed, look, glass }) {
    const line = Math.round(lineAt(shape.line, look) * height), below = Math.max(look.line < 1 ? 2 : 6, Math.min(height - line - 2, line * (0.62 + 0.9 * Math.max(0, look.line - 1)))), reach = line * 0.8 * look.height;
    const profile = shape.profile ??= waveformProfile(shape.bars);
    if (profile.detail !== look.detail || profile.dynamics !== look.dynamics) {
      profile.outline = outline(profile, look);
      profile.detail = look.detail;
      profile.dynamics = look.dynamics;
    }
    const { cuts, outline: { heights, fine } } = profile;
    const detail = across => {
      const samples = new Float32Array(across + 1);
      for (let x = 0; x <= across; x++) {
        samples[x] = fine[Math.max(0, Math.min(fine.length - 1, Math.round(x / across * fine.length - .5)))];
      }
      return samples;
    };
    const usual = Math.round(shape.line * height), { most, ...kind } = usual > 60 ? { tall: true, most: 0.62, finest: 0.4, steep: 1 } : { most: 0.8, finest: 0.7, steep: 0.7 };
    return {
      size: { pixelWidth: Math.round(width * unit), pixelHeight: Math.round(height * unit), unit, line, reach, below, glass },
      // In lists they are too low for the short pauses: there the strands run on.
      paths: layVeins(heights, { width, unit, line, reach, cuts: kind.tall ? cuts : [], look, mix: [{ seed, grown: 1 }], rich: { detail, below, bold: Math.max(0.8, (usual / 40) ** 0.7), most: most * look.density, ...kind } }), // Bigger ones get heavier strokes.
    };
  }
  function fillBig(layer, { paths, size }, look, lit = false) {
    fillVeins(layer, lit ? '#e4e4df' : 'rgba(214, 214, 210, 0.62)', paths, { ...size, fades: lit ? look.lit : look.unlit, gain: look.light });
  }
  // Working out and painting the strands takes a while, on a slow computer up to
  // half a second for each song. That happens in the background, with the very
  // same code, so that the page scrolls on meanwhile; only the finished picture
  // is put in place here. Where a browser does not allow it, it is done here.
  let painter, painterFailures = 0, askNo = 0, shapeNo = 0;
  const asked = new Map(); // Number -> what was asked for.
  // This one runs in the background, where `kept` has the last few drawings.
  function paintAway({ data: { id, name, bars, line, box, look, want } }) {
    try {
      let drawing = kept.get(name);
      if (!drawing) {
        drawing = composeBig({ bars, line }, { ...box, look });
        kept.set(name, drawing);
        if (kept.size > 12) kept.delete(kept.keys().next().value);
      }
      const images = want.map(layerName => {
        const layer = new OffscreenCanvas(1, 1);
        fillBig(layer, drawing, look, layerName === 'lit');
        return layer.transferToImageBitmap();
      });
      postMessage({ id, images }, images);
    } catch (error) { postMessage({ id, failed: String(error) }); }
  }
  function getPainter() {
    if (painter !== undefined) return painter;
    painter = null;
    try {
      if (!new OffscreenCanvas(1, 1).getContext('2d') || !document.createElement('canvas').getContext('bitmaprenderer')) return null;
      const code = [
        `const TIERS = ${JSON.stringify(TIERS)}, lineAt = ${lineAt}, fadeAt = ${fadeAt}, veinPlans = new Map(), veinPaints = new WeakMap(), kept = new Map(), looks = {}, probe = new OffscreenCanvas(1, 1).getContext('2d'); let patch = null;`,
        ...[bridgePauses, sectionHeights, waveformProfile, outline, planVeins, breakAway, lateRises, earlier, liftOff, thinOut, graft, embroider, layVeins, composeBig, rgba, lightUp, fillVeins, fillBig].map(String),
        `onmessage = ${paintAway};`,
      ].join('\n');
      const address = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      const worker = new Worker(address);
      worker.onmessage = showPainted;
      worker.onerror = () => stopPainter(worker);
      setTimeout(() => URL.revokeObjectURL(address), 30000);
      painter = worker;
    } catch { /* Not allowed here. */ }
    return painter;
  }
  function stopPainter(worker) {
    if (!worker || worker !== painter) return;
    worker.terminate();
    painter = ++painterFailures < 3 ? undefined : null;
    asked.clear();
    for (const [element, big] of bigs) {
      if (!big.drawn && !big.asked) continue;
      for (const name of ['base', 'lit']) { big[name]?.remove(); big[name] = null; }
      element.classList.remove(BIG_READY);
      big.drawn = false;
      big.asked = big.width = big.tries = big.retryAt = 0;
    }
    queueBig();
  }
  function askPainter(element, big, want) {
    const worker = painter, id = big.asked = ++askNo, { shape, box } = big, look = looks.big;
    shape.no ??= ++shapeNo;
    asked.set(id, { element, big, want });
    worker.postMessage({ id, name: [shape.no, box.width, box.height, box.unit, box.seed, box.glass, look.shape].join(' '), bars: shape.bars, line: shape.line, box, look, want });
    setTimeout(() => { if (asked.has(id)) stopPainter(worker); }, 20000);
  }
  function showPainted({ data: { id, images, failed } }) {
    const { element, big, want } = asked.get(id) || {};
    asked.delete(id);
    if (failed) { console.warn('[SoundCloud waveform]', failed); stopPainter(painter); return; }
    if (!big || big.asked !== id || bigs.get(element) !== big || !element.isConnected) { for (const image of images) image.close(); queueBig(); return; }
    big.asked = 0;
    want.forEach((name, index) => {
      const layer = bigLayer(element, big, name), image = images[index];
      layer.width = image.width;
      layer.height = image.height;
      layer.getContext('bitmaprenderer').transferFromImageBitmap(image);
    });
    if (want[0] === 'base') {
      const fresh = !element.classList.contains(BIG_READY);
      big.drawn = true;
      big.filled = want.includes('lit');
      if (big.framed) styleLook(element, 'big', looks.big);
      element.classList.remove('sc-big-plain');
      element.classList.add(BIG_READY);
      lightBig(element, big);
      if (fresh && !big.framed) {
        const { top, bottom } = element.getBoundingClientRect();
        if (bottom > 0 && top < innerHeight) arriving(element);
      }
    }
    queueBig();
  }
  function arriving(element) {
    element.classList.add('sc-big-arriving');
    setTimeout(() => element.classList.remove('sc-big-arriving'), 380);
  }
  function drawBig(element, big, box) {
    const width = Math.round(box.width), height = Math.round(box.height);
    if (width < 160 || height < 24) return 'plain'; // Too small, or not laid out.
    big.song = bigSong(element);
    const known = big.song && !big.framed && !element.closest('.fullHero') && !bigIsSet(element) ? `${big.song} ${height}` : '';
    if (!big.shape || big.stale) {
      const source = big.framed ? element : element.querySelector('.waveform__scene > canvas');
      let shape = (!big.stale && bigShapes.get(known)) || (big.framed ? readFrameBars(element)
        : (!big.stale && linesSeen.has(height) && !bigIsSet(element) && earlyShape(element, width, height, true)) || (source && readBars(source, width)));
      if (shape) { if (!big.framed) linesSeen.set(height, shape.line); }
      else if (!big.framed && !big.stale) shape = earlyShape(element, width, height);
      if (!shape) return source ? 'unread' : 'waiting';
      big.shape = shape;
      big.stale = false;
      if (known) {
        bigShapes.set(known, shape);
        if (bigShapes.size > 600) bigShapes.delete(bigShapes.keys().next().value);
      }
    }
    const unit = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    big.box = { width, height, unit, seed: veinSeed(big.song || element.closest('a[href]')?.href || location.pathname), glass: bigOnPicture(element) };
    if (getPainter()) {
      big.width = width;
      askPainter(element, big, bigPlaying(element, big) ? ['base', 'lit'] : ['base']);
      return 'sent';
    }
    Object.assign(big, composeBig(big.shape, { ...big.box, look: looks.big }));
    if (big.framed) styleLook(element, 'big', looks.big);
    fillBig(bigLayer(element, big, 'base'), big, looks.big);
    big.width = width;
    big.filled = false;
    lightBig(element, big);
    element.classList.remove('sc-big-plain');
    element.classList.add(BIG_READY);
    return 'drawn';
  }
  // The lit copy is only made for the song that is playing.
  function lightBig(element, big) {
    big.playing = bigPlaying(element, big);
    if (big.playing && !big.framed) playingWaves.add(element);
    else playingWaves.delete(element);
    element.classList.toggle('sc-big-playing', big.playing);
    if (!big.playing || !(big.paths || big.drawn)) return;
    if (!big.filled && !big.asked) {
      if (big.drawn && painter) askPainter(element, big, ['lit']);
      else if (big.paths) fillBig(bigLayer(element, big, 'lit'), big, looks.big, true);
      big.filled = true;
    }
    if (big.framed) element.style.setProperty('--sc-wf-at', `${(frameProgress(element) * 100).toFixed(2)}%`);
    else if (observedBar?.isConnected) element.style.setProperty('--sc-wf-at', `${(progressRatio(observedBar) * 100).toFixed(2)}%`);
  }
  // Draws one waveform at a time, nearest first. Those on screen are drawn at
  // once; the others wait for an idle moment, so that scrolling stays smooth.
  let bigTimer = 0, bigDue = 0, bigIdle = false;
  function queueBig(wait = 0) {
    const due = performance.now() + wait;
    if (bigTimer && bigDue <= due) return;
    clearTimeout(bigTimer);
    bigDue = due;
    bigTimer = setTimeout(nextBig, wait);
  }
  // While you race through a list, nothing is drawn: a row is gone again before
  // you could see it, and drawing would only make the scrolling stutter. As
  // soon as you let go and the list slows down, it goes on with the rows that
  // will be in front of you when it comes to rest.
  const FLYING = 3; // Pixels per millisecond.
  const GLIDE_MS = 240; // A list that is slowing down goes about this much further, at the pace it has.
  let flying = false, slowing = false, fastest = 0, scrollPace = 0, scrolledTo = window.scrollY, scrolledAt = 0, heading = 1, restTimer = 0, pointerAt = null, pointerMoved = 0;
  function landed() {
    scrollPace = fastest = 0;
    flying = slowing = false;
    queueBig();
  }
  window.addEventListener('scroll', () => {
    const now = performance.now(), to = window.scrollY, gap = now - scrolledAt, moved = to - scrolledTo;
    scrollPace = gap > 120 ? 0 : (scrollPace + Math.abs(moved) / Math.max(8, gap)) / 2;
    if (moved) heading = Math.sign(moved);
    scrolledTo = to;
    scrolledAt = now;
    const before = flying;
    fastest = Math.max(scrollPace, fastest * 0.985);
    slowing = scrollPace < fastest * 0.8;
    flying = scrollPace > (slowing ? FLYING * 1.7 : FLYING);
    if (before && !flying) queueBig();
    clearTimeout(restTimer);
    restTimer = setTimeout(landed, 80);
  }, { passive: true });
  document.addEventListener('pointermove', event => { pointerAt = event.clientY; pointerMoved = performance.now(); }, { passive: true });
  function nextBig(idle) {
    bigTimer = 0;
    if (document.hidden || !isVeined() || flying || asked.size > 1) return; // The next ones go when one is done.
    const now = Date.now();
    let best = null, nearest = Infinity, later = Infinity;
    let bestBox, bestTurn = Infinity;
    // Where you are looking: at the pointer if you just used it, else a little above the middle.
    const eye = pointerAt !== null && performance.now() - pointerMoved < 4000 ? pointerAt : innerHeight * 0.42;
    const glide = slowing ? heading * scrollPace * GLIDE_MS : 0;
    for (const element of nearbyWaves) {
      const big = bigs.get(element);
      if (!big || !element.isConnected || (big.width && !big.stale)) continue;
      if (now < big.retryAt) { later = Math.min(later, big.retryAt - now); continue; }
      const box = element.getBoundingClientRect();
      const { top, bottom } = box;
      const away = Math.max(0, top - innerHeight, -bottom);
      const restingAt = (top + bottom) / 2 - glide, inFront = restingAt > 0 && restingAt < innerHeight;
      const turn = inFront ? Math.abs(restingAt - eye) : 1e5 + away * ((top > 0 ? 1 : -1) === heading ? 1 : 2.5);
      if (turn < bestTurn) { bestTurn = turn; nearest = glide && inFront ? 0 : away; best = element; bestBox = box; }
    }
    if (!best) { if (later < Infinity) queueBig(later); return; }
    if (nearest > 0 && !idle && !painter && typeof requestIdleCallback === 'function') {
      // Something that comes on screen meanwhile still goes first.
      if (!bigIdle) {
        bigIdle = true;
        requestIdleCallback(() => { bigIdle = false; if (!bigTimer) nextBig(true); }, { timeout: 400 });
      }
      return;
    }
    const big = bigs.get(best), fresh = !best.classList.contains(BIG_READY);
    let result = 'failed';
    try { result = drawBig(best, big, bestBox); } catch (error) { console.warn('[SoundCloud waveform]', error); }
    big.leftAt = undefined;
    if (result === 'plain') {
      best.classList.add('sc-big-plain');
      big.retryAt = Infinity; // Until its size changes, or it comes back on screen.
      if (big.framed) big.leftAt = frameSign(best);
    } else if (result === 'failed') {
      best.classList.add('sc-big-plain');
      big.retryAt = now + Math.min(60000, 1000 * 2 ** big.tries++);
    } else if (result === 'waiting' || (result === 'unread' && nearest > 0)) {
      big.retryAt = now + 1000; // No bars yet: bigArrivals notices when they come.
      if (big.framed) big.leftAt = frameSign(best);
    } else if (result === 'unread') {
      // Its canvas is there but empty, or cannot be read: show it as it is after about a second.
      big.tries++;
      big.retryAt = now + (big.tries < 15 ? 60 : 1000);
      if (big.framed) big.leftAt = frameSign(best); // Other bars than these are looked at right away.
      if (big.tries === 15 && (!big.framed || big.leftAt)) best.classList.add('sc-big-plain'); // Without any bars yet there is nothing to show.
      if (big.tries > 40) big.retryAt = Infinity;
    } else if (result === 'drawn' && fresh && !big.framed && bestBox.bottom > 0 && bestBox.top < innerHeight) {
      arriving(best);
    }
    // While the list moves, leave the browser time for a frame in between.
    queueBig(performance.now() - scrolledAt < 120 ? 12 : 0);
  }
  // SoundCloud adds a row's bars only as it comes on screen: act on that right away.
  const pendingWaves = new Set();
  let reconcileAt = 0;
  const bigArrivals = new MutationObserver(records => {
    if (!bigNear || document.hidden || !isVeined()) return;
    let arrived = false;
    for (const { addedNodes } of records) for (const node of addedNodes) {
      if (node.nodeType !== 1 || node.classList.contains('sc-big')) continue;
      if (node.localName === 'iframe' || (node.firstElementChild && node.querySelector('iframe'))) awaitFrame();
      if (node.localName === 'canvas' || node.classList.contains('waveform__scene')) {
        const element = node.closest('.waveform'), big = bigs.get(element);
        if (big?.width && big.base && !big.base.isConnected) {
          // SoundCloud's own came in and cleared the element: put the veins back before anything is shown.
          for (const name of ['lit', 'base']) if (big[name]) element.prepend(big[name]);
          element.classList.add(BIG_READY);
        }
        if (big) { if (!big.width) { big.retryAt = big.tries = 0; element.classList.remove('sc-big-plain'); arrived = true; } continue; }
      }
      if (!node.isConnected) continue;
      const enclosing = node.closest('.waveform');
      if (enclosing) pendingWaves.add(enclosing);
      else if (node.firstElementChild) {
        for (const wave of node.getElementsByClassName('waveform')) pendingWaves.add(wave);
      }
    }
    if (pendingWaves.size) scheduleBigScan();
    if (arrived) queueBig();
  });
  bigArrivals.observe(document.documentElement, { childList: true, subtree: true });
  // The rebuilt pages, each with its document. Other sites' frames cannot be opened, and are skipped.
  const framesDone = new WeakMap(); // Document -> its style sheet, and how often it had to be put back.
  // SoundCloud keeps one frame for the whole visit, so there is no end to how
  // often this may be needed; only a tug-of-war with the page is held back.
  function mayReturn(outfit) {
    const now = performance.now();
    if (now - outfit.since > 2000) { outfit.since = now; outfit.returns = 0; }
    if (outfit.returns++ < 20) return true;
    if (outfit.returns === 21) setTimeout(scheduleBigScan, 2100);
    return false;
  }
  function findFrames() {
    const on = isVeined();
    for (const frame of document.getElementsByTagName('iframe')) {
      try {
        const inside = frame.contentDocument;
        if (!inside?.head || !/^\/n(\/|$)/.test(inside.location.pathname)) continue;
        const veined = on && inside.documentElement.classList.contains('mui-theme-dark');
        if (inside.documentElement.hasAttribute('data-scl-veins') !== veined) inside.documentElement.toggleAttribute('data-scl-veins', veined);
        if (!veined) continue;
        const outfit = framesDone.get(inside);
        if (!outfit) openFrame(inside);
        else if (outfit.sheet && ![...inside.adoptedStyleSheets].includes(outfit.sheet) && mayReturn(outfit)) {
          inside.adoptedStyleSheets = [...inside.adoptedStyleSheets, outfit.sheet];
        }
        for (const slider of inside.querySelectorAll(FRAME_WAVE)) {
          const element = slider.parentElement, known = bigs.get(element);
          if (known) {
            // It was left as it was, but its bars are different ones now.
            if (!known.width && known.leftAt !== undefined && known.leftAt !== frameSign(element)) {
              known.leftAt = undefined;
              element.classList.remove('sc-big-plain');
              known.stale = true; known.tries = known.retryAt = 0; queueBig();
            }
            // Another song, or another size.
            if (known.width && (known.shape?.sign !== frameSign(element) || Math.abs(element.clientWidth - known.width) > 1)) {
              known.stale = true; known.tries = known.retryAt = 0; queueBig(known.shape?.sign.split(' ')[1] === slider.getAttribute('aria-valuemax') ? 120 : 0);
            }
            continue;
          }
          addFrameWave(element, slider);
        }
      } catch { /* Another site's frame. */ }
    }
  }
  // A frame's page comes in a little after the frame itself: be there when it does.
  let frameTimer = 0;
  function awaitFrame() {
    clearTimeout(frameTimer);
    const waits = [16, 30, 50, 80, 120, 160, 200, 250, 300, 400, 600, 1000];
    const look = () => {
      if (!document.hidden) findFrames();
      if (waits.length) frameTimer = setTimeout(look, waits.shift());
    };
    look();
  }
  document.addEventListener('load', event => { if (event.target.localName === 'iframe') awaitFrame(); }, true);
  function openFrame(inside) {
    const outfit = { sheet: null, returns: 0, since: 0 };
    framesDone.set(inside, outfit);
    try {
      outfit.sheet = new inside.defaultView.CSSStyleSheet();
      outfit.sheet.replaceSync(FRAME_STYLES);
      inside.adoptedStyleSheets = [...inside.adoptedStyleSheets, outfit.sheet];
    } catch {
      outfit.sheet = null;
      const sheet = inside.createElement('style');
      sheet.textContent = FRAME_STYLES;
      inside.head.append(sheet);
    }
    let looked = 0;
    const watcher = new MutationObserver(records => {
      if (document.hidden || !isVeined()) return;
      // Going from page to page in there, the site wipes its root element clean,
      // our attribute included. Put it back before anything is drawn.
      if (records.some(record => record.target === inside || record.target === inside.documentElement) && !inside.documentElement?.hasAttribute('data-scl-veins')) findFrames();
      if (looked || !records.some(r => r.type === 'attributes'
        ? r.target === inside.documentElement || r.attributeName !== 'class'
        : r.addedNodes.length && Array.prototype.some.call(r.addedNodes, node => node.nodeType === 1))) return;
      looked = requestAnimationFrame(() => { looked = 0; if (!document.hidden) findFrames(); });
    });
    watcher.observe(inside, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'viewBox', 'aria-valuemax', 'data-scl-veins'] });
  }
  function addFrameWave(element, slider) {
    const big = { framed: true, song: '', near: false, width: 0, tries: 0, retryAt: 0, shape: null, stale: false, playing: false, filled: false };
    bigs.set(element, big);
    big.song = bigSong(element);
    element.classList.add('sc-big-frame');
    const hand = element.ownerDocument.createElement('div');
    hand.className = 'sc-big-hand';
    element.insertBefore(hand, slider);
    let pressed = false, last = frameProgress(element);
    const place = (progress, racing) => {
      element.classList.toggle(RACING, racing);
      if (racing) { clearTimeout(big.raceTimer); big.raceTimer = setTimeout(() => element.classList.remove(RACING), RACE_MS + 60); }
      element.style.setProperty('--sc-wf-at', `${(progress * 100).toFixed(2)}%`);
    };
    const point = (event, down) => {
      const box = element.getBoundingClientRect();
      if (box.width <= 0) return;
      const position = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
      if (pressed) {
        big.heldAt = position;
        big.held = performance.now() + 700;
        if (big.playing) place(position, false);
      }
      if (!down) hand.style.transform = `translateX(${Math.round(position * box.width)}px)`;
    };
    element.addEventListener('pointerdown', event => {
      if (event.button === 0 && slider.contains(event.target)) { pressed = true; point(event, true); }
    }, { passive: true });
    element.addEventListener('pointermove', event => point(event, false), { passive: true });
    for (const type of ['pointerup', 'pointercancel']) element.addEventListener(type, () => { pressed = false; }, { passive: true });
    new MutationObserver(() => {
      const progress = frameProgress(element), jump = Math.abs(progress - last) > 0.015;
      if (big.playing !== bigPlaying(element, big)) lightBig(element, big);
      if (big.held) {
        // You are pressing here, or just did: stay put until the song has caught up.
        if (pressed || (performance.now() < big.held && Math.abs(progress - big.heldAt) > 0.02)) return;
        big.held = 0;
        place(progress, false);
      } else place(progress, jump);
      last = progress;
    }).observe(slider, { attributes: true, attributeFilter: ['aria-valuenow'] });
    bigNear.observe(element);
    bigSizes?.observe(element);
    queueBig();
  }
  function findBig() {
    if (!document.hidden && bigNear) findFrames();
    if (document.hidden || !bigNear) return;
    for (const [element, big] of bigs) {
      if (element.isConnected && (!big.framed || element.ownerDocument.defaultView?.frameElement?.isConnected)) continue;
      bigNear.unobserve(element);
      bigSizes?.unobserve(element);
      clearTimeout(big.raceTimer);
      playingWaves.delete(element);
      nearbyWaves.delete(element);
      bigs.delete(element);
    }
    if (!isVeined()) { pendingWaves.clear(); reconcileAt = 0; return; }
    const now = performance.now();
    const full = now >= reconcileAt;
    if (full) reconcileAt = now + 5000;
    for (const element of full ? document.querySelectorAll(BIG) : pendingWaves) {
      if (bigs.has(element) || !element.isConnected || (!full && !element.matches(BIG)) ||
          element.closest('.playControls')) continue;
      bigs.set(element, { song: bigSong(element), near: false, width: 0, tries: 0, retryAt: 0, shape: null, stale: false, playing: false, filled: false });
      bigNear.observe(element);
      bigSizes?.observe(element);
    }
    pendingWaves.clear();
    for (const element of nearbyWaves) {
      const big = bigs.get(element);
      if (!big?.width) continue;
      // SoundCloud rebuilt it and dropped the veins: draw them again.
      if (big.asked) continue; // On its way.
      if (!big.base?.isConnected || !element.classList.contains(BIG_READY)) { big.width = big.retryAt = 0; queueBig(); continue; }
      if (big.framed || element.closest('.fullHero')) big.song = bigSong(element);
      if (big.playing !== bigPlaying(element, big)) lightBig(element, big);
    }
  }
  let bigKey = '';
  function bigSongChanged() {
    if (currentKey === bigKey) return;
    bigKey = currentKey;
    for (const [element, big] of bigs) {
      // In a set, SoundCloud redraws the waveform for the new song.
      if (bigIsSet(element)) setTimeout(() => { big.stale = true; big.tries = big.retryAt = 0; queueBig(); }, 900);
    }
  }
  function moveBig(progress, racing, direct) {
    for (const element of playingWaves) {
      const big = bigs.get(element);
      if (!big?.playing || !big.width || !element.isConnected) continue;
      if (big.held) {
        // You just pressed here: stay there until SoundCloud has caught up.
        if (performance.now() < big.held && Math.abs(progress - big.heldAt) > 0.02) continue;
        big.held = 0;
      }
      if (direct) element.classList.remove(RACING);
      else if (racing) {
        element.classList.add(RACING);
        clearTimeout(big.raceTimer);
        big.raceTimer = setTimeout(() => element.classList.remove(RACING), RACE_MS + 60);
      }
      element.style.setProperty('--sc-wf-at', `${(progress * 100).toFixed(2)}%`);
    }
  }
  // Pressing on the playing song's big waveform: the light is there at once,
  // before the click is even finished. The seek itself is SoundCloud's.
  document.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest('a, button')) return;
    const element = event.target.closest('.waveform'), big = bigs.get(element);
    if (!big?.playing || !big.width || bigIsSet(element)) return;
    const box = element.getBoundingClientRect();
    big.heldAt = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    big.held = performance.now() + 700;
    element.classList.remove(RACING);
    element.style.setProperty('--sc-wf-at', `${(big.heldAt * 100).toFixed(2)}%`);
    // If nothing came of the press, go back to where the song is.
    setTimeout(() => { if (observedBar?.isConnected && big.playing) moveBig(progressRatio(observedBar), true, false); }, 720);
  }, { capture: true, passive: true });
  // Arrivals, resize/intersection observers and the fallback tick cover
  // scrolling. A burst of inserted rows needs only one discovery pass.
  let bigScan = 0;
  function scheduleBigScan() {
    if (bigScan || document.hidden || !bigNear) return;
    bigScan = requestAnimationFrame(() => { bigScan = 0; findBig(); });
  }

  // ---- Changing the look ----
  function applyLook() {
    const text = document.documentElement?.getAttribute('data-scl-wave') || '';
    if (text === lookText) return;
    const before = looks;
    lookText = text;
    looks = { big: readLook(text, 'big'), bar: readLook(text, 'bar') };
    for (const kind of ['big', 'bar']) styleLook(document.documentElement, kind, looks[kind]);
    const { big: old, bar } = before;
    if (geometry?.veined && shown && (looks.bar.shape !== bar.shape || looks.bar.tone !== bar.tone || looks.bar.rest !== bar.rest)) draw(shown);
    if (old.shape === looks.big.shape && old.tone === looks.big.tone &&
        old.rest === looks.big.rest && old.fall === looks.big.fall && old.trail === looks.big.trail &&
        old.glow === looks.big.glow && old.head === looks.big.head) return;
    for (const element of nearbyWaves) {
      const big = bigs.get(element);
      if (!big?.width) continue;
      if (big.framed) styleLook(element, 'big', looks.big);
      // What is there stays until its new drawing is done, nearest first.
      if (looks.big.shape !== old.shape) big.width = big.tries = big.retryAt = 0;
      else if (looks.big.tone !== old.tone && big.drawn) big.width = big.retryAt = 0;
      else if (looks.big.tone !== old.tone && big.paths) {
        if (big.base) fillBig(big.base, big, looks.big);
        if (big.filled && big.lit) fillBig(big.lit, big, looks.big, true);
        else big.filled = false;
      }
    }
    if (looks.big.shape !== old.shape || looks.big.tone !== old.tone) queueBig();
  }
  // The Layout script's popup shows both waveforms while you set them. It makes
  // the boxes, <div data-scl-wave-preview="big" data-look="..." data-at="0.45">,
  // and asks for them to be drawn; they show the playing song.
  const previews = new WeakMap();
  function drawPreview(box) {
    const kind = box.getAttribute('data-scl-wave-preview') === 'bar' ? 'bar' : 'big';
    const words = box.getAttribute('data-look') || '';
    const width = Math.round(box.clientWidth), height = kind === 'bar' ? HEIGHT : Math.round(box.clientHeight);
    if (width < 80 || height < 24) return;
    let known = previews.get(box);
    if (!known?.layers[0].isConnected) {
      const layer = name => { const canvas = document.createElement('canvas'); canvas.className = name; box.append(canvas); return canvas; };
      box.replaceChildren();
      known = { layers: kind === 'bar' ? ['', ' sc-bottom-waveform-played', ' sc-bottom-waveform-glow'].map(name => layer(`sc-bottom-waveform-canvas${name}`)) : ['base', 'lit'].map(name => layer(`sc-big sc-big-${name}`)) };
      if (kind === 'bar') { known.needle = makeNeedle(document); box.append(known.needle); }
      box.classList.add(...(kind === 'bar' ? [READY] : [BIG_READY, 'sc-big-playing']));
      previews.set(box, known);
    }
    if (known.words !== words || known.kind !== kind) {
      known.words = words;
      known.kind = kind;
      known.look = readLook(words, kind);
      styleLook(box, kind, known.look);
    }
    const look = known.look;
    const song = source?.kind === 'waveform' ? source : null;
    const key = song?.key || 'a/song';
    if (known.key !== key) { known.key = key; known.seed = veinSeed(key); }
    const seed = known.seed;
    const unit = Math.min(3, Math.max(1, (window.devicePixelRatio || 1) * (box.getBoundingClientRect().width / width || 1)));
    const size = [width, height, unit, seed].join();
    if (known.size !== size || known.samples !== song?.samples) {
      known.samples = song?.samples;
      const samples = song?.samples || Float32Array.from({ length: 1800 }, (_, at) => 0.12 + 0.85 * Math.abs(Math.sin(at / 41) * Math.sin(at / 7.3)) * (at % 620 < 170 ? 0.35 : 1));
      if (kind === 'bar') known.heights = climbHeights(pausesFor(samples).values, Math.max(1, Math.floor(width / 3)));
      else {
        const count = Math.floor((width + 1) / 3); // As SoundCloud draws its bars.
        known.shape = { line: height > 100 ? 0.56 : 0.67, bars: Float32Array.from({ length: count }, (_, at) => 1 - (1 - Math.min(1, samples[Math.floor(at / count * samples.length)] || 0)) ** (2 / 3)) };
      }
      known.size = size;
      known.drawn = known.paint = '';
    }
    if (kind === 'bar') {
      const drawn = [look.shape, look.tone, look.rest].join();
      if (known.drawn !== drawn) {
        const [r, g, b] = rgba(colors?.gray || FALLBACK_GRAY);
        drawClimb(known.layers, known.heights, { pixelWidth: Math.round(width * unit), pixelHeight: Math.round(HEIGHT * unit), gray: colors?.veined ? colors.gray : `rgba(${r}, ${g}, ${b}, 0.41)`, mix: [{ seed, grown: 1 }], look });
        known.drawn = drawn;
      }
    } else {
      if (known.drawn !== look.shape) {
        Object.assign(known, composeBig(known.shape, { width, height, unit, seed, look, glass: false }));
        known.drawn = look.shape;
        known.paint = '';
      }
      if (known.paint !== look.tone) {
        fillBig(known.layers[0], known, look);
        fillBig(known.layers[1], known, look, true);
        known.paint = look.tone;
      }
    }
    const at = Math.max(0, Math.min(1, Number(box.getAttribute('data-at')) || 0)), place = `${(at * 100).toFixed(2)}%`;
    box.style.setProperty('--sc-wf-at', place);
    if (known.needle) {
      box.style.setProperty('--sc-wf-now', place);
      known.needle.style.top = `calc(50% + ${(climbAt(known.heights, at, width, look) - HEIGHT / 2).toFixed(1)}px)`;
    }
    if (!box.hasAttribute('data-drawn')) box.setAttribute('data-drawn', '');
  }
  document.addEventListener('scl-wave-preview', event => {
    if (event.target instanceof Element && event.target.matches('[data-scl-wave-preview]')) drawPreview(event.target);
  });
  applyLook();

  // ---- Silence at the ends of songs ----
  // When "Close the gap between songs" is on in the SoundCloud Layout
  // settings, publish where the playing song's music ends and where its quiet
  // ending begins, for the Likes & Long Lists script to act on. Done in background tabs too, since
  // that is where music usually plays.
  const SILENCE_LEVEL = 0.02; // Bars under 2% of the song's loudest count as silence.
  const QUIET_LEVEL = 0.06;   // Bars under 6% count as a quiet ending (e.g. a fade-out's tail).
  const SILENCE_RETRY_MS = 30000;
  let silenceKey = '';                         // The song whose ending is published.
  let silencePending = '';                     // The song whose waveform is being fetched for it.
  let silenceFailed = { key: '', until: 0 };   // A song whose waveform could not be loaded, and when to try again.
  const silenceEnabled = () => /(?:^|\s)skip-silence(?:\s|$)/.test(document.documentElement.getAttribute('data-scl') || '');
  function publishSilence(key) {
    if (!silenceEnabled() || !key || key === silenceKey || key === silencePending) return;
    if (silenceFailed.key === key && Date.now() < silenceFailed.until) return;
    silencePending = key;
    fetchSamples(key).then(values => {
      if (silencePending !== key) return; // Another song started meanwhile.
      silenceKey = key;
      const peak = values.reduce((max, value) => Math.max(max, value), 0);
      if (!(peak > 0)) return;
      const level = peak * SILENCE_LEVEL;
      const first = values.findIndex(value => value > level);
      let last = values.length - 1;
      while (last > 0 && !(values[last] > level)) last--;
      let lastLoud = values.length - 1;
      while (lastLoud > 0 && !(values[lastLoud] > peak * QUIET_LEVEL)) lastLoud--;
      let element = document.getElementById('sc-waveform-silence');
      if (!element) {
        element = document.createElement('meta');
        element.id = 'sc-waveform-silence';
        (document.head || document.documentElement).append(element);
      }
      element.dataset.path = new URL(key).pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
      element.dataset.lead = String(Math.max(0, first) / values.length);
      element.dataset.tail = String((values.length - 1 - last) / values.length);
      element.dataset.quiet = String((values.length - 1 - lastLoud) / values.length);
    }).catch(() => {
      // No waveform: nothing is skipped for this song until it loads (tried again later).
      silenceFailed = { key, until: Date.now() + SILENCE_RETRY_MS };
    }).finally(() => { if (silencePending === key) silencePending = ''; });
  }

  function tick() {
    if (document.hidden) {
      if (silenceEnabled()) publishSilence(activeTrack());
      return;
    }
    const key = activeTrack();
    publishSilence(key);
    queueMicrotask(() => { bigSongChanged(); scheduleBigScan(); });
    const nextWrapper = inPlayer('.playbackTimeline__progressWrapper');
    if (key !== currentKey) {
      // The song you clicked (or the next one, after Next) is now playing.
      const fromClick = pending && (!pending.key || pending.key === key);
      pending = null;
      generation++;
      currentKey = key;
      samples = null;
      loading = false;
      failed = false;
      attempts = retryAt = 0;
      // Keep the waveform area: glide into a placeholder until this song's
      // waveform arrives, instead of flashing SoundCloud's own bar.
      if (key) {
        const cached = cache.get(key);
        if (cached) { samples = cached; setSource({ kind: 'waveform', key, samples: cached }); }
        else if (fromClick && source?.kind === 'placeholder') {
          // Already showing the placeholder since the click: keep it as it is.
          source = drawnSource = { kind: 'placeholder', key };
          wrapper?.classList.add(LOADING);
        } else setSource({ kind: 'placeholder', key });
      } else {
        source = drawnSource = null;
        shown = null;
        detach();
      }
    }
    if (wrapper !== nextWrapper) {
      detach();
      if (wrapper) resizer?.unobserve(wrapper);
      wrapper = nextWrapper;
      wrapperWidth = 0;
      colors = null;
      if (wrapper) resizer?.observe(wrapper);
    }
    // A click that SoundCloud did not turn into a new song: back to the current one.
    if (pending && Date.now() > pending.until) {
      failed = pending.wasFailed;
      pending = null;
      if (samples) setSource({ kind: 'waveform', key, samples });
      else if (key) setSource({ kind: 'placeholder', key });
    }
    if (!key || !wrapper) return;
    // SoundCloud removes is-scrubbable during advertisements.
    if (!wrapper.closest('.playbackTimeline.is-scrubbable')) { detach(); return; }
    if (failed && !loading) detach();
    else if (source && (
      !resizer || !base?.isConnected || !played?.isConnected || !hoverLayer?.isConnected ||
      !cursorLine?.isConnected || !timeTag?.isConnected || !observedBar?.isConnected ||
      !wrapper.contains(observedBar) || !wrapper.classList.contains(READY) ||
      !timeline?.classList.contains(PLAYER) || !colors || Date.now() - themeCheckedAt > THEME_MS ||
      drawnSource !== source
    )) paint();
    if (!samples && !loading && attempts < 3 && Date.now() >= retryAt && !pending) {
      if (failed) { failed = false; setSource({ kind: 'placeholder', key }); paint(); }
      void loadTrack(key, generation);
    }
  }

  // ---- Reacting the instant you click a song ----

  // A link to a song page (not a profile section, playlist or SoundCloud page).
  const NOT_SONG = /^\/(?:you|discover|search|stream|feed|stations|charts|tags|people|settings|upload|messages|notifications)\/|\/(?:sets|albums|likes|reposts|tracks|followers|following|comments|popular-tracks)(?:\/|$)/;
  function songKey(href) {
    const key = trackKey(href);
    return key && !NOT_SONG.test(new URL(key).pathname) ? key : '';
  }
  // The song a container stands for: its first link to a song page.
  function songIn(container) {
    for (const anchor of container.querySelectorAll('a[href]')) {
      const key = songKey(anchor.getAttribute('href'));
      if (key) return key;
    }
    return '';
  }
  // Works out whether a click starts a song, and which one if it can tell.
  // Returns undefined for clicks that do not start a song.
  function clickedSong(event) {
    const target = event.target;
    if (!(target instanceof Element) || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return undefined;
    if (target.closest('.playControls')) return target.closest(SKIP_CONTROL) ? null : undefined;
    const control = target.closest(PLAY_CONTROL);
    let container;
    if (control) {
      // The playing song's button reads "Pause": clicking it does not change songs.
      const label = `${control.getAttribute('title') || ''} ${control.getAttribute('aria-label') || ''}`;
      if (control.classList.contains('sc-button-pause') || /pause/i.test(label)) return undefined;
      container = control.closest(SONG_CONTAINER);
    } else {
      container = target.closest(SONG_ROW);
      // Links and buttons inside a row do other things (open the song, like it, ...).
      if (!container || target.closest('a, button, input, [role="button"]')) return undefined;
    }
    let key = container ? songIn(container) : '';
    // The big play button on a song's own page.
    if (!key && control && !container?.matches('.soundList__item, .badgeList__item, .soundBadge, .playableTile')) key = songKey(location.href);
    return key || null;
  }
  const clickSongs = new WeakMap(); // Click event -> its song, worked out once for both listeners.
  function onClick(event) {
    const key = clickedSong(event);
    clickSongs.set(event, key);
    if (key === undefined || !wrapper || !currentKey || key === currentKey) return;
    if (!wrapper.closest('.playbackTimeline.is-scrubbable')) return;
    pending = { key, until: Date.now() + (key ? PENDING_MS : PENDING_UNKNOWN_MS), wasFailed: failed };
    failed = false;
    setSource({ kind: 'placeholder', key: key || `next:${currentKey}` });
    paint();
    // Start fetching its waveform right away; the normal load will reuse it.
    if (key) void fetchSamples(key).catch(() => {});
  }
  document.addEventListener('click', onClick, true);

  // A Pause icon means a request was accepted, not that audio has started.
  // Require forward movement of the native playback clock for this track.
  function playbackAdvanced(previous, key, position, now, blocked) {
    if (!key || !Number.isFinite(position) || blocked) return { evidence: null, started: false };
    if (!previous || previous.key !== key) return {
      evidence: { key, position, checked: now, advancingSince: now, steps: 0 }, started: false,
    };
    const delta = position - previous.position;
    const elapsed = Math.max(0, (now - previous.checked) / 1000);
    // A seek/reset is not playback. Large jumps start a fresh observation.
    if (delta < 0 || delta > Math.max(2, elapsed * 3 + 0.25)) return {
      evidence: { key, position, checked: now, advancingSince: now, steps: 0 }, started: false,
    };
    if (delta <= 0) return { evidence: { ...previous, checked: now }, started: false };
    const evidence = { ...previous, position, checked: now, steps: previous.steps + 1 };
    return { evidence, started: evidence.steps >= 1 && now - evidence.advancingSince >= 60 };
  }

  // ---- The play button: instant, steady feedback ----
  //
  // What you see when you press play, in order:
  //  - on press (before you even let go): the button sinks slightly
  //  - on release: it pops back, and immediately shows SoundCloud's "pause"
  //    look, as if the song had already started
  //  - only if the song has not started 140 ms later: a thin ring starts
  //    turning around it (spinners shown too early make things feel slower)
  //  - after 1.5 s: a small "Starting…" note; after 12 s: "Still waiting for
  //    SoundCloud"
  //  - the moment the song's position actually moves: the ring widens and
  //    fades out, revealing SoundCloud's own pause button underneath
  //
  // Why it no longer stutters: the indicator is drawn in its own layer on
  // top of the page, not inside SoundCloud's button. SoundCloud rewrites its
  // buttons several times while a song loads, which used to delete and
  // restart the spinner. The ring now lives for the whole wait, turns on the
  // browser's compositor (smooth even while the page is busy), and is only
  // ever moved with transforms. Playback itself is never touched: the layer
  // ignores the mouse, and SoundCloud's own button underneath gets the clicks.
  function installPlayFeedback() {
    const selector = `${PLAY_CONTROL}, .playControls__play`;
    const reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
    const pauseGlyph = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect x='9.5' y='8' width='4.5' height='16' rx='1.2' fill='%23fff'/%3E%3Crect x='18' y='8' width='4.5' height='16' rx='1.2' fill='%23fff'/%3E%3C/svg%3E\")";
    // The ring's faint track is a tint of the accent, so it follows the theme too.
    const ringTrack = 'var(--sc-wf-track, color-mix(in srgb, var(--sc-wf-accent, #f50) 18%, transparent))';
    const css = document.createElement('style');
    css.textContent = `
      .sc-wf-pressed { scale: .9 !important; transition: scale 70ms ease-out !important; }
      .sc-wf-layer { position: absolute; left: 0; top: 0; width: 0; height: 0; z-index: 2147483600; pointer-events: none; }
      .sc-wf-layer.is-fixed { position: fixed; }
      .sc-wf-indicator { position: absolute; left: 0; top: 0; will-change: transform; }
      .sc-wf-indicator.is-travelling { transition: transform 280ms cubic-bezier(.2, .8, .2, 1); }
      .sc-wf-disc { position: absolute; inset: 0; border-radius: 50%; opacity: 0;
        background: ${pauseGlyph} center / 52% no-repeat, var(--sc-wf-disc, #f50);
        transition: opacity 80ms ease-out; }
      .sc-wf-ring { position: absolute; inset: var(--sc-wf-ring-inset, -4px); border-radius: 50%; box-sizing: border-box;
        border: 2px solid ${ringTrack}; border-top-color: var(--sc-wf-accent, #f50);
        opacity: 0; will-change: transform, opacity; contain: strict;
        animation: sc-wf-turn 720ms linear infinite;
        transition: opacity 160ms ease 140ms, scale 220ms ease; }
      .sc-wf-label { position: absolute; left: 50%; top: calc(100% + 10px); translate: -50% 0;
        padding: 4px 8px; border-radius: 5px; background: #222; color: #fff; white-space: nowrap;
        font: 500 11px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; box-shadow: 0 2px 8px rgba(0, 0, 0, .25);
        opacity: 0; transition: opacity 180ms ease; }
      .sc-wf-indicator.is-above .sc-wf-label { top: auto; bottom: calc(100% + 10px); }
      .sc-wf-indicator.is-shown .sc-wf-disc { opacity: 1; }
      .sc-wf-indicator.is-shown .sc-wf-ring { opacity: 1; }
      .sc-wf-indicator.is-slow .sc-wf-label { opacity: 1; }
      .sc-wf-indicator.is-done .sc-wf-ring { opacity: 0; scale: 1.3; transition: opacity 220ms ease, scale 220ms ease; }
      .sc-wf-indicator.is-done .sc-wf-disc, .sc-wf-indicator.is-done .sc-wf-label { opacity: 0; transition: opacity 180ms ease 60ms; }
      .sc-wf-indicator.is-cancelled * { opacity: 0 !important; transition: opacity 100ms ease !important; }
      ${VEINED} .sc-wf-ring { border-width: 1px; }
      ${VEINED} .sc-wf-label { background: #000; color: #9c9d9a; border-radius: 0; font-weight: 400; box-shadow: 0 0 0 1px rgba(226, 228, 222, .15); }
      @keyframes sc-wf-turn { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) {
        .sc-wf-pressed { scale: 1 !important; }
        .sc-wf-ring { animation: none; border-color: ${ringTrack}; border-top-color: var(--sc-wf-accent, #f50); border-right-color: var(--sc-wf-accent, #f50); }
        .sc-wf-indicator.is-done .sc-wf-ring { scale: 1; }
        .sc-wf-indicator.is-travelling { transition: none; }
      }
    `;
    document.head.append(css);
    // One layer for page buttons (scrolls with the page, even while the page
    // is busy) and one for the bottom player (fixed, like the player).
    const layers = {};
    function layerFor(fixed) {
      const name = fixed ? 'fixed' : 'page';
      if (!layers[name]?.isConnected) {
        layers[name] = document.createElement('div');
        layers[name].className = `sc-wf-layer${fixed ? ' is-fixed' : ''}`;
        layers[name].setAttribute('aria-hidden', 'true');
        document.body.append(layers[name]);
      }
      return layers[name];
    }
    const notice = document.createElement('div');
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');
    notice.style.cssText = 'position:fixed;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);pointer-events:none;';
    document.body.append(notice);

    let pressed, pressedSpot = null, state, timer, checkQueued = false, placeQueued = false;
    function buttonFor(event) {
      const button = event.target instanceof Element ? event.target.closest(selector) : null;
      if (!button || button.matches(':disabled, [aria-disabled="true"], .sc-button-disabled')) return null;
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return null;
      return button;
    }
    function playing(button) {
      return button?.matches('.sc-button-pause, .playing, .m-playing, [data-state="playing"]')
        || /^pause\b/i.test(button?.getAttribute('title') || '')
        || /^pause\b/i.test(button?.getAttribute('aria-label') || '');
    }
    function buffering(button) {
      return button?.matches('.sc-button-buffering, .buffering, .m-buffering, [aria-busy="true"]');
    }
    // The song's length for working out its position. The player may show
    // the time remaining instead of the length ("-2:31"): songLength() turns
    // that back into the length (multiplying the progress by the remaining
    // time made the position fall once a song was past half way, so a resumed
    // song never counted as started). Kept for a few seconds per song, so the
    // two clocks updating at slightly different moments cannot make the
    // position jitter backwards.
    let knownLength = { key: '', at: 0, value: NaN };
    function lengthNow() {
      const shownLength = clockSeconds(inPlayer('.playbackTimeline__duration'));
      if (shownLength >= 0) return shownLength;
      const key = activeTrack();
      if (knownLength.key !== key || Date.now() - knownLength.at > 5000 || !(knownLength.value > 0)) {
        knownLength = { key, at: Date.now(), value: songLength() };
      }
      return knownLength.value;
    }
    function progress() {
      const width = inPlayer('.playbackTimeline__progressBar')?.style.width || '';
      const length = lengthNow();
      // Percentages are independent of player resizing and update more often
      // than the visible whole-second clock. Never use a pixel width.
      if (width.endsWith('%') && length > 0 && Number.isFinite(parseFloat(width))) {
        return parseFloat(width) * length / 100;
      }
      const passed = clockSeconds(inPlayer('.playbackTimeline__timePassed'));
      return passed >= 0 ? passed : NaN;
    }
    // Coalesce bursts of clock changes into one check per frame.
    function scheduleCheck() {
      if (!state || checkQueued) return;
      checkQueued = true;
      requestAnimationFrame(() => { checkQueued = false; check(); });
    }
    let clockTarget;
    const clockObserver = new MutationObserver(records => {
      for (const { target } of records) {
        if (target === played || target === hoverLayer || target === cursorLine || target === timeTag) continue;
        scheduleCheck();
        break;
      }
    });
    function watchClock() {
      const target = inPlayer('.playbackTimeline');
      if (target === clockTarget) return;
      clockObserver.disconnect(); clockTarget = target;
      if (target) clockObserver.observe(target, { subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:['style'] });
    }
    let seeking = false;
    function release() {
      pressed?.classList.remove('sc-wf-pressed');
      pressed = null;
    }

    // ---- The indicator ----
    function build(button) {
      const indicator = document.createElement('span');
      indicator.className = 'sc-wf-indicator';
      const disc = document.createElement('span');
      disc.className = 'sc-wf-disc';
      const ring = document.createElement('span');
      ring.className = 'sc-wf-ring';
      const label = document.createElement('span');
      label.className = 'sc-wf-label';
      indicator.append(disc, ring, label);
      return indicator;
    }
    // Where the button is. A hidden button (SoundCloud shows some only on
    // hover) keeps the last place it was seen.
    function measure(button) {
      const rect = button.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const fixed = !!button.closest('.playControls');
      return { fixed, x: rect.left + (fixed ? 0 : scrollX), y: rect.top + (fixed ? 0 : scrollY), w: rect.width, h: rect.height, bottom: rect.bottom };
    }
    function styleIndicator(button) {
      // Round play buttons get the optimistic "pause" disc in their own color;
      // the bottom player's plain icon gets just the ring.
      const round = !button.closest('.playControls');
      const color = round ? getComputedStyle(button).backgroundColor : '';
      const opaque = color && !/rgba\(.*,\s*0(?:\.0+)?\)$|transparent/.test(color);
      const indicator = state.indicator;
      // The indicator's layer sits outside the player, so the theme's accent
      // (set on the player's waveform) does not reach it: set it here.
      const bar = inPlayer('.playbackTimeline__progressBar');
      const accent = colors?.orange || (bar ? usableColor(getComputedStyle(bar).backgroundColor, FALLBACK_ORANGE) : FALLBACK_ORANGE);
      indicator.style.setProperty('--sc-wf-accent', accent);
      indicator.style.setProperty('--sc-wf-disc', opaque ? color : accent);
      indicator.style.setProperty('--sc-wf-ring-inset', round ? '-4px' : '-7px');
      indicator.firstElementChild.style.display = round ? '' : 'none';
    }
    function place(known) {
      if (!state) return;
      const spot = known || measure(state.button) || state.spot;
      if (!spot) return;
      const { indicator } = state;
      const moving = state.spot && (state.spot.fixed !== spot.fixed || Math.abs(state.spot.x - spot.x) > 2 || Math.abs(state.spot.y - spot.y) > 2);
      if (state.spot && state.spot.fixed !== spot.fixed && !reducedMotion.matches) {
        // Moving between the page and the bottom player: start from where it
        // is on screen now, then glide there.
        const from = { x: state.spot.x - (state.spot.fixed ? 0 : scrollX), y: state.spot.y - (state.spot.fixed ? 0 : scrollY) };
        indicator.classList.remove('is-travelling');
        indicator.style.transform = `translate(${from.x + (spot.fixed ? 0 : scrollX)}px, ${from.y + (spot.fixed ? 0 : scrollY)}px)`;
        layerFor(spot.fixed).append(indicator);
        void indicator.offsetWidth; // Commit the starting point (only on this rare move).
        indicator.classList.add('is-travelling');
      } else if (indicator.parentElement !== layerFor(spot.fixed)) {
        layerFor(spot.fixed).append(indicator);
      }
      if (!state.spot || state.spot.w !== spot.w || state.spot.h !== spot.h) {
        indicator.style.width = `${spot.w}px`;
        indicator.style.height = `${spot.h}px`;
      }
      if (moving || !state.spot) indicator.style.transform = `translate(${spot.x}px, ${spot.y}px)`;
      indicator.classList.toggle('is-above', spot.bottom > innerHeight - 70);
      state.spot = spot;
    }
    function schedulePlace() {
      if (!state || placeQueued) return;
      placeQueued = true;
      requestAnimationFrame(() => { placeQueued = false; place(); });
    }
    function say(text) {
      if (!state || state.said === text) return;
      state.said = text;
      state.indicator.lastElementChild.textContent = text;
      state.indicator.classList.toggle('is-slow', !!text);
      if (notice.textContent !== text) notice.textContent = text;
    }
    // done: the song started (ring widens and fades); otherwise cancelled.
    function finish(done) {
      if (!state) return;
      clearTimeout(timer);
      clockObserver.disconnect(); clockTarget = null;
      const { indicator } = state;
      indicator.classList.add(done ? 'is-done' : 'is-cancelled');
      setTimeout(() => indicator.remove(), done ? 320 : 140);
      state = null;
      notice.textContent = '';
    }
    // If SoundCloud replaced the button, follow the song's new button, or
    // glide down to the bottom player's.
    function retarget() {
      if (state.button.isConnected && location.pathname === state.page) return;
      if (state.retryAt > Date.now()) return;
      state.page = location.pathname;
      let next = null;
      if (state.key) {
        for (const candidate of document.querySelectorAll(PLAY_CONTROL)) {
          const container = candidate.closest(SONG_CONTAINER);
          if (container && songIn(container) === state.key && measure(candidate)) { next = candidate; break; }
        }
      }
      next = next || inPlayer('.playControls__play');
      if (!next) { state.retryAt = Date.now() + 1000; return; }
      if (next !== state.button) {
        state.button = next;
        styleIndicator(next);
        place();
      }
    }
    function check() {
      if (!state) return;
      clearTimeout(timer);
      if (document.hidden) {
        state.evidence = null;
        timer = setTimeout(check, 500);
        return;
      }
      watchClock();
      retarget();
      const age = Date.now() - state.started;
      const current = activeTrack();
      const bottom = inPlayer('.playControls__play');
      const sameSong = state.key ? trackPath(current) === trackPath(state.key)
        : !!current && current !== state.previous;
      if (sameSong) state.matched = current;
      else if (state.matched && current && current !== state.matched) { finish(false); return; }
      const result = playbackAdvanced(state.evidence, sameSong ? current : '', progress(), Date.now(),
        seeking || !inPlayer('.playbackTimeline.is-scrubbable') || buffering(state.button) || buffering(bottom) || !(playing(bottom) || playing(state.button)));
      state.evidence = result.evidence;
      if (result.started) { finish(true); return; }
      say(age >= 12000 ? 'Still waiting for SoundCloud' : age >= 1500 ? 'Starting…' : '');
      // No timeout: a stalled request keeps its indicator until it plays,
      // the user cancels it with Pause, or another song is requested. Clock
      // changes trigger checks directly; this slower poll is only a fallback
      // (and catches the button moving because the page changed around it).
      // The indicator scrolls with the page by itself; re-measure only now and
      // then, to follow the button if the page shifts around it.
      if (Date.now() - (state.placedAt || 0) > 500) { state.placedAt = Date.now(); schedulePlace(); }
      timer = setTimeout(check, 250);
    }
    function bounce(button) {
      if (reducedMotion.matches || typeof button.animate !== 'function') return;
      // CSS scale preserves SoundCloud's own positioning transforms on artwork.
      try { button.animate([{ scale: '0.9' }, { scale: '1.06', offset: 0.6 }, { scale: '1' }], { duration: 240, easing: 'ease-out' }); } catch { /* Optional. */ }
    }

    // ---- Input ----
    document.addEventListener('pointerdown', event => {
      if (event.target instanceof Element && event.target.closest('.playbackTimeline__progressWrapper')) {
        seeking = true;
        if (state) state.evidence = null;
      }
    }, true);
    document.addEventListener('keydown', event => {
      if (state && event.target instanceof Element && event.target.closest('.playbackTimeline')) state.evidence = null;
    }, true);
    // Press: react before the click even happens (SoundCloud acts on release).
    document.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      const button = buttonFor(event);
      if (!button) return;
      release(); pressed = button;
      // Measure before the press shrinks it, so the disc matches its real size.
      pressedSpot = { button, spot: measure(button) };
      button.classList.add('sc-wf-pressed');
      // Start fetching the waveform of the song about to play.
      if (!playing(button)) {
        const key = button.matches('.playControls__play') ? '' : clickedSong(event);
        if (key && key !== currentKey) void fetchSamples(key).catch(() => {});
      }
    }, true);
    document.addEventListener('pointerup', () => { seeking = false; release(); }, true);
    document.addEventListener('pointercancel', () => { seeking = false; release(); }, true);
    window.addEventListener('blur', () => { seeking = false; release(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
    window.addEventListener('resize', schedulePlace, { passive: true });
    document.addEventListener('click', event => {
      if (event.button !== 0) return;
      const button = buttonFor(event);
      if (!button) return;
      release();
      bounce(button);
      if (playing(button)) { finish(false); return; } // Pause cancels a pending start too.
      finish(false);
      const key = button.matches('.playControls__play') ? activeTrack()
        : clickSongs.has(event) ? clickSongs.get(event) : clickedSong(event);
      state = { button, key, previous: activeTrack(), evidence: null, matched: null, started: Date.now(), page: location.pathname, indicator: build(button), spot: null, said: null };
      styleIndicator(button);
      place(pressedSpot?.button === button ? pressedSpot.spot : null);
      pressedSpot = null;
      // Show it in the same frame: the optimistic disc at once, the ring after
      // a short delay (see the CSS), so quick starts never show a spinner.
      state.indicator.classList.add('is-shown');
      check();
    }, true);
  }
  installPlayFeedback();

  // A small, bounded check also handles SPA navigation and player replacement.
  // No audio interception, framework hooks, API keys, or synthetic seek events.
  let watchedPlayer = null;
  const relevant = '.playbackSoundBadge__titleLink, .playbackTimeline, .playbackTimeline__progressWrapper, .playbackTimeline__progressBar';
  function containsPlayerPart(nodes) {
    for (const node of nodes) {
      if (node.nodeType === 1 && (node.matches(relevant) || node.querySelector(relevant))) return true;
    }
    return false;
  }
  // The observer already batches changes. Ignore elapsed-time text and our
  // own canvases, labels and hover updates, but respond to a new song at once.
  const playerWatcher = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes'
        ? record.target.matches('.playbackSoundBadge__titleLink')
        : containsPlayerPart(record.addedNodes) || containsPlayerPart(record.removedNodes)) {
        tick();
        break;
      }
    }
  });
  function checkPlayer() {
    const root = player();
    if (root !== watchedPlayer) {
      playerWatcher.disconnect();
      watchedPlayer = root;
      if (root) playerWatcher.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
    }
    tick();
  }
  window.setInterval(checkPlayer, TICK_MS);
  document.addEventListener('visibilitychange', () => {
    checkPlayer();
    pendingWaves.clear();
    reconcileAt = 0;
    if (!document.hidden) { updateProgress(); scheduleBigScan(); if (bigs.size) queueBig(); }
  });
  checkPlayer();
})(Math, Array, Number, Map, Float32Array, Float64Array, Path2D, performance, Infinity);
