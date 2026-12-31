// ==UserScript==
// @name         SoundCloud Layout
// @namespace    local.soundcloud.layout
// @version      1.41.0
// @description  A tidier SoundCloud for big Likes lists: a fast-scroll rail with song previews, year markers and the playing song; a filter bar with sorting; compact song rows; fewer promotions.
// @match        https://soundcloud.com/*
// @match        https://www.soundcloud.com/*
// @run-at       document-start
// @sandbox      raw
// @grant        none
// @noframes
// @license      MIT
// ==/UserScript==

// SoundCloud Layout 1.41.0

// Sorting Likes requires "SoundCloud Likes & Long Lists" 1.17.0 or newer.
// Works on its own. With "SoundCloud Likes & Long Lists" 1.8.5 or later also
// turned on, the song position and jumps work on lists drawn as a window
// (where most songs are not on the page at any moment), and the fast-scroll
// rail previews song titles and shows when you liked them. The order of
// Playlists and what happens between songs ("Load early", "Close gaps") are
// carried out by that script ("Close gaps" also needs "SoundCloud Bottom
// Player Waveform"). How the veins look is drawn, and previewed in the
// settings, by "SoundCloud Bottom Player Waveform" 1.50.0 or newer.

(() => {
  'use strict';

  const KEY = '__scLayoutV1';
  if (window[KEY]) return;
  window[KEY] = true;

  // ===========================================================================
  // Settings
  // ===========================================================================

  const STORE = 'sc-layout-settings-v1';
  // `flag` is the word added to <html data-scl="..."> while the setting is on.
  // `relayout` settings change the height of songs in lists. One with a `size`
  // is a number, or null for the usual look; it is also written as a CSS variable.
  const OPTIONS = [
    { key: 'harkonnen', flag: 'harkonnen', on: false,
      hint: 'Plain black with fine, vein-like threads across SoundCloud in dark mode. Keeps cover art in color.' },
    { key: 'listBar', flag: 'list-bar', on: true,
      hint: 'SoundCloud\'s filter and grid/list buttons in one bar that stays under the header while you scroll.' },
    { key: 'scrubber', flag: 'scrubber', on: true,
      hint: 'Drag to browse Likes by month. Click the marker to return to the playing song. Short results use normal scrolling.' },
    { key: 'hideScrollbar', flag: 'hide-scrollbar', on: true,
      hint: 'The fast-scroll rail takes its place. The scrollbar comes back wherever the rail is not shown.' },
    { key: 'playlistsByPlayed', flag: 'playlists-default-order', flagWhenOff: true, on: true,
      hint: 'Your Playlists page lists the ones you played most recently first (from your listening history), then the rest in the usual order. Needs the "Likes & Long Lists" script.' },
    { key: 'preloadNext', flag: 'no-preload', flagWhenOff: true, on: true,
      hint: 'Fetches the next song\'s first seconds of audio ahead of time, so it starts right away. Needs the "Likes & Long Lists" script.' },
    { key: 'skipSilence', flag: 'skip-silence', on: false,
      hint: 'Starts the next song as the music ends. May trim the last moment of a quiet fade-out. Needs both the "Likes & Long Lists" and "Bottom Player Waveform" scripts.' },
    { key: 'highlightPlaying', flag: 'highlight-playing', on: false,
      hint: 'A stripe on its row in list view, wherever it is in your lists.' },
    { key: 'waveformPlays', flag: 'waveform-plays', on: true,
      hint: 'A song\'s waveform starts it from where you click; the player\'s waveform also resumes when paused.' },
    { key: 'compact', flag: 'compact', on: false, relayout: true,
      hint: 'Smaller artwork and waveform in list view, so more songs fit on screen.' },
    { key: 'hideCommentBox', flag: 'no-comment-box', on: true, relayout: true },
    { key: 'hideWaveformComments', flag: 'no-waveform-comments', on: false },
    { key: 'quietActions', flag: 'quiet-actions', on: true,
      hint: 'They appear when you point at a song or move to it with the keyboard.' },
    { key: 'hidePromos', flag: 'no-promos', on: true,
      hint: 'Upgrade buttons, For Artists, and banners.' },
    { key: 'hideFooter', flag: 'no-footer', on: true },
    { key: 'modern', flag: 'modern', on: true, relayout: true },
    { key: 'hideActions', flag: 'no-actions', on: false },
    { key: 'artSize', flag: 'art-size', size: ['--scl-art', 'px'], on: null, relayout: true, label: 'Size', min: 48, max: 220, step: 4 },
    { key: 'artRound', flag: 'art-round', size: ['--scl-round', '%'], on: null, label: 'Corners', min: 0, max: 50, step: 1 },
    { key: 'titleSize', flag: 'title-size', size: ['--scl-title', 'px'], on: null, relayout: true, label: 'Size', min: 11, max: 26, step: 1 },
    { key: 'waveHeight', flag: 'wave-height', size: ['--scl-wave', 'px'], on: null, relayout: true, label: 'Height', min: 24, max: 120, step: 2 },
    { key: 'rowGap', flag: 'row-gap', size: ['--scl-gap', 'px'], on: null, relayout: true, label: 'Space', min: 0, max: 64, step: 2 },
    { key: 'gridColumns', flag: 'grid-columns', size: ['--scl-columns', ''], on: null, relayout: true, label: 'Per row', min: 3, max: 10, step: 1 },
    { key: 'gridGap', flag: 'grid-gap', size: ['--scl-grid-gap', 'px'], on: null, relayout: true, label: 'Space', min: 0, max: 64, step: 2 },
    // On a song's own page.
    { key: 'songArt', song: 'no-art', on: true },
    { key: 'songField', song: 'no-field', on: true },
    { key: 'songComments', song: 'no-comments', on: true },
    { key: 'songSide', song: 'no-side', on: true },
  ];
  // How the veins look, on the big waveforms and in the bottom player: each from
  // 0 to 200, with 100 the usual. The Bottom Player Waveform script draws them.
  const LOOKS = {
    light: ['Brightness', 'How bright the strands are.'],
    contrast: ['Contrast', 'How much darker the part still to come is.'],
    falloff: ['Falloff', 'How gradually the light ends where the song is.'],
    trail: ['Trail', 'How much the part played long ago cools down.'],
    tips: ['Tip fade', 'How much strands fade towards their tips.'],
    glow: ['Glow', 'The haze around the light\'s front.'],
    head: ['Playhead', 'How bright the point of light is.'],
    density: ['Density', 'How many strands there are.'],
    thick: ['Thickness'],
    height: ['Height'],
    loose: ['Flyaways', 'Strands that come loose.'],
    roots: ['Roots', 'What grows below the line.'],
    forks: ['Forks', 'How often strands branch.'],
    curl: ['Curl', 'From straight needles to strands that bend round.'],
    waves: ['Wiggle', 'How much strands wander on their way.'],
    lean: ['Lean', 'From upright, like grass, to long and swept.'],
    dynamics: ['Dynamics', 'How much lower quiet parts are than loud ones.'],
    detail: ['Detail', 'From broad swells to every beat.'],
    clumps: ['Clumps', 'From evenly spaced to gathered in tufts.'],
    sway: ['Sway', 'How far the line itself swings.'],
    line: ['Line', 'How high up the line lies.'],
    climb: ['Climb', 'The line rises with the music, or sinks under it.'],
  };
  const LOOK_GROUPS = {
    big: [['Light', ['light', 'contrast', 'falloff', 'trail', 'tips']], ['Strands', ['density', 'thick', 'clumps', 'lean', 'curl', 'waves', 'forks', 'loose']], ['Shape', ['height', 'climb', 'dynamics', 'detail', 'line', 'sway', 'roots']]],
    bar: [['Light', ['light', 'contrast', 'falloff', 'trail', 'tips', 'glow', 'head']], ['Strands', ['density', 'thick', 'height', 'loose']]],
  };
  const lookKey = (kind, name) => `${kind}.${name}`;
  // A small drawing of each one below, three to a row.
  const LOOKS_ART = 'data:image/webp;base64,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';
  // Ready-made looks for the big waveforms. Each sets how strands grow and what
  // they follow (what it leaves out goes back to 100), and leaves the light as it is.
  const PRESETS = [
    ['Usual', {}],
    ['Reeds', { lean: 60, waves: 40, curl: 40, clumps: 50, roots: 60 }],
    ['Drift', { lean: 170, density: 70, loose: 160, waves: 140, roots: 120 }],
    ['Ringlets', { curl: 180, clumps: 150, waves: 60, density: 85 }],
    ['Smoke', { thick: 45, density: 170, forks: 150, tips: 140 }],
    ['Tufts', { clumps: 190, lean: 80, forks: 130, roots: 140 }],
    ['Tide', { climb: 170, sway: 140, curl: 130, lean: 130 }],
    ['Bare', { density: 35, roots: 0, loose: 60, forks: 40 }],
    ['Undertow', { climb: 30, line: 150, roots: 200, height: 70 }],
  ].map(([name, own]) => [name, Object.fromEntries(['tips', ...LOOK_GROUPS.big.slice(1).flatMap(([, names]) => names)].map(look => [lookKey('big', look), own[look] ?? 100]))]);
  for (const [kind, groups] of Object.entries(LOOK_GROUPS)) for (const name of groups.flatMap(([, names]) => names)) {
    OPTIONS.push({ key: lookKey(kind, name), look: kind, on: 100, label: LOOKS[name][0], hint: LOOKS[name][1], min: 0, max: 200, step: 5 });
  }
  const lookOptions = OPTIONS.filter(option => option.look);
  const lookWords = kind => {
    const words = [];
    for (const { key, look } of lookOptions) {
      if ((!kind || look === kind) && settings[key] !== 100) words.push(`${key}:${Number(settings[key])}`);
    }
    return words.join(' ');
  };
  const DEFAULTS = Object.fromEntries(OPTIONS.map(option => [option.key, option.on]));
  let settings = load();
  function load() {
    try {
      const { tightGrid, ...saved } = JSON.parse(localStorage.getItem(STORE) || '{}');
      if (tightGrid) saved.gridGap ??= 16; // Before 1.27.0 this was a switch.
      return { ...DEFAULTS, ...saved };
    }
    catch { return { ...DEFAULTS }; }
  }
  let stored = true;
  function save() {
    try { localStorage.setItem(STORE, JSON.stringify(settings)); stored = true; } catch { stored = false; }
  }
  // Flags go in an attribute rather than classes, so SoundCloud resetting the
  // page's classes cannot switch them off. The attribute is always present
  // while this script runs (even with no flags), which is how the Likes &
  // Long Lists script knows to follow these settings.
  function applyFlags() {
    // Most flags mark a setting that is on; a few mark one turned off (the default is on).
    const root = document.documentElement;
    const on = option => option.size ? settings[option.key] != null : Boolean(settings[option.key]) !== Boolean(option.flagWhenOff);
    if (!root) return;
    const flags = OPTIONS.filter(option => option.flag && on(option)).map(option => option.flag).join(' ');
    if (root.getAttribute('data-scl') !== flags) root.setAttribute('data-scl', flags);
    const words = lookWords();
    if ((root.getAttribute('data-scl-wave') || '') !== words) {
      if (words) root.setAttribute('data-scl-wave', words); else root.removeAttribute('data-scl-wave');
    }
    for (const { key, size } of OPTIONS) {
      if (!size) continue;
      const value = settings[key] == null ? '' : `${Number(settings[key])}${size[1]}`;
      if (root.style.getPropertyValue(size[0]) !== value) root.style.setProperty(size[0], value);
    }
  }
  // At the very start the page may not have its root element yet.
  function whenRoot(run) {
    if (document.documentElement) { run(); return; }
    const observer = new MutationObserver(() => {
      if (!document.documentElement) return;
      observer.disconnect();
      run();
    });
    observer.observe(document, { childList: true });
  }

  // ===========================================================================
  // Styles
  // ===========================================================================

  const ROW = '.soundList__item';
  // Inline vector details are painted as CSS backgrounds. No extra rows,
  // font requests, timers or animation loops are required.
  const etching = (width, height, graphic, aspect = 'xMidYMid meet') =>
    'data:image/svg+xml,' + encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="${aspect}" fill="#f4f3ed">${graphic}</svg>`
    );

  // Veins: threads that wander along a line, cross and taper to nothing.
  // Drawn once, from a fixed seed, as plain SVG backgrounds. With a `strength`
  // below 1 they are fainter and dissolve all the way out to both ends.
  function veins(length, depth, { seed, line, sway, threads, upright = false, strength = 1 }) {
    const random = () => { // A small repeatable random number generator.
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const paths = [];
    const draw = (points, width) => {
      const last = points.length - 1;
      for (let i = 0; i < last; i += 4) {
        const end = Math.min(i + 4, last);
        const t = (i + (end - i + 1) / 2) / last;
        const w = width * Math.min(1, 5 * Math.min(t, 1 - t) + .15);
        const opacity = Math.min(.9, .25 + w * .6) * (strength < 1 ? strength * Math.sin(Math.PI * t) ** .8 : 1);
        let d = points[i];
        for (let j = i + 1; j <= end; j++) d += 'L' + points[j];
        paths.push(`<path d="M${d}" stroke-width="${w.toFixed(2)}" opacity="${opacity.toFixed(2)}"/>`);
      }
    };
    for (let k = 0; k < threads; k++) {
      const [p, q, r] = [random() * 7, random() * 7, 60 + random() * 70];
      const points = [];
      for (let a = 0; a <= length; a += 4) {
        const b = line + sway * (.62 * Math.sin(a / r + p) + .38 * Math.sin(a / (r * .37) + q));
        points.push(upright ? b.toFixed(1) + ' ' + a.toFixed(1) : a.toFixed(1) + ' ' + b.toFixed(1));
      }
      draw(points, k ? .55 : .95);
    }
    const [w, h] = upright ? [depth, length] : [length, depth];
    return etching(w, h, `<g fill="none" stroke="#d6d6d2" stroke-linejoin="round">${paths.join('')}</g>`, 'none');
  }
  // Shade over an artist's picture: black at the bottom, dark up to the top of
  // the waveform, then lighter; and dark in the corner where the title is.
  const SHADE = (wave, clear) => `radial-gradient(ellipse 240px 84px at 100% 0,rgba(0,0,0,.78),rgba(0,0,0,.5) 50%,transparent),
    radial-gradient(ellipse 78% 190px at 0 0,rgba(0,0,0,.82),rgba(0,0,0,.6) 45%,transparent),
    linear-gradient(0deg,#000,rgba(0,0,0,.9) calc(${wave} * .5),rgba(0,0,0,.8) ${wave},rgba(0,0,0,.34) ${clear},rgba(0,0,0,.3))`;
  const strand = veins(1104, 14, { seed: 5, line: 8, sway: 3.6, threads: 2 });
  const faint = veins(1104, 14, { seed: 5, line: 8, sway: 3, threads: 2, strength: .43 });
  const knot = veins(520, 12, { seed: 8, line: 6, sway: 4, threads: 2 });
  const HK = 'html[data-scl~="harkonnen"][data-scl-night]';
  const STYLES = `
html { --scl-accent: #ff5500; --scl-header: 46px; --scl-bg: #fff; --scl-bar-z: 5; }

/* --- Fewer promotions -------------------------------------------------- */
html[data-scl~="no-promos"] .header__upsellWrapper,
html[data-scl~="no-promos"] .header__forArtistsButton,
html[data-scl~="no-promos"] .l-product-banners,
html[data-scl~="no-promos"] .playControls__panel.m-upsell-styling { display: none !important; }
html[data-scl~="no-footer"] .l-collection .l-footer { display: none !important; }

/* --- Song rows (list view) --------------------------------------------- */
html[data-scl~="no-comment-box"] ${ROW} .commentForm { display: none !important; }
html[data-scl~="no-waveform-comments"] ${ROW} .waveformCommentsNode,
html[data-scl~="no-waveform-comments"] ${ROW} .commentPlaceholder,
html[data-scl~="no-waveform-comments"] ${ROW} .commentPopover__wrapper { display: none !important; }

/* Hidden buttons move after "More", so no gap is left between Like and More. */
html[data-scl~="quiet-actions"] ${ROW} .soundActions .sc-button-group { display: flex; align-items: center; }
html[data-scl~="quiet-actions"] ${ROW} :is(.sc-button-repost, .sc-button-share, .sc-button-copylink):not(.sc-button-selected) {
  order: 1; opacity: 0; transition: opacity 120ms ease;
}
html[data-scl~="quiet-actions"] ${ROW} :is(:hover, :focus-within) :is(.sc-button-repost, .sc-button-share, .sc-button-copylink) { opacity: 1; }

/* Compact rows lay the song out explicitly, so they do not depend on how
   SoundCloud positions the artwork. */
html[data-scl~="compact"] ${ROW} .sound__body { display: flex !important; align-items: flex-start; gap: 14px; min-height: 0 !important; }
html[data-scl~="compact"] ${ROW} .sound__artwork {
  position: static !important; float: none !important; flex: none; margin: 0 !important;
  width: 88px !important; height: 88px !important;
}
html[data-scl~="compact"] ${ROW} .sound__artwork :is(.sound__coverArt, .image, .image > span) { width: 88px !important; height: 88px !important; display: block; }
html[data-scl~="compact"] ${ROW} .sound__content { flex: 1; min-width: 0; margin: 0 !important; padding: 0 !important; }
html[data-scl~="compact"] ${ROW} .sound__header { margin-bottom: 4px !important; padding-left: 0 !important; padding-right: 0 !important; }
html[data-scl~="compact"] ${ROW} .sound__waveform { height: 40px !important; padding-left: 0 !important; padding-right: 0 !important; }
html[data-scl~="compact"] ${ROW} .sound__waveform .waveform { height: 40px !important; }
html[data-scl~="compact"] ${ROW} .sound__waveform canvas { width: 100% !important; height: 100% !important; }
html[data-scl~="compact"] ${ROW} .sound__soundActions { margin-top: 6px !important; padding-left: 0 !important; }
html[data-scl~="compact"] ${ROW} .sound__footer { padding-right: 0 !important; }
html[data-scl~="compact"] ${ROW} .sound__footerRight { margin-top: 6px !important; }
html[data-scl~="compact"] ${ROW} { margin: 0 !important; padding-top: 10px !important; padding-bottom: 10px !important; }
html[data-scl~="compact"] ${ROW} .sound { margin: 0 !important; padding: 0 !important; }

/* --- The playing song in lists ------------------------------------------ */
html[data-scl~="highlight-playing"] .soundList__item.scl-playing {
  box-shadow: inset 3px 0 0 var(--scl-accent); background-color: color-mix(in srgb, var(--scl-accent) 7%, transparent);
}

/* --- Rounded artwork and row highlight ---------------------------------- */
html[data-scl~="modern"] ${ROW} .sound__artwork :is(.image, .image > span),
html[data-scl~="modern"] .playbackSoundBadge__avatar :is(.image, .image > span) { border-radius: 6px; overflow: hidden; }
html[data-scl~="modern"] .playableTile__artwork :is(.image, .image > span, .playableTile__imageOverlay) { border-radius: 8px; overflow: hidden; }
html[data-scl~="modern"] ${ROW} {
  border-radius: 10px; margin-left: -10px !important; margin-right: -10px !important;
  padding-left: 10px !important; padding-right: 10px !important; transition: background-color 120ms ease;
}
html[data-scl~="modern"] ${ROW}:hover { background-color: color-mix(in srgb, currentColor 5%, transparent); }
html[data-scl~="modern"] :is(${ROW}, .badgeList__item, .playControls, .collectionSection__top) :focus-visible {
  outline: 2px solid var(--scl-accent) !important; outline-offset: 2px; border-radius: 4px;
}

/* --- List bar: SoundCloud's own filter and view buttons, tidied, kept in view --- */
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top {
  position: sticky; top: var(--scl-header); z-index: var(--scl-bar-z);
  display: flex; align-items: center; gap: 10px; min-height: 52px; box-sizing: border-box;
  padding-top: 8px !important; padding-bottom: 8px !important; margin-bottom: 8px !important;
  background: var(--scl-bg);
}
/* As wide as a highlighted row, so rows passing underneath never show at its sides. */
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top::before {
  content: ""; position: absolute; inset: 0 -12px; background: var(--scl-bg); z-index: -1;
}
/* A hairline under the bar, only once it is pinned under the header. */
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top::after {
  content: ""; position: absolute; left: -12px; right: -12px; bottom: 0; height: 1px;
  background: color-mix(in srgb, currentColor 12%, transparent); opacity: 0; transition: opacity 150ms ease;
}
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top.scl-stuck::after { opacity: 1; }
/* The tabs above already say Likes; keep the heading for screen readers only. */
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__subHeading,
html[data-scl~="list-bar"] .collection__likesSection .listDisplayToggle__title {
  position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap;
}
/* Filter on the left, view buttons on the right. */
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top > .collectionSection__filters { order: 1; margin: 0 !important; }
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top > .collectionSection__flexFill { order: 2; flex: 1; }
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top > .collectionSection__action { order: 3; margin: 0 !important; }
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__filters .textfield__input {
  width: 260px; max-width: 40vw; height: 34px; box-sizing: border-box; margin: 0 !important;
  padding: 0 32px 0 34px !important; border-radius: 17px !important;
  border: 1px solid color-mix(in srgb, currentColor 14%, transparent) !important;
  background: color-mix(in srgb, currentColor 6%, transparent) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Ccircle cx='7' cy='7' r='4.5' fill='none' stroke='%23999' stroke-width='1.5'/%3E%3Cpath d='M10.5 10.5 14 14' stroke='%23999' stroke-width='1.5' stroke-linecap='round'/%3E%3C/svg%3E") no-repeat 12px 50% / 15px 15px !important;
  color: inherit; font: inherit; font-size: 14px; transition: border-color 120ms ease, background-color 120ms ease;
}
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__filters .textfield__input:hover { border-color: color-mix(in srgb, currentColor 26%, transparent) !important; }
html[data-scl~="list-bar"] .collection__likesSection .collectionSection__filters .textfield__input:focus {
  outline: none; border-color: var(--scl-accent) !important; background-color: color-mix(in srgb, currentColor 9%, transparent) !important;
}
/* Sorting uses a native menu and one direction button, beside the view switch. */
.collection__likesSection .scl-sort {
  order: 2; display: inline-flex; align-items: center; flex: none; height: 34px;
  color: var(--scl-ink, inherit); background: color-mix(in srgb, currentColor 6%, transparent);
  border-radius: 10px; font: 500 13px/1 system-ui, sans-serif; vertical-align: middle;
}
.scl-sort__field { position: relative; display: flex; align-items: center; }
.scl-sort__field::after {
  content: ""; position: absolute; right: 11px; top: 13px; width: 5px; height: 5px;
  transform: rotate(45deg); border: solid currentColor; border-width: 0 1.5px 1.5px 0;
  pointer-events: none; opacity: 0.68;
}
.scl-sort select, .scl-sort button {
  appearance: none; height: 34px; box-sizing: border-box; margin: 0; border: 0;
  background: transparent; color: inherit; font: inherit; cursor: pointer;
}
.scl-sort select { padding: 0 27px 0 12px; border-radius: 10px 0 0 10px; }
.scl-sort option { color: var(--scl-ink, CanvasText); background: var(--scl-bg, Canvas); }
.scl-sort button {
  position: relative; width: 34px; padding: 0; border-radius: 0 10px 10px 0;
  display: grid; place-items: center; font-size: 17px; line-height: 1;
}
.scl-sort button::before {
  content: ""; position: absolute; left: 0; height: 16px; width: 1px;
  background: color-mix(in srgb, currentColor 14%, transparent);
}
.scl-sort :is(select,button):hover { background-color: color-mix(in srgb, currentColor 7%, transparent); }
.scl-sort :is(select,button):focus-visible { outline: 2px solid var(--scl-accent); outline-offset: -2px; }
.scl-sort :disabled { cursor: default; opacity: 0.5; }
@media (max-width: 620px) {
  html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top:has(.scl-sort) {
    flex-wrap: wrap; row-gap: 6px;
  }
  html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top:has(.scl-sort) .collectionSection__filters {
    flex: 1 1 100%;
  }
  html[data-scl~="list-bar"] .collection__likesSection .collectionSection__top:has(.scl-sort) .textfield__input {
    width: 100%; max-width: none;
  }
}
/* The grid/list buttons as one two-part switch. */
html[data-scl~="list-bar"] .collection__likesSection .listDisplayToggle__options {
  display: flex; gap: 2px; padding: 2px; margin: 0; border-radius: 10px;
  background: color-mix(in srgb, currentColor 6%, transparent);
}
html[data-scl~="list-bar"] .collection__likesSection .listDisplayToggle__options > li { margin: 0 !important; }
html[data-scl~="list-bar"] .collection__likesSection .listDisplayToggle__options button {
  width: 36px; height: 30px; margin: 0 !important; border: 0 !important; border-radius: 8px !important;
  background-color: transparent !important; box-shadow: none !important; opacity: 0.6; transition: opacity 120ms ease, background-color 120ms ease;
}
html[data-scl~="list-bar"] .collection__likesSection .listDisplayToggle__options button:hover { opacity: 0.9; }
html[data-scl~="list-bar"] .collection__likesSection .listDisplayToggle__options button.scl-on {
  opacity: 1; background-color: color-mix(in srgb, currentColor 14%, transparent) !important;
}
html[data-scl~="list-bar"] .collection__likesSection .listDisplayToggle__options button:focus-visible { outline: 2px solid var(--scl-accent) !important; outline-offset: 1px; }
.scl-found { animation: scl-found 1.4s ease-out; }
@keyframes scl-found { from { box-shadow: inset 0 0 0 2px var(--scl-accent); } to { box-shadow: inset 0 0 0 2px transparent; } }

/* --- Fast-scroll rail -------------------------------------------------- */
/* The page's own scrollbar is hidden only while the rail is showing. */
html[data-scl~="hide-scrollbar"][data-scl-rail] { scrollbar-width: none; }
html[data-scl~="hide-scrollbar"][data-scl-rail]::-webkit-scrollbar { display: none; width: 0; height: 0; }
.scl-rail {
  position: fixed; right: 4px; width: 24px; z-index: var(--scl-bar-z);
  color: var(--scl-ink); cursor: pointer; touch-action: none; user-select: none; outline: none;
  font: inherit; font-size: 11px; font-variant-numeric: tabular-nums;
  --scl-rail-opacity: 0.64;
}
.scl-rail[hidden] { display: none !important; }
.scl-rail:is(:hover, .is-active, .is-dragging, :focus-visible) { --scl-rail-opacity: 1; }
.scl-rail__track, .scl-rail__marks, .scl-rail__thumb {
  opacity: var(--scl-rail-opacity); transition: opacity 150ms ease;
}
.scl-rail__track, .scl-rail__thumb, .scl-rail__tick {
  position: absolute; border-radius: 2px; pointer-events: none;
}
.scl-rail__track {
  top: 0; bottom: 0; right: 6px; width: 2px;
  background: color-mix(in srgb, currentColor 12%, transparent);
}
.scl-rail__tick {
  right: 7px; width: 6px; height: 1px;
  background: color-mix(in srgb, currentColor 26%, transparent);
}
.scl-rail__tick.is-year { width: 10px; background: color-mix(in srgb, currentColor 45%, transparent); }
.scl-rail__label {
  position: absolute; right: 24px; transform: translateY(-50%); padding: 2px 4px;
  font-size: 11px; line-height: 16px; font-weight: 400; white-space: nowrap;
  color: color-mix(in srgb, var(--scl-ink) 68%, transparent); transition: opacity 120ms ease;
}
.scl-rail__label:hover { color: var(--scl-ink); }
/* One month beside the thumb during a scroll. The preview includes its own month. */
.scl-rail__month {
  position: absolute; right: 24px; transform: translateY(-50%); padding: 2px 4px;
  font: 500 11px/16px system-ui, sans-serif; color: var(--scl-ink);
  white-space: nowrap; pointer-events: none; opacity: 0; transition: opacity 120ms ease;
}
.scl-rail.is-active:not(.is-dragging, .is-previewing) .scl-rail__month:not(:empty) { opacity: 0.88; }
.scl-rail.is-active:not(.is-dragging, .is-previewing) .scl-rail__label.is-near { opacity: 0; pointer-events: none; }
.scl-rail__thumb {
  right: 5px; top: 0; width: 4px; height: 28px;
  background: color-mix(in srgb, var(--scl-ink) 54%, var(--scl-bg));
}
.scl-rail__thumb::before { content: ""; position: absolute; inset: 0 -3px; pointer-events: auto; }
.scl-rail:focus-visible .scl-rail__thumb { outline: 2px solid var(--scl-accent); outline-offset: 2px; }
/* Keep a separate hit area so the thumb is still draggable beside the song. */
.scl-rail__now {
  position: absolute; left: 0; width: 14px; height: 22px; margin-top: -11px;
  display: grid; place-items: center; opacity: 1; transition: opacity 150ms ease;
}
.scl-rail__now::before {
  content: ""; width: 6px; height: 6px; border-radius: 50%;
  background: var(--scl-accent); box-shadow: 0 0 0 2px var(--scl-bg);
}
.scl-rail__now.is-hidden { opacity: 0; pointer-events: none; }
/* Two compact lines, with room reserved for the month even on long titles. */
.scl-bubble {
  position: fixed; right: 70px; z-index: var(--scl-bar-z); transform: translateY(-50%);
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
  width: max-content; max-width: min(280px, calc(100vw - 84px)); box-sizing: border-box;
  padding: 8px 11px; border-radius: 11px; row-gap: 2px;
  font: 400 11.5px/15px system-ui, sans-serif; color: var(--scl-ink);
  background: var(--scl-bg);
  background: color-mix(in srgb, var(--scl-bg) 94%, var(--scl-ink) 6%);
  box-shadow: 0 3px 14px rgb(0 0 0 / 16%), 0 0 0 1px color-mix(in srgb, var(--scl-ink) 6%, transparent);
  pointer-events: none; opacity: 0; transition: opacity 110ms ease;
}
.scl-bubble.is-visible { opacity: 1; }
.scl-bubble > div { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.scl-bubble__title {
  grid-column: 1 / -1; font-size: 12.5px; line-height: 17px; font-weight: 600; letter-spacing: -0.01em;
}
.scl-bubble__artist { grid-column: 1; opacity: 0.72; }
.scl-bubble__meta {
  grid-column: 2; display: flex; align-items: center; gap: 4px; margin-left: 14px;
  font-size: 11px; font-weight: 500; opacity: 0.68;
}
.scl-bubble__meta::before {
  content: ""; width: 10px; height: 10px; flex: none; background: currentColor;
  mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'%3E%3Cpath d='M8 14 2.2 8.3C-1.5 4.5 3.7-1 8 3.7 12.3-1 17.5 4.5 13.8 8.3Z' fill='none' stroke='black' stroke-width='1.6' stroke-linejoin='round'/%3E%3C/svg%3E") center / contain no-repeat;
}
.scl-bubble__artist:empty + .scl-bubble__meta { grid-column: 1 / -1; margin-left: 0; }
.scl-bubble > div:empty { display: none; }

/* --- Sizes and shapes chosen in the settings ---------------------------- */
html[data-scl~="art-size"] ${ROW} .sound__artwork,
html[data-scl~="art-size"] ${ROW} .sound__artwork :is(.sound__coverArt, .image, .image > span) { width: var(--scl-art) !important; height: var(--scl-art) !important; }
html[data-scl~="wave-height"] ${ROW} :is(.sound__waveform, .sound__waveform .waveform) { height: var(--scl-wave) !important; }
html[data-scl~="wave-height"] ${ROW} .sound__waveform canvas { width: 100% !important; height: 100% !important; }
html[data-scl~="title-size"] ${ROW} .soundTitle__title,
html[data-scl~="title-size"] ${ROW} .soundTitle__title * { font-size: var(--scl-title) !important; line-height: 1.35 !important; }
html[data-scl~="row-gap"]:not([data-scl~="compact"]) ${ROW}:not(:last-child) { margin-bottom: var(--scl-gap) !important; }
html[data-scl~="row-gap"][data-scl~="compact"] ${ROW} { padding-top: calc(var(--scl-gap) / 2) !important; padding-bottom: calc(var(--scl-gap) / 2) !important; }
html[data-scl~="no-actions"] ${ROW} :is(.sc-button-repost, .sc-button-share, .sc-button-copylink):not(.sc-button-selected) { display: none !important; }
html[data-scl~="grid-columns"] .badgeList > ul { justify-content: flex-start; column-gap: 16px; }
html[data-scl~="grid-columns"] .badgeList .badgeList__item { width: calc((100% - (var(--scl-columns) - 1) * 16px) / var(--scl-columns) - .1px) !important; }
html[data-scl~="grid-gap"] .badgeList__item .playableTile { margin-bottom: var(--scl-grid-gap) !important; }
html[data-scl][data-scl][data-scl][data-scl][data-scl~="art-round"] :is(.sound__artwork, .playableTile__artwork, .playbackSoundBadge__avatar) :is(.image, .image > span, .playableTile__imageOverlay) {
  border-radius: var(--scl-round) !important; overflow: hidden;
}

/* --- Settings: a small model of the page ------------------------------- */
.scl-studio {
  --sclm-ink: var(--scl-ink, #333); --sclm-bg: var(--scl-bg, #fff); --sclm-lit: var(--scl-accent);
  --sclm-edge: color-mix(in srgb, var(--sclm-ink) 14%, transparent); --sclm-dim: color-mix(in srgb, var(--sclm-ink) 62%, transparent);
  --sclm-unlit: color-mix(in srgb, var(--sclm-ink) 30%, transparent); --sclm-text: color-mix(in srgb, var(--sclm-ink) 58%, transparent);
  --sclm-quiet: color-mix(in srgb, var(--sclm-ink) 24%, transparent); --sclm-faint: color-mix(in srgb, var(--sclm-ink) 9%, transparent);
  position: fixed; inset: 0; width: 100vw; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0;
  background: transparent; color: var(--sclm-ink); font: 13px/1.4 system-ui, sans-serif; overflow: hidden;
}
.scl-studio[open] { display: grid; place-items: center; }
.scl-studio::backdrop { background: rgba(0, 0, 0, .62); }
.scl-studio :is(button, input) { font: inherit; color: inherit; }
.scl-studio button { appearance: none; border: 0; margin: 0; padding: 0; background: none; cursor: pointer; }
.scl-studio :is(button, input, [tabindex]):focus-visible { outline: 1px solid var(--sclm-lit); outline-offset: 3px; }
.scl-studio__box {
  position: relative; display: flex; flex-direction: column; box-sizing: border-box; width: min(1480px, 96vw); height: min(920px, 94dvh); padding: 0;
  border: 1px solid var(--sclm-edge); border-radius: 12px; overflow: hidden;
  background: var(--sclm-bg); box-shadow: 0 24px 80px rgba(0, 0, 0, .4); animation: scl-rise 160ms ease;
}
@keyframes scl-rise { from { opacity: 0; transform: translateY(6px); } }
.scl-studio__top, .scl-studio__acts, .scl-studio__views { display: flex; align-items: center; }
.scl-studio__top { flex: none; justify-content: space-between; gap: 12px; padding: 0 20px; min-height: 58px; border-bottom: 1px solid var(--sclm-edge); }
.scl-studio__views { gap: clamp(14px, 2.1vw, 32px); align-self: stretch; }
.scl-studio__acts { gap: 16px; }
.scl-studio :is(.scl-studio__view, .scl-studio__action, .scl-studio__done) { display: inline-flex; align-items: center; justify-content: center; gap: 7px; min-height: 34px; color: var(--sclm-dim); white-space: nowrap; }
.scl-studio .scl-studio__view { height: 100%; border-bottom: 2px solid transparent; padding-top: 2px; }
.scl-studio .scl-studio__view[aria-pressed="true"] { color: var(--sclm-ink); border-color: var(--sclm-lit); }
.scl-studio .scl-studio__action:disabled { opacity: .5; cursor: default; }
.scl-studio .scl-studio__done { border: 1px solid var(--sclm-unlit); padding: 0 18px; color: var(--sclm-ink); }
.scl-studio .scl-studio__done:hover { border-color: var(--sclm-ink); }
.scl-studio :is(.scl-studio__view, .scl-studio__action):enabled:hover { color: var(--sclm-ink); }
.scl-studio .is-idle { visibility: hidden; }
.scl-studio__main { flex: 1; min-height: 0; display: flex; }
.scl-preview { flex: 1; display: flex; flex-direction: column; padding: 18px; min-width: 0; min-height: 0; }
.scl-caption { padding-top: 10px; font-size: 12px; color: var(--sclm-dim); }
.scl-caption:empty { display: none; }
.scl-g { display: inline-grid; } .scl-g svg { display: block; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.2; stroke-linecap: round; stroke-linejoin: round; }
.scl-g:is(.scl-g--play, .scl-g--next, .scl-g--previous) svg { fill: currentColor; } .scl-g--more svg { stroke-width: 2; }
.scl-studio__stage { position: relative; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.scl-studio__stage::after { content: ""; position: absolute; inset: 0; box-shadow: inset 0 0 0 1px var(--sclm-edge); pointer-events: none; }
.scl-studio .scl-studio__box:focus-visible { outline: none; }
/* The name of the part you point at, next to it. */
.scl-tag { position: absolute; z-index: 1; left: 0; top: 0; padding: 2px 7px; background: var(--sclm-ink); color: var(--sclm-bg); font-size: 12px; line-height: 16px; white-space: nowrap; pointer-events: none; opacity: 0; transition: opacity 100ms ease; }
.scl-tag.is-on { opacity: 1; }

/* Inspector. Search and the waveform target stay put while the settings scroll. */
.scl-panel { flex: none; display: flex; flex-direction: column; box-sizing: border-box; width: clamp(356px, 30vw, 410px); border-left: 1px solid var(--sclm-edge); min-height: 0; }
.scl-panel__pane { flex: 1; overflow: hidden auto; min-height: 0; overscroll-behavior: contain; scrollbar-width: thin; scrollbar-color: var(--sclm-unlit) transparent; padding: 0 17px 20px; scrollbar-gutter: stable; }
.scl-studio .scl-filtered { display: none !important; }
.scl-find, .scl-target { display: flex; align-items: center; margin: 16px 18px 10px; border: 1px solid var(--sclm-edge); color: var(--sclm-dim); }
.scl-target { margin-bottom: -4px; }
.scl-target .scl-pick__one { flex: 1; min-height: 34px; }
.scl-find { gap: 8px; padding: 0 9px; flex: none; }
.scl-find:focus-within, .scl-studio .scl-entry:focus-within { border-color: var(--sclm-dim); }
.scl-studio .scl-find .scl-find__input:focus-visible { outline: none; }
.scl-studio__view:focus-visible { outline-offset: -4px !important; }
.scl-studio .scl-find__input { flex: 1; min-width: 0; height: 36px; margin: 0; border: 0; padding: 0; background: transparent; color: var(--sclm-ink); outline: none; appearance: none; }
.scl-find__input::placeholder { color: var(--sclm-dim); opacity: 1; }
.scl-find__input::-webkit-search-cancel-button { display: none; }
.scl-studio .scl-find__clear { display: grid; place-items: center; height: 30px; width: 30px; margin-right: -6px; }
.scl-empty { margin: 12px 20px; color: var(--sclm-dim); }
.scl-folder { border-top: 1px solid var(--sclm-edge); }
.scl-panel__pane > .scl-folder:first-child { border-top: 0; }
.scl-studio .scl-folder__head { display: flex; align-items: center; gap: 7px; width: 100%; min-height: 44px; font-weight: 550; text-align: left; }
.scl-folder__head .scl-g { color: var(--sclm-dim); }
.scl-folder__head[aria-expanded="true"] .scl-g { transform: rotate(90deg); }
.scl-studio .scl-folder__head:disabled { cursor: default; }
.scl-folder__head:hover .scl-g { color: var(--sclm-ink); }
.scl-folder__body { padding: 0 2px 12px; }
.scl-sec { position: relative; padding: 0 3px; }
.scl-panel__pane > .scl-sec { padding-bottom: 10px; }
.scl-line { display: grid; grid-template-columns: 1fr auto; align-items: center; gap: 10px; min-height: 36px; cursor: pointer; }
.scl-line--slide { grid-template-columns: 86px minmax(46px, 1fr) 56px 24px; gap: 9px; cursor: default; }
.scl-line--slide > span:first-child { cursor: pointer; }
.scl-studio .scl-line__undo { display: grid; place-items: center; width: 28px; height: 30px; color: var(--sclm-dim); }
.scl-studio .scl-line__undo:hover { color: var(--sclm-ink); }
.scl-line__undo svg { width: 14px; height: 14px; }
.scl-entry { display: flex; align-items: center; gap: 2px; color: var(--sclm-dim); font-size: 11px; border: 1px solid var(--sclm-edge); padding: 0 5px; }
.scl-entry:hover { border-color: var(--sclm-unlit); }
.scl-studio .scl-entry .scl-value { appearance: textfield; -moz-appearance: textfield; text-align: right; cursor: text; padding: 0; box-shadow: none; height: 25px; width: 100%; min-width: 0; border: 0; font-variant-numeric: tabular-nums; font-size: 12px; }
.scl-value::-webkit-inner-spin-button, .scl-value::-webkit-outer-spin-button { -webkit-appearance: none; margin: 0; }
.scl-line.is-own .scl-entry, .scl-entry:focus-within { color: var(--sclm-ink); }
.scl-line input { appearance: none; -webkit-appearance: none; margin: 0; background: none; cursor: pointer; }
/* A switch and a slider are both a line with a dot on it. */
.scl-line input[type="checkbox"] { position: relative; width: 28px; height: 16px; }
.scl-line input[type="checkbox"]::before { content: ""; position: absolute; left: 0; right: 0; top: 7.5px; height: 1px; background: var(--sclm-unlit); transition: background-color 140ms ease; }
.scl-line input[type="checkbox"]::after { content: ""; position: absolute; left: 0; top: 3.5px; width: 9px; height: 9px; border-radius: 50%; box-sizing: border-box; border: 1px solid var(--sclm-dim); background: var(--sclm-bg); transition: transform 140ms ease, background-color 140ms ease, border-color 140ms ease; }
.scl-studio .scl-line input:focus-visible { outline: none; }
.scl-line input[type="checkbox"]:focus-visible::after { box-shadow: 0 0 0 4px var(--sclm-quiet); }
.scl-line input[type="range"]:focus-visible::-webkit-slider-thumb { box-shadow: 0 0 0 4px var(--sclm-quiet); }
.scl-line input[type="range"]:focus-visible::-moz-range-thumb { box-shadow: 0 0 0 4px var(--sclm-quiet); }
.scl-line input[type="checkbox"]:checked::before { background: var(--sclm-lit); }
.scl-line input[type="checkbox"]:checked::after { transform: translateX(19px); background: var(--sclm-lit); border-color: var(--sclm-lit); }
.scl-line input[type="range"] { width: 100%; min-width: 0; height: 28px; touch-action: none; }
.scl-line input[type="range"]:is(:hover, :active)::-webkit-slider-thumb { box-shadow: 0 0 0 5px var(--sclm-faint); }
.scl-line input[type="range"]:active::-webkit-slider-thumb { box-shadow: 0 0 0 5px var(--sclm-quiet); }
.scl-line input[type="range"]::-webkit-slider-runnable-track { height: 1px; background: linear-gradient(90deg, var(--sclm-lit) calc(var(--p) * 100%), var(--sclm-unlit) 0); }
.scl-line input[type="range"]::-moz-range-track { height: 1px; background: linear-gradient(90deg, var(--sclm-lit) calc(var(--p) * 100%), var(--sclm-unlit) 0); }
.scl-line input[type="range"]::-webkit-slider-thumb { -webkit-appearance: none; width: 13px; height: 13px; margin-top: -6px; border: 0; border-radius: 50%; background: var(--sclm-lit); }
.scl-line input[type="range"]::-moz-range-thumb { width: 13px; height: 13px; border: 0; border-radius: 50%; background: var(--sclm-lit); }
.scl-pick { display: flex; justify-content: space-between; gap: 12px; min-height: 36px; align-items: center; }
.scl-pick__all { display: flex; gap: 12px; flex-wrap: wrap; }
.scl-studio .scl-pick__one { padding: 5px 0; color: var(--sclm-dim); border-bottom: 1px solid transparent; }
.scl-studio .scl-pick__one:is(:hover, [aria-pressed="true"]) { color: var(--sclm-ink); }
.scl-studio .scl-pick__one[aria-pressed="true"] { border-color: var(--sclm-lit); }
.scl-note { margin: 0; padding-bottom: 6px; color: var(--sclm-dim); }

/* The section for the waveforms. */
.scl-wave { position: absolute; inset: 0; display: none; flex-direction: column; justify-content: space-evenly; box-sizing: border-box; padding: 10px 5cqw; background: var(--sclm-bg); container-type: size; }
.is-wave .scl-wave { display: flex; } .is-wave .sclm { visibility: hidden; }
.scl-studio .scl-wave__view { position: relative; flex: none; display: grid; gap: clamp(8px, 4cqh, 34px); width: 100%; text-align: left; opacity: .5; cursor: pointer; touch-action: none; transition: opacity 140ms ease; }
.scl-studio .scl-wave__view:is(:hover, :focus-visible) { opacity: .85; } .scl-studio .scl-wave__view[aria-pressed="true"] { opacity: 1; cursor: ew-resize; }
.scl-wave__part { display: grid; gap: 6px; } .scl-wave__name { display: flex; align-items: center; gap: 9px; color: var(--sclm-dim); }
.scl-wave__name::before { content: ""; width: 5px; height: 5px; border-radius: 50%; background: var(--sclm-ink); opacity: .4; }
[aria-pressed="true"] > .scl-wave__part > .scl-wave__name { color: var(--sclm-ink); } [aria-pressed="true"] > .scl-wave__part > .scl-wave__name::before { opacity: 1; background: var(--sclm-lit); }
.scl-wave__art { position: relative; }
.scl-wave__art--page { height: clamp(96px, 30cqh, 236px); } .scl-wave__art--row { height: 60px; }
/* The player's, a little larger than it is there. */
.scl-wave__hold { height: 60px; } .scl-wave__art--bar { width: calc(100% / 1.5); height: 38px; transform: scale(1.5); transform-origin: 0 0; }
.scl-wave__missing { margin: auto; color: var(--sclm-dim); } .scl-wave:has(> .scl-wave__missing:not([hidden])) > :not(.scl-wave__missing) { display: none; }
/* The middle, where every one of these sliders starts. */
.scl-panel__pane--look .scl-line--slide input[type="range"] { background: linear-gradient(var(--sclm-unlit), var(--sclm-unlit)) center / 1px 7px no-repeat; }
/* The ready-made looks, drawn small. */
.scl-looks { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 10px; padding: 6px 0 8px; }
.scl-studio .scl-look { display: grid; gap: 3px; text-align: left; color: var(--sclm-dim); transition: color 120ms ease; } .scl-studio .scl-look:is(:hover, :focus-visible, [aria-pressed="true"]) { color: var(--sclm-ink); }
.scl-look__art { width: 100%; max-width: 126px; aspect-ratio: 84 / 39; background: url(${LOOKS_ART}) 0 0 / 300% 300% no-repeat; opacity: .72; transition: opacity 140ms ease; }
.scl-look:is(:hover, :focus-visible) > .scl-look__art { opacity: .9; } .scl-look[aria-pressed="true"] > .scl-look__art { opacity: 1; }
.scl-studio .scl-more { width: 100%; text-align: left; } .scl-more .scl-g { opacity: .6; } .scl-studio .scl-more:hover .scl-g { opacity: 1; }
.scl-studio [hidden] { display: none !important; }
.scl-studio .scl-look[aria-pressed="true"] .scl-look__art { outline: 1px solid var(--sclm-dim); outline-offset: 2px; }
.scl-studio .scl-more { color: var(--sclm-dim); }
.scl-studio .scl-more:hover { color: var(--sclm-ink); }
.scl-studio__stage { container-type: size; }
.scl-wave { padding: 8px 5%; }
@container (max-height: 390px) {
  .scl-studio .scl-wave__view { gap: 4px; }
  .scl-wave__part { gap: 2px; }
  .scl-wave__art--page { height: clamp(32px, 25cqh, 90px); }
  .scl-wave__art--row { height: clamp(20px, 16cqh, 50px); }
  .scl-wave__hold { height: 38px; }
  .scl-wave__art--bar { width: 100%; transform: none; }
}
@media (max-width: 1000px) {
  .scl-studio__acts { gap: 10px; }
}
@media (max-width: 850px) and (min-height: 540px) {
  .scl-studio__main { flex-direction: column; }
  .scl-preview { flex: 0 0 38%; box-sizing: border-box; padding: 10px 14px; }
  .scl-panel { flex: 1; width: auto; border: 0; }
  .scl-find, .scl-target { margin-top: 8px; margin-bottom: 4px; }
}
@media (max-width: 730px) {
  .scl-studio__box { width: 100vw; height: 100dvh; border: 0; border-radius: 0; }
  .scl-studio__top { flex-direction: column-reverse; gap: 0; padding: 6px 14px 0; }
  .scl-studio__acts { align-self: stretch; }
  .scl-studio__views { height: 40px; justify-content: space-between; gap: 7px; }
  .scl-studio__acts .scl-reset { margin-left: auto; }
  .scl-studio .scl-studio__view { font-size: 12px; }
  .scl-panel__pane { padding-inline: 12px; }
  .scl-line--slide { grid-template-columns: 80px minmax(32px, 1fr) 53px 24px; gap: 6px; }
  .scl-pick, .scl-pick__all { gap: 8px; flex-wrap: wrap; }
}
@media (max-height: 539px) {
  .scl-preview { padding: 8px; }
  .scl-panel { width: min(340px, 100%); }
  .scl-find, .scl-target { margin: 4px 12px; }
  .scl-studio__top { min-height: 42px; }
}
@media (max-height: 539px) and (max-width: 570px) {
  .scl-studio__main { display: block; overflow-y: auto; overscroll-behavior: contain; }
  .scl-preview { height: 210px; }
  .scl-studio__stage { min-height: 200px; }
  .scl-panel { width: 100%; border: 0; }
  .scl-panel__pane { flex: none; overflow: visible; }
}

/* The model, drawn at full size and then shrunk to fit. */
.sclm {
  position: absolute; top: 0; left: 0; width: 1240px; height: 740px; overflow: hidden; transform-origin: 0 0; box-sizing: border-box;
  background: var(--sclm-bg); user-select: none; -webkit-user-select: none;
}
.sclm i { display: block; }
.sclm .scl-g svg { width: 18px; height: 18px; }
.sclm-bar { height: 8px; border-radius: 4px; background: var(--sclm-text); max-width: 100%; }
.sclm-bar--dim { background: var(--sclm-quiet); height: 7px; }
.sclm-bar--h1 { height: 20px; border-radius: 10px; }
.sclm-bar--title { height: calc(var(--sclm-title) * .72); border-radius: 99px; }
.sclm-dot { width: 14px; height: 14px; border-radius: 50%; background: var(--sclm-quiet); flex: none; }
.sclm-dot--big { width: 28px; height: 28px; }
.sclm-square { width: 30px; height: 30px; background: var(--sclm-quiet); flex: none; border-radius: calc(var(--sclm-round) * 1); }
.sclm-part { cursor: pointer; border-radius: 3px; outline: 1px solid transparent; outline-offset: 5px; transition: opacity 140ms ease, outline-color 100ms ease; }
.sclm-part.is-hot { outline-color: color-mix(in srgb, var(--sclm-ink) 60%, transparent); }
.sclm-part.is-open { outline-color: color-mix(in srgb, var(--sclm-ink) 32%, transparent); }
/* What can be clicked: a dot on the corner of one of each kind, and a faint outline. */
.sclm-part.is-spot:not(.sclm-row__back, .sclm-tile__back, .sclm-tools__back, .sclm-head__back, .sclm-rail, .sclm-player) { outline-color: color-mix(in srgb, var(--sclm-ink) 17%, transparent); }
.sclm-row__back { --dot-x: -4px; --dot-y: calc(50% - 4px); } :is(.sclm-head__back, .sclm-player) { --dot-x: 40px; --dot-y: calc(50% - 3px); } .sclm-tools__back { --dot-x: -4px; --dot-y: calc(50% - 4px); } .sclm-rail { --dot-x: 14px; --dot-y: -14px; } .sclm-scroll { --dot-x: 2px; --dot-y: 104px; } .sclm-tile__back { --dot-y: calc(100% + 1px); }
:is(.sclm-player__wave, .sclm-offer) { --dot-x: -9px; --dot-y: -9px; }
.scl-studio .sclm-part.is-spot.is-hot { outline-color: color-mix(in srgb, var(--sclm-ink) 60%, transparent); } .scl-studio .sclm-part.is-spot.is-open { outline-color: var(--sclm-lit); }
.is-spot:not(.sclm-row__back, .sclm-tile__back, .sclm-tools__back, .sclm-head__back, .sclm-rail, .sclm-scroll, .sclm-foot, .sclm-player) { position: relative; }
.is-spot::before { content: ""; position: absolute; z-index: 1; left: var(--dot-x, -9px); top: var(--dot-y, -9px); width: 7px; height: 7px; border-radius: 50%; background: color-mix(in srgb, var(--sclm-ink) 72%, var(--sclm-bg)); box-shadow: 0 0 0 4px var(--sclm-bg); transition: transform 140ms ease, background-color 140ms ease; }
.is-spot:is(.is-hot, .is-open)::before { background: var(--sclm-lit); transform: scale(1.5); }
/* Switched off: a faint outline remains, to switch it on again. */
.is-off { opacity: .42; outline: 1px dashed color-mix(in srgb, var(--sclm-ink) 50%, transparent); outline-offset: 0; }
.is-off:is(.is-hot, .is-open) { opacity: .8; }
:is(.sclm-faces, .sclm-mark, .sclm-offer, .sclm-field--more).is-off { display: none; }
.sclm-foot.is-off { opacity: 1; outline-color: color-mix(in srgb, var(--sclm-ink) 18%, transparent); } .sclm-foot.is-off > * { opacity: .35; }

.sclm-head { position: absolute; inset: 0 0 auto; height: 46px; display: flex; align-items: center; gap: 22px; padding: 0 62px; background: var(--sclm-bg); border-bottom: 1px solid var(--sclm-edge); }
.sclm-head > :not(.sclm-part) { pointer-events: none; position: relative; }
:is(.sclm-head__back, .sclm-tools__back, .sclm-row__back, .sclm-tile__back) { position: absolute; inset: 0; outline-offset: 0; }
.sclm-head__back { outline-offset: -2px; }
.sclm-logo { width: 40px; height: 16px; border-radius: 9px; background: var(--sclm-text); }
.sclm-search { flex: 1; max-width: 420px; height: 26px; margin: 0 auto; border-radius: 6px; background: var(--sclm-faint); }
.sclm-offer { position: relative; pointer-events: none; }
.sclm-offer .sclm-bar { background: var(--sclm-lit); opacity: .8; }

.sclm-page { display: none; position: absolute; inset: 46px 0 48px; padding: 0 98px 0 62px; }
.sclm-page.is-on { display: block; }
.sclm-tabs { display: flex; align-items: center; gap: 30px; height: 56px; font-size: 17px; }
.sclm-tab { color: var(--sclm-dim); } .sclm-tab.is-on { color: var(--sclm-ink); }
.sclm-tools { position: relative; display: flex; align-items: center; justify-content: space-between; height: 44px; margin-bottom: 12px; }
.sclm-tools__back { outline-offset: 0; inset: 0 -10px; }
.sclm-tools > :not(.sclm-part) { position: relative; }
.sclm-filter { display: flex; align-items: center; width: 250px; height: 30px; padding: 0 10px; box-sizing: border-box; pointer-events: none; border: 1px solid var(--sclm-edge); border-radius: 4px; color: var(--sclm-dim); }
.sclm--pinned .sclm-filter { border-radius: 15px; background: var(--sclm-faint); }
.sclm--pinned .sclm-tools__back { box-shadow: 0 1px var(--sclm-edge); border-radius: 0; }
.sclm-switch { display: flex; gap: 4px; }
.sclm .sclm-switch__one { display: grid; place-items: center; width: 32px; height: 28px; color: var(--sclm-dim); opacity: .6; }
.sclm .sclm-switch__one:is(:hover, .is-on) { opacity: 1; color: var(--sclm-ink); }

.sclm-row { position: relative; display: flex; gap: 16px; margin: 0 -10px var(--sclm-gap); padding: 8px 10px; }
.sclm--compact .sclm-row { margin-bottom: 0; padding-block: calc(var(--sclm-gap) / 2); }
.sclm-row > :not(.sclm-row__back, .sclm-mark) { position: relative; }
.sclm--glow .sclm-row:hover .sclm-row__back, .sclm--glow .sclm-tile__back { border-radius: 10px; }
.sclm--glow .sclm-row:hover .sclm-row__back { background: color-mix(in srgb, var(--sclm-ink) 5%, transparent); }
.sclm-mark { position: absolute; left: -4px; top: 0; bottom: 0; width: 12px; outline-offset: 0; }
.sclm-mark__line { position: absolute; left: 4px; top: 0; bottom: 0; width: 3px; background: var(--sclm-lit); }
.sclm-art { flex: none; align-self: flex-start; width: var(--sclm-art); height: var(--sclm-art); border-radius: var(--sclm-round); }
.sclm-art__in { width: 100%; height: 100%; border-radius: inherit; background: linear-gradient(var(--tone), color-mix(in srgb, var(--sclm-ink) 34%, var(--sclm-bg)), color-mix(in srgb, var(--sclm-ink) 10%, var(--sclm-bg))); }
.sclm-row__body { flex: 1; min-width: 0; pointer-events: none; } .sclm-row__body .sclm-part { pointer-events: auto; }
.sclm-row__head { display: flex; align-items: center; gap: 12px; min-height: 42px; margin-bottom: 12px; }
.sclm--compact .sclm-row__head { margin-bottom: 4px; min-height: 36px; }
.sclm-play { display: grid; place-items: center; width: 38px; height: 38px; flex: none; border-radius: 50%; background: var(--sclm-lit); color: var(--sclm-bg); }
.sclm-play--big { width: 54px; height: 54px; }
.sclm-title { display: grid; gap: 7px; }
.sclm-wave { position: relative; height: var(--sclm-wave); }
.sclm-wave__art { height: 100%; } .sclm-wave__art svg { display: block; width: 100%; height: 100%; }
.sclm-wave--big { height: 170px; }
.sclm-faces { position: absolute; inset: auto 0 0; height: 16px; } .sclm-faces i { position: absolute; bottom: 0; width: 13px; height: 13px; border-radius: 50%; background: color-mix(in srgb, var(--sclm-ink) 22%, var(--sclm-bg)); }
.sclm-field { display: flex; align-items: center; gap: 9px; height: 26px; margin-top: 10px; padding: 0 6px; border: 1px solid var(--sclm-edge); border-radius: 4px; }
.sclm-row .sclm-field.is-off { position: absolute; right: 0; bottom: 0; width: 230px; border-color: transparent; }
.sclm-row__foot { display: flex; align-items: center; gap: 16px; height: 32px; margin-top: 12px; color: var(--sclm-dim); }
.sclm--compact .sclm-row__foot { margin-top: 6px; }
.sclm-chip { display: inline-grid; } .sclm-actions { display: flex; gap: 16px; outline-offset: 4px; }
.sclm--quiet .sclm-actions { opacity: .34; } .sclm--quiet .sclm-row:hover .sclm-actions { opacity: 1; }
.sclm--fewer .sclm-actions { opacity: .2; outline: 1px dashed currentColor; }
.sclm--fewer .sclm-actions:is(.is-hot, .is-open) { opacity: .7; }

.sclm-tiles { display: grid; grid-template-columns: repeat(var(--sclm-columns), 1fr); gap: var(--sclm-tiles-gap) 16px; padding-top: 4px; }
.sclm-tile { position: relative; min-width: 0; }
.sclm-tile > .sclm-bar { position: relative; pointer-events: none; margin-top: 8px; }
.sclm-tile > .sclm-art { position: relative; width: auto; height: auto; aspect-ratio: 1; }
.sclm-tile .sclm-mark { display: none; }
.sclm-tile__back { outline-offset: 4px; }

.sclm-hero { display: flex; gap: 36px; margin-top: 26px; padding: 24px; background: var(--sclm-faint); border-radius: 12px; }
.sclm-hero__main { flex: 1; min-width: 0; display: flex; flex-direction: column; justify-content: space-between; }
.sclm-hero__head, .sclm-hero__foot { display: flex; align-items: center; gap: 18px; }
.sclm-hero__head > div { display: grid; gap: 12px; }
.sclm-hero__foot { color: var(--sclm-dim); } .sclm-hero__foot .sclm-field { flex: 1; margin: 0; height: 32px; border-radius: 16px; padding: 0 12px; }
.sclm-art--song { width: 316px; height: 316px; }
.sclm-columns { display: flex; gap: 60px; padding: 30px 24px; }
.sclm-comments { flex: 1; display: grid; gap: 22px; align-content: start; } .sclm-side { width: 316px; margin-left: auto; display: grid; gap: 18px; align-content: start; }
.sclm-comment { display: flex; gap: 14px; align-items: center; } .sclm-comment > div { display: grid; gap: 9px; }
.sclm-square { width: 34px; height: 34px; }

.sclm-rail { position: absolute; top: 78px; bottom: 76px; right: 40px; width: 34px; }
.sclm-rail__line { position: absolute; left: 17px; top: 0; bottom: 0; width: 1px; background: var(--sclm-quiet); }
.sclm-rail__year { position: absolute; left: 12px; width: 11px; height: 1px; background: var(--sclm-text); }
.sclm-rail__now { position: absolute; left: 12px; top: 40%; width: 11px; height: 11px; border-radius: 50%; background: var(--sclm-lit); }
.sclm-scroll { position: absolute; top: 48px; bottom: 50px; right: 4px; width: 12px; }
.sclm-scroll i { width: 6px; height: 96px; margin: 6px 3px; border-radius: 3px; background: var(--sclm-quiet); }
.sclm--song .sclm-rail { display: none; }
.sclm--song .sclm-foot { display: none; }
.sclm-foot { position: absolute; right: 98px; bottom: 58px; display: flex; gap: 16px; padding: 9px 12px; background: var(--sclm-bg); outline-offset: 0; }
.sclm-player { position: absolute; inset: auto 0 0; height: 48px; display: flex; align-items: center; gap: 20px; padding: 0 62px; background: var(--sclm-bg); border-top: 1px solid var(--sclm-edge); outline-offset: -3px; border-radius: 0; }
.sclm-player > div:not(.sclm-player__wave) { display: grid; gap: 7px; }
.sclm-player__wave { flex: 1; } .sclm-player__wave .sclm-wave__art { height: 28px; }

@media (prefers-reduced-motion: reduce) {
  .scl-found { animation: none; outline: 2px solid var(--scl-accent); }
  .scl-rail, .scl-rail *, .scl-bubble, .scl-studio * { transition: none !important; }
  .scl-studio__box { animation: none; }
  html[data-scl~="modern"] ${ROW}, html[data-scl~="quiet-actions"] ${ROW} * { transition: none !important; }
  ${HK} :is(.sc-button-play,.sc-button-pause,.playControls__play) { transition: none !important; }
}
/* Giedi Prime, pared down. Black, one typeface, two greys and white. No boxes,
   rings or rules on the page: the only ornament is a vein, and it always means
   something (the length of the list, the playing song).
   The light theme, cover art and hit areas are left alone. */
@media (forced-colors: none) {
  ${HK} {
    --hk-white: #d6d6d2;
    --hk-grey: #9c9d9a;
    --hk-dim: #80817d;
    --hk-edge: rgba(226,228,222,.15); /* Only around things that float over the page. */
    /* SoundCloud's own face first, so restyled and untouched text match. */
    --hk-type: "Söhne", "Helvetica Neue", "Helvetica", Arial, sans-serif;
    --scl-bg: #000 !important;
    --scl-ink: var(--hk-white) !important;
    --scl-accent: var(--hk-white);
    --hk-strand: url("${strand}");
    --hk-faint: url("${faint}");
    --hk-knot: url("${knot}");
    scrollbar-color: #6c6d69 #000;
  }
  /* SoundCloud's dark theme reads its colors from these. Setting them here
     reaches menus, dialogs, tags and pages this script never names. They hang
     on the site's own dark class, so they let go the moment it turns light
     (and the light/dark check above keeps seeing the site's real colors). */
  ${HK} body.theme-dark, ${HK} body.theme-dark :is(.theme-dark,.theme-light) {
    --surface-color: #000; --surface-rgb: 0,0,0;
    --background-surface-color: #000; --background-highlight-color: #161615;
    --highlight-color: #232322; --highlight-rgb: 35,35,34;
    --primary-color: #d6d6d2; --primary-rgb: 214,214,210;
    --secondary-color: #9c9d9a; --secondary-rgb: 156,157,154;
    --font-primary-color: #d6d6d2; --font-secondary-color: #9c9d9a;
    --special-color: #d6d6d2; --special-rgb: 214,214,210; --font-special-color: #d6d6d2;
    --imageBorder-color: rgba(226,228,222,.12);
    --overlay-default-color: rgba(0,0,0,.76);
    --link-color: #9c9d9a; --link-rgb: 156,157,154; --font-link-color: #9c9d9a;
    --link-primary-color: #d6d6d2; --link-primary-hover-color: #fff; --link-primary-active-color: #9c9d9a;
    --link-secondary-color: #9c9d9a; --link-secondary-hover-color: #d6d6d2; --link-secondary-active-color: #d6d6d2;
    --link-standard-color: #9c9d9a; --link-standard-hover-color: #fff; --link-standard-active-color: #d6d6d2;
    --link-standard-text-decoration: none; --link-standard-hover-text-decoration: none;
    --button-primary-background-color: #000; --button-primary-active-background-color: #000;
    --button-primary-font-color: #d6d6d2; --button-primary-active-font-color: #d6d6d2; --button-primary-hover-font-color: #eee;
    /* Off is grey, pointed at is white, on is white. */
    --button-secondary-background-color: #000; --button-secondary-active-background-color: #000;
    --button-secondary-disabled-background-color: #000; --button-secondary-selected-background-color: #000;
    --button-secondary-selected-active-background-color: #000;
    --button-secondary-font-color: #9c9d9a; --button-secondary-hover-font-color: #d6d6d2; --button-secondary-active-font-color: #fff;
    --button-secondary-selected-font-color: #d6d6d2; --button-secondary-selected-hover-font-color: #fff; --button-secondary-selected-active-font-color: #fff;
    --button-tertiary-background-color: #000; --button-tertiary-active-background-color: #000; --button-tertiary-selected-background-color: #000;
    --button-tertiary-font-color: #9c9d9a; --button-tertiary-hover-font-color: #d6d6d2; --button-tertiary-active-font-color: #fff;
    --button-tertiary-selected-font-color: #d6d6d2; --button-tertiary-selected-hover-font-color: #fff; --button-tertiary-selected-active-font-color: #fff;
    --button-focused-box-shadow: inset 0 0 0 1px #d6d6d2;
    --link-primary-focus-box-shadow: 0 0 0 1px #d6d6d2; --link-secondary-focus-box-shadow: 0 0 0 1px #d6d6d2; --link-standard-focus-box-shadow: 0 0 0 1px #d6d6d2;
    --input-default-background-color: #000; --input-default-border-color: rgba(226,228,222,.3);
    --input-focused-background-color: #000; --input-focused-border-color: #d6d6d2; --input-default-font-color: #d6d6d2; --input-focused-font-color: #d6d6d2;
    --input-placeholder-background-color: #000; --input-placeholder-border-color: rgba(226,228,222,.3); --input-placeholder-font-color: #9c9d9a;
    --input-invalid-background-color: #000;
    /* SoundCloud's own sizes, in the regular weight. */
    --typography-display1-font: 400 4.2857rem/2.5714rem "Söhne", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; --typography-display1-font-weight: 400;
    --typography-display2-font: 400 2.857rem/2.5714rem "Söhne", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; --typography-display2-font-weight: 400;
    --typography-display3-font: 400 2.2857rem/2.5714rem "Söhne", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; --typography-display3-font-weight: 400;
    --typography-heading1-font: 400 2rem/2.5714rem "Söhne", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; --typography-heading1-font-weight: 400;
    --typography-heading2-font: 400 1.5714rem/2rem "Söhne", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; --typography-heading2-font-weight: 400;
    --typography-heading3-font: 400 1.2143rem/1.7143rem "Söhne", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; --typography-heading3-font-weight: 400;
    --typography-heading4-font: 400 1rem/1.42857rem "Söhne", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; --typography-heading4-font-weight: 400;
    --typography-heading5-font: 400 .85714rem/1.142857rem "Söhne", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif; --typography-heading5-font-weight: 400;
    --tag-body-border-radius: 2px; --tag-default-background-color: #000; --tag-default-font-color: #9c9d9a; --tag-default-font-hover-color: #d6d6d2;
    --tag-selected-background-color: #d6d6d2; --tag-selected-font-color: #000; --tag-focused-box-shadow: inset 0 0 0 1px #d6d6d2;
    --checkbox-checked-background-color: #6c6d69; --checkbox-checked-border-color: #d6d6d2;
    --toggle-on-body-color: #d6d6d2; --toggle-on-body-hover-color: #fff; --toggle-on-handle-color: #000; --toggle-on-handle-hover-color: #000;
    --toggle-off-body-color: #6c6d69; --toggle-off-body-hover-color: #9c9d9a; --toggle-off-handle-color: #000; --toggle-off-handle-hover-color: #000;
    --toggle-focused-box-shadow: 0 0 0 2px #000, 0 0 0 3px #d6d6d2;
  }
  /* No underlines. Links in running text are grey and turn white instead. */
  ${HK} :is(a,a:hover,a:focus,a *) { text-decoration: none !important; }
  ${HK}::selection { background: var(--hk-white); color: #000; }
  ${HK} body {
    /* Leave the computed background-color available to the site theme detector. */
    background-image: linear-gradient(#000,#000) !important;
    accent-color: var(--hk-white);
  }
  ${HK} :is(.l-collection,.collection__likesSection,.l-collection .l-main) { background-color: #000 !important; }

  /* --- Header and tabs. Underline the active page. --- */
  ${HK} header.header { background: #000 !important; box-shadow: none !important; border-bottom-color: transparent !important; }
  ${HK} .header :is(.header__navMenu,.header__navMenuItem,.header__userNav,.header__inner) { background-color: transparent !important; }
  ${HK} .header .header__navMenu > li > a.selected,
  ${HK} .g-tabs-link.active {
    background: linear-gradient(currentColor,currentColor) center bottom 1px / 14px 1px no-repeat;
    border-bottom-color: transparent !important; color: var(--hk-white) !important;
  }
  ${HK} .header :is(.header__navMenu a,.header__uploadButton,.header__navMenuItem > a,a[href="/upload"]),
  ${HK} :is(.collection__nav,.collectionNav,.g-tabs) a.g-tabs-link {
    font-family: var(--hk-type) !important; font-size: 13px !important; font-weight: 400 !important;
  }

  /* --- Search and filter: words on black, a line only while you type --- */
  ${HK} .header :is(.headerSearch__input,input[type="search"],input[name="q"]),
  ${HK} .collection__likesSection .collectionSection__filters .textfield__input {
    background-color: #000 !important; color: var(--hk-white) !important;
    border-color: transparent !important; border-radius: 0 !important; box-shadow: none !important;
    font-family: var(--hk-type) !important; font-size: 13px !important; font-weight: 400 !important;
  }
  ${HK} .header .headerSearch__input::placeholder,
  ${HK} .collection__likesSection .textfield__input::placeholder { color: var(--hk-dim); }
  ${HK} .header .headerSearch__input:focus,
  ${HK} .collection__likesSection .collectionSection__filters .textfield__input:focus {
    box-shadow: inset 0 -1px var(--hk-grey) !important;
  }

  ${HK} .collection__likesSection .collectionSection__top { background-color: #000 !important; }
  ${HK}[data-scl~="list-bar"] .collection__likesSection .collectionSection__top { box-shadow: -12px 0 #000, 12px 0 #000; }
  ${HK} .collection__likesSection :is(.scl-sort,.listDisplayToggle__options) { background: transparent !important; }
  ${HK} .collection__likesSection .scl-sort { color: var(--hk-grey); }
  ${HK} .collection__likesSection .scl-sort:is(:hover,:focus-within) { color: var(--hk-white); }
  ${HK} .scl-sort select { font: 400 13px/1 var(--hk-type); }
  ${HK} .scl-sort button::before { content: none; }
  ${HK} .collection__likesSection .scl-sort :is(select,button),
  ${HK} .collection__likesSection .listDisplayToggle__options button { background-color: transparent !important; }
  ${HK} .collection__likesSection .listDisplayToggle__options button { opacity: .45; }
  ${HK} .collection__likesSection .listDisplayToggle__options button:hover { opacity: .8; }
  ${HK} .collection__likesSection .listDisplayToggle__options button.scl-on {
    color: var(--hk-white) !important; background-color: #000 !important; opacity: 1; filter: grayscale(1);
  }
  ${HK} .collection__likesSection .listDisplayToggle__options button.scl-on svg { color: var(--hk-white) !important; }

  /* --- Songs. Titles white, artists grey, everything else dimmer. --- */
  ${HK} :is(.playableTile__artwork,.sound__artwork,.playbackSoundBadge__avatar),
  ${HK} :is(.playableTile__artwork,.sound__artwork,.playbackSoundBadge__avatar) :is(.image,.image > span,.playableTile__imageOverlay,img),
  ${HK} .soundList__item { border-radius: 0 !important; }
  /* A cover that is still on its way: a dark patch instead of a bright one. */
  ${HK} :is(.playableTile__artwork,.sound__artwork) .sc-artwork { background-image: linear-gradient(135deg,#1c1c1b,#0d0d0c); }
  ${HK} .soundList__item:hover { background-color: transparent; }
  ${HK} :is(.playableTile__mainHeading,.playableTile__subHeading,.soundTitle__title,.soundTitle__username,
    .playbackSoundBadge__titleLink,.playbackSoundBadge__lightLink),
  ${HK} :is(.playableTile__mainHeading,.playableTile__subHeading) a {
    font-family: var(--hk-type) !important; font-weight: 400 !important; color: var(--hk-white) !important;
  }
  ${HK} :is(.playableTile__subHeading,.playableTile__subHeading a,.soundTitle__username,.playbackSoundBadge__lightLink) {
    color: var(--hk-grey) !important;
  }
  ${HK} .soundList__item :is(.soundTitle__uploadTime,.soundTitle__uploadTime *,.releaseDateCompact,.sc-ministats) { color: var(--hk-dim); }
  ${HK} .sc-tag:not(:focus-visible) { background-color: transparent; padding-left: 0; padding-right: 0; color: var(--hk-dim); }
  ${HK} .sc-tag:hover { color: var(--hk-white); }
  /* The first canvas holds the bars, white to come and orange once played.
     This makes played bright and the rest faint. The other canvases (comment
     pictures, the time) only lose their color. */
  ${HK} :is(.sound__waveform,.fullHero__waveform) canvas { filter: grayscale(1); }
  ${HK} :is(.sound__waveform,.fullHero__waveform) .waveform__scene > canvas:first-child { filter: grayscale(1) invert(.75) brightness(1.85); }

  /* Bars are 2px wide and 3px apart: showing 1px of each leaves threads. */
  ${HK} :is(.sound__waveform,.fullHero__waveform) .waveform__scene > canvas:first-child {
    -webkit-mask: repeating-linear-gradient(90deg,#000 0 1px,transparent 1px 3px); mask: repeating-linear-gradient(90deg,#000 0 1px,transparent 1px 3px);
  }

  /* The playing song: a faint vein under it. The ring and the waveform already say it. */
  ${HK}[data-scl~="highlight-playing"] .soundList__item.scl-playing {
    box-shadow: none; background: var(--hk-faint) left bottom / 100% 14px no-repeat;
  }
  ${HK}[data-scl~="highlight-playing"] .badgeList__item.scl-playing .playableTile__artwork {
    outline: 0; position: relative; overflow: visible;
  }
  ${HK}[data-scl~="highlight-playing"] .badgeList__item.scl-playing .playableTile__artwork::after {
    content: ""; position: absolute; left: 0; right: 0; top: calc(100% - 1px); height: 10px; pointer-events: none;
    background: var(--hk-knot) center / 100% 100% no-repeat;
  }
  ${HK} :is(.queueItemView.m-active,.trackItem.active,.compactTrackListItem.active) {
    background: var(--hk-strand) left bottom / 100% 10px no-repeat;
  }

  /* --- Play buttons. Just the sign; a fine ring while the song plays. On cover
     art they keep a black disc so they can be seen. --- */
  ${HK} :is(.sc-button-play,.sc-button-pause,.playControls .playControls__play) {
    --hk-ring: 0 0 0 1px;
    background-color: #000 !important; border-radius: 50% !important;
    box-shadow: var(--hk-ring) transparent !important; transition: box-shadow 160ms ease;
  }
  ${HK} :is(.sc-button-play,.sc-button-pause,.playControls .playControls__play) svg { color: var(--hk-white) !important; }
  ${HK} :is(.sc-button-play,.sc-button-pause,.playControls .playControls__play):is(:hover,:focus-visible) {
    outline: 0 !important; box-shadow: var(--hk-ring) var(--hk-grey) !important;
  }
  ${HK} :is(.sc-button-pause,.playControls .playControls__play.playing) { box-shadow: var(--hk-ring) var(--hk-white) !important; }
  /* Song rows cut off whatever sticks out of them, so there the ring goes inside the button. */
  ${HK} :is(.sc-button-play,.sc-button-pause):not(.playControls *) { --hk-ring: inset 0 0 0 1px; }

  /* --- Other buttons. Selected controls have an underline or a filled heart. --- */
  ${HK} :is(.sc-button-secondary,.sc-button-tertiary):not(:focus-visible) { box-shadow: none; }
  ${HK} .playControls :is(button,[role="button"]):not(.playControls__play,.playControl,.sc-button-play),
  ${HK} .soundActions .sc-button:not(.sc-button-play),
    background-color: transparent !important; border-color: transparent !important; box-shadow: none !important;
  }
  ${HK} .playControls :is(button,[role="button"]):focus-visible { outline: 1px solid var(--hk-white) !important; outline-offset: 1px; }
  ${HK} .playControls .skipControl { color: var(--hk-white); }
  ${HK} .playControls :is(.shuffleControl.m-shuffling,.repeatControl.m-all,.repeatControl.m-one,.playbackSoundBadge__follow.sc-button-selected),
  ${HK} .soundActions .sc-button.sc-button-selected:not(.sc-button-like),
  ${HK} .playControls .m-queueVisible .playbackSoundBadge__showQueue {
    color: var(--hk-white) !important;
    box-shadow: inset 0 -1px var(--hk-grey) !important;
  }
  ${HK} .playbackSoundBadge:not(.m-queueVisible) .playbackSoundBadge__queueIcon { fill: var(--hk-grey); }
  ${HK} :is(.sc-button-like,.playbackSoundBadge__like).sc-button-selected { color: var(--hk-white) !important; }
  ${HK} :is(.sc-button-like,.playbackSoundBadge__like):not(.sc-button-selected) svg path {
    fill: transparent; stroke: currentColor; stroke-width: 1.1;
  }

  /* --- Player: no edge, only the line of the song --- */
  ${HK} .playControls, ${HK} .playControls :is(.playControls__inner,.playControls__bg,.playControls__wrapper) {
    background-color: #000 !important; border-top-color: transparent !important; box-shadow: none !important;
  }
  ${HK} .playControls :is([title*="Playback Speed" i],[aria-label*="Playback Speed" i]) {
    background: #000 !important; color: var(--hk-grey) !important; filter: grayscale(1);
  }
  ${HK} .playControls .playbackTimeline__progressBackground { height: 1px; }
  ${HK} .playControls .playbackTimeline__progressBar { height: 1px; background-color: var(--hk-white) !important; }
  ${HK} .playControls .volume__sliderProgress { background-color: var(--hk-white) !important; }
  ${HK} .playControls :is(.playbackTimeline__timePassed,.playbackTimeline__duration) {
    font-family: var(--hk-type) !important; font-weight: 400 !important; font-variant-numeric: tabular-nums;
    color: var(--hk-dim) !important;
  }
  ${HK} .playControls .playbackTimeline__timePassed, ${HK} .playControls .playbackTimeline__timePassed span { color: var(--hk-white) !important; }
  ${HK} .playControls .sc-bottom-waveform-time { background: #000; color: var(--hk-white); border-radius: 0; }
  ${HK} .sc-wf-indicator { --sc-wf-disc: #000 !important; --sc-wf-accent: var(--hk-white) !important; }

  /* Everything on one line and one rhythm: 16px between neighbors, 28px between
     groups, and the first and last icons flush with the page's own edges.
     Small icons all sit in 28px cells, so their marks line up as well. */
  ${HK} .playControls .playControls__prev { margin: 0 0 0 -4px !important; }
  ${HK} .playControls .playControls__play { margin: 0 12px !important; }
  ${HK} .playControls .playControls__next { margin: 0 18px 0 0 !important; }
  ${HK} .playControls :is(.playControls__shuffle,.playControls__repeat) { display: flex; align-items: center; }
  ${HK} .playControls :is(.shuffleControl,.repeatControl,.playbackSoundBadge__like,.playbackSoundBadge__follow,.playbackSoundBadge__showQueue):is(button,a) {
    display: flex; align-items: center; justify-content: center; flex: none;
    width: 28px; min-width: 0; height: 28px; padding: 0 !important; margin: 0 !important;
  }
  ${HK} .playControls .playControls__shuffle { margin-right: 4px; }
  ${HK} .playControls .playControls__timeline { margin: 0 22px !important; }
  ${HK} .playControls .playbackTimeline__progressWrapper { margin: 0 14px !important; }
  ${HK} .playControls .volume__button.volume__speakerIcon { width: 28px; padding: 16px 6px; }
  ${HK} .playControls .volume__sliderWrapper { left: -7px; }
  ${HK} .playControls .playControls__soundBadge { margin: 0 -6px 0 22px !important; }
  ${HK} .playControls .playbackSoundBadge__titleContextContainer { margin-right: 22px !important; }
  ${HK} .playControls .playbackSoundBadge__actions { align-items: center; gap: 4px; }

  /* --- Fast-scroll rail: a plain hairline, with a short mark for each month
     and a longer one where each year starts. --- */
  ${HK} .scl-rail__track { width: 1px; border-radius: 0; background: #e1e1db38; }
  ${HK} .scl-rail__tick { background: #e1e1db8c; }
  ${HK} .scl-rail__tick.is-year { visibility: hidden; } /* The mark on the year's label stands in for it. */
  ${HK} .scl-rail__label { color: var(--hk-grey); }
  ${HK} .scl-rail__label:hover { color: var(--hk-white); }
  ${HK} .scl-rail__label::after { /* On the label, so crowded years never lose theirs. */
    content: ""; position: absolute; left: calc(100% + 6px); top: 50%; width: 11px; height: 1px;
    background: var(--hk-grey); pointer-events: none;
  }
  ${HK} .scl-rail__thumb { background: var(--hk-grey); }
  ${HK} .scl-rail:focus-visible .scl-rail__thumb { outline: 1px solid var(--hk-grey); outline-offset: 4px; }
  ${HK} :is(.scl-rail__label,.scl-rail__month,.scl-bubble) { font-family: var(--hk-type); }
  ${HK} .scl-bubble__title { font-weight: 400; }

  /* --- The other pages --- */
  ${HK} :is(.fullHero,.userInfoBar) { background: transparent !important; }
  ${HK} .searchTitle { background: #000 !important; }

  /* --- Songs with a picture behind them. The picture sinks into black under
     the title, the waveform and the buttons, so that these can stay as thin as
     everywhere else. SoundCloud lifts this shade by itself while the song plays
     and the mouse is elsewhere. --- */
  ${HK} .visualSound .visuals::after { background: ${SHADE('112px', '200px')} !important; }
  ${HK} .visualSound .visuals__container { -webkit-mask: linear-gradient(#000 calc(100% - 56px),transparent); mask: linear-gradient(#000 calc(100% - 56px),transparent); }
  /* The buttons begin 12px higher than the picture ends: they are not solid here, so make room. */
  ${HK} .visualSound .visuals.playing.streamContext { height: 386px; }
  ${HK} .visualSound :is(.soundTitle__title,.soundTitle__username,.soundTitle__uploadTime) { background: transparent !important; }
  ${HK} .visualSound :is(.soundTitle__title,.soundTitle__username) { padding-left: 0 !important; }
  ${HK} .visualSound .soundTitle__uploadTime { padding-right: 0 !important; }
  ${HK} .visualSound :is(.soundTitle__uploadTime,.soundTitle__uploadTime *,.sc-tag) { color: var(--hk-grey) !important; }
  ${HK} body :is(.sc-button,h1,h2,h3,h4) { font-weight: 400 !important; }
  ${HK} .sc-button:not(.sc-button-play,.sc-button-pause,.playControls__play) { border-radius: 2px !important; }
  ${HK} .image:not(.image__rounded):not(:has(> .image__rounded)),
  ${HK} .image > span:not(.image__rounded) { border-radius: 0 !important; }
  ${HK} [class*="sc-border-light"], ${HK} .l-footer { border-color: transparent !important; }
  /* Songs and playlists: no colored panel, no boxes behind the title. */
  ${HK} .backgroundGradient { display: none !important; }
  ${HK} .fullHero :is(.soundTitle__title,.soundTitle__username) { padding-left: 0 !important; }
  ${HK} .genericTrackCount :is(.genericTrackCount__title,.genericTrackCount__subtitle,.genericTrackCount__duration) { text-transform: none !important; }
  /* Artists: the banner keeps its colors, dimmed, and melts into the page. */
  ${HK} .profileHeaderBackground { background-color: transparent !important; }
  ${HK} .profileHeaderBackground__visual {
    background-color: transparent !important; filter: brightness(.62);
    -webkit-mask: linear-gradient(90deg,rgb(0 0 0 / .4),#000 62%), linear-gradient(#000 45%,transparent); -webkit-mask-composite: source-in;
    mask: linear-gradient(90deg,rgb(0 0 0 / .4),#000 62%), linear-gradient(#000 45%,transparent); mask-composite: intersect;
  }
  ${HK} :is(.profileHeaderInfo__userName,.profileHeaderInfo__additional) { background: transparent !important; padding-left: 0 !important; }
  ${HK} .creatorBadge .sc-status-label { background: transparent !important; padding-left: 0 !important; }
  ${HK} .creatorBadge__label { font-weight: 400 !important; font-size: 12px !important; text-transform: none !important; color: var(--hk-grey) !important; }
  ${HK} .profileTabs a { font-family: var(--hk-type) !important; font-size: 13px !important; font-weight: 400 !important; }
  ${HK} .profileTabs a.active {
    background: linear-gradient(currentColor,currentColor) center bottom 4px / 14px 1px no-repeat;
    border-bottom-color: transparent !important; color: var(--hk-white) !important;
  }
  /* Search: mark the selected result type. */
  ${HK} .searchOptions__navigationItem { background-color: transparent !important; }
  ${HK} .searchOptions__navigationItem :is(a,a *) { color: var(--hk-grey) !important; }
  ${HK} .searchOptions__navigationItem:is(:hover,.active) :is(a,a *) { color: var(--hk-white) !important; }
  ${HK} .searchOptions__navigationItem.active { box-shadow: inset 1px 0 var(--hk-grey); }
  /* Side columns, comments, and the filter boxes on the other library pages. */
  ${HK} :is(.sidebarHeader,.sidebarHeader__title,.sidebarHeader__title *) { text-transform: none !important; font-size: 13px !important; font-weight: 400 !important; }
  ${HK} .commentForm__submitButton, ${HK} .listenLogin { background-color: transparent !important; }
  ${HK} :is(.commentForm__input,.commentForm__inputFieldWrapper input) {
    border-color: transparent transparent rgba(226,228,222,.22) !important; border-radius: 0 !important; padding-left: 2px !important;
  }
  ${HK} .collectionSection__filters .textfield__input {
    background-color: #000 !important; color: var(--hk-white) !important; border-color: transparent transparent rgba(226,228,222,.22) !important;
    border-radius: 0 !important; font-weight: 400 !important;
  }

  /* --- Things that float over the page keep one hairline --- */
  ${HK} :is(.scl-bubble,.playControls .queue,.dropdownMenu,.modal__modal,.gritter-item-wrapper,.dialog:not(.dialog-tooltip)) {
    color: var(--hk-white); background-color: #000 !important; border-radius: 0 !important;
    border-color: transparent; box-shadow: 0 0 0 1px var(--hk-edge);
  }
  ${HK} .dropdownMenu .headerMenu { border: 0; border-radius: 0; font-weight: 400; }
  ${HK} .headerMenu .headerMenu__list { border-color: transparent; }
  ${HK} .headerMenu .headerMenu__link { color: var(--hk-grey); }
  ${HK} .headerMenu .headerMenu__link:is(:hover,:focus) { color: #fff; }
  ${HK} .headerMenu .headerMenu__link:focus-visible { box-shadow: inset 1px 0 var(--hk-white); }
  /* The settings and their model: the same black page, the same threads. */
  ${HK} .scl-studio {
    --sclm-ink: #d6d6d2; --sclm-bg: #000; --sclm-dim: var(--hk-grey); --sclm-text: #d6d6d28a; --sclm-quiet: #d6d6d233; --sclm-unlit: #5d5e5a; --sclm-edge: var(--hk-edge);
    color-scheme: dark; font-family: var(--hk-type);
  }
  ${HK} .scl-studio::backdrop { background: rgba(0,0,0,.72); }
  ${HK} .scl-studio__box { border-radius: 0; box-shadow: none; }
  ${HK} .scl-studio .sclm-part:not(.sclm-art) { border-radius: 0; }
  ${HK} .sclm-bar { height: 5px; } ${HK} .sclm-bar--dim { height: 4px; } ${HK} .sclm-bar--h1 { height: 14px; } ${HK} .sclm-bar--title { height: calc(var(--sclm-title) * .5); }
  ${HK} .sclm-logo { height: 10px; }
  ${HK} :is(.sclm-head,.sclm-player) { border-color: transparent; }
  ${HK} .sclm--pinned .sclm-tools__back { box-shadow: none; }
  ${HK} .sclm .sclm-filter, ${HK} .sclm .sclm-field { background: none; border-color: transparent transparent var(--hk-edge); border-radius: 0; }
  ${HK} .sclm-search { background: none; border-bottom: 1px solid var(--hk-edge); border-radius: 0; }
  ${HK} .sclm-play { background: none; color: var(--sclm-ink); }
  ${HK} :is(.is-playing .sclm-play,.sclm-play--big) { box-shadow: inset 0 0 0 1px var(--sclm-ink); }
  ${HK} .sclm--glow .sclm-row .sclm-row__back { border-radius: 0; }
  ${HK} .sclm-row .sclm-mark { left: 0; right: 0; width: auto; top: auto; height: 14px; background: var(--hk-faint) left bottom / 100% 14px no-repeat; }
  ${HK} .sclm-mark__line { display: none; }
  ${HK} .sclm-tile .sclm-mark:not(.is-off) { display: block; left: 0; right: 0; width: auto; top: auto; bottom: 22px; height: 12px; background: var(--hk-knot) center / 100% 100% no-repeat; }
  ${HK} .sclm-hero { background: none; padding-inline: 0; } ${HK} .sclm-columns { padding-inline: 0; }
}
`;
  // SoundCloud's rebuilt pages (the new song page, for one) are a separate site
  // shown in a frame, with their own names for everything. They read their
  // colors from --mui-palette-*, so the skin is mostly a set of values. The
  // attribute is set by dressFrames(), and the dark class is that site's own.
  const FK = 'html[data-scl-hk].mui-theme-dark';
  const HERO = `${FK} main section:has(h1)`;
  const palette = values => Object.entries(values).map(([name, value]) => `--mui-palette-${name}: ${value};`).join(' ');
  const FRAME_STYLES = `
  /* The veins take the place of these bars a moment later: until then nothing is
     shown, rather than the bars first. Without the Waveform script they appear. */
  ${FK}:not([data-scl-veins]) [role="slider"]:has(> svg clipPath) > :is(svg,[role="presentation"]) { opacity: 0; animation: scl-bars-after-all 200ms 5s forwards; }
  @keyframes scl-bars-after-all { to { opacity: 1; } }
@media (forced-colors: none) {
  ${FK} {
    --hk-white: #d6d6d2; --hk-grey: #9c9d9a; --hk-dim: #80817d; --hk-edge: rgba(226,228,222,.15);
    color-scheme: dark; scrollbar-color: #6c6d69 #000;
  }
  ${FK}, ${FK} .mui-theme-dark {
    ${palette({
      'background-default': '#000', 'background-defaultChannel': '0 0 0', 'background-paper': '#000', 'background-paperChannel': '0 0 0',
      'background-tonal': '#000', 'background-dark': '#000', 'background-low': '#000', 'background-mid': '#161615', 'background-high': '#232322',
      'background-selected': 'rgba(226,228,222,.1)', 'background-selectedHover': 'rgba(226,228,222,.14)', 'background-modalBackdrop': 'rgba(0,0,0,.76)',
      'text-primary': '#d6d6d2', 'text-primaryChannel': '214 214 210', 'text-secondary': '#9c9d9a', 'text-disabled': '#5d5e5a', 'text-icon': '#9c9d9a',
      'primary-main': '#d6d6d2', 'primary-mainChannel': '214 214 210', 'primary-dark': '#9c9d9a', 'primary-light': '#80817d', 'primary-contrastText': '#000', 'primary-hover': 'rgba(226,228,222,.1)',
      'secondary-main': '#80817d', 'secondary-dark': '#5d5e5a', 'secondary-light': '#161615', 'secondary-contrastText': '#d6d6d2', 'secondary-outlinedBorder': 'rgba(226,228,222,.22)', 'secondary-hover': 'rgba(226,228,222,.08)', 'secondary-legacy': '#9c9d9a',
      'contrast-main': 'rgba(226,228,222,.22)', 'contrast-dark': 'rgba(226,228,222,.14)', 'contrast-light': '#9c9d9a', 'contrast-contrastText': '#d6d6d2', 'contrast-contrastTextChannel': '214 214 210',
      'contrast-enabledFill': 'transparent', 'contrast-hoverFill': 'transparent', 'contrast-hover': 'transparent', 'contrast-outlinedBorder': 'rgba(226,228,222,.22)',
      'link-main': '#9c9d9a', 'link-dark': '#80817d', 'link-light': '#d6d6d2', 'brand-main': '#d6d6d2', 'brand-contrastText': '#000',
      divider: 'rgba(226,228,222,.12)', 'components-divider-main': 'rgba(226,228,222,.12)',
      'border-main': 'rgba(226,228,222,.12)', 'border-strong': 'rgba(226,228,222,.22)', 'border-subtle': 'rgba(226,228,222,.08)',
      'components-tooltip-fill': '#000', 'components-tooltip-border': 'rgba(226,228,222,.15)', 'components-appBar-defaultFill': '#000',
      'skeleton-base': 'rgba(226,228,222,.07)', 'skeleton-peak': 'rgba(226,228,222,.03)', 'highlight-main': '#161615',
    })}
  }
  ${FK} body { background: #000 !important; accent-color: var(--hk-white); }
  ${FK}::selection { background: var(--hk-white); color: #000; }
  ${FK} :is(a,a:hover,a:focus,a *) { text-decoration: none !important; }
  ${FK} .MuiTypography-root a.MuiLink-root:hover { color: var(--hk-white) !important; }
  /* One weight, and no shouting. */
  ${FK} body :is(h1,h2,h3,h4,.MuiTypography-root,.MuiButton-root,.MuiChip-root,.MuiTab-root) { font-weight: 400 !important; text-transform: none !important; }
  /* Square corners, except on people. */
  ${FK} body :is(.MuiBox-root,.MuiCard-root,.MuiPaper-root,.MuiSkeleton-rounded):not(:has(img[style*="border-radius: 100px"])) { border-radius: 0 !important; }
  ${FK} .MuiButton-root:not(${HERO.slice(FK.length + 1)} .MuiButton-root) { border-radius: 2px !important; }
  ${FK} .MuiChip-filled { background: transparent !important; }
  ${FK} .MuiChip-filled .MuiChip-label { padding: 0 !important; }
  ${FK} .MuiChip-clickable:hover *, ${FK} .MuiChip-filled:hover .MuiTypography-root { color: var(--hk-white) !important; }
  /* Quiet words and icons turn white when pointed at. */
  ${FK} main :is(.MuiButton-text,.MuiIconButton-root):not(:disabled) { color: var(--hk-grey); transition: color 120ms ease; }
  ${FK} main :is(.MuiButton-text,.MuiIconButton-root):not(:disabled):is(:hover,:focus-visible) { color: var(--hk-white); background: transparent !important; }
  ${FK} :is(main,section,div)[tabindex="-1"]:focus-visible { outline: none; }
  ${FK} :is(button,a,input,[tabindex]:not([tabindex="-1"])):focus-visible { outline: 1px solid var(--hk-white); outline-offset: 2px; }

  /* The header: no colored card. */
  ${HERO} { background: #000 !important; border-radius: 0 !important; }
  /* A picture behind it sinks into black where there is something to read (as in the lists). */
  ${HERO} > [role="presentation"] + .MuiBox-root:not([role]) { background: ${SHADE('68%', '94%')} !important; }
  ${HERO} > [role="presentation"] { -webkit-mask: linear-gradient(#000 calc(100% - 72px),transparent); mask: linear-gradient(#000 calc(100% - 72px),transparent); }
  ${HERO} .MuiIconButton-root, ${HERO} .MuiButton-outlined {
    border-color: transparent !important; background: transparent !important; box-shadow: none !important; color: var(--hk-grey) !important; transition: color 120ms ease !important;
  }
  /* The site draws its rings and field borders as outlines; the ones for keyboard focus stay. */
  ${HERO} :is(.MuiIconButton-root,.MuiButton-outlined):not(:focus-visible) { outline: none !important; }
  ${HERO} :is(.MuiIconButton-root,.MuiButton-outlined):is(:hover,:focus-visible),
  ${HERO} :is(.MuiIconButton-contained,.MuiButton-contained,[aria-pressed="true"]) { color: var(--hk-white) !important; }
  /* Play keeps its ring: the one circle on the page, like the player's own. */
  ${HERO} :is(.MuiButton-root:has(+ * h1),:has(+ * h1) .MuiButton-root) { box-shadow: inset 0 0 0 1px var(--hk-white) !important; border: 0 !important; background: transparent !important; color: var(--hk-white) !important; }
  /* People on the waveform stay in the background until you point at them. */
  ${HERO} li img { filter: grayscale(1); opacity: .6 !important; transition: filter 150ms ease, opacity 150ms ease; }
  ${HERO} li:is(:hover,[aria-labelledby]) img { filter: none; opacity: 1 !important; }
  /* Boxes without a box: their contents line up with the column. */
  ${FK} main .MuiStack-root:has(> .MuiDivider-root):not(${HERO.slice(FK.length + 1)} *) { padding-inline: 0 !important; padding-top: 0 !important; }
  /* Writing a comment: a line to write on. */
  ${FK} .MuiInputBase-root { background: transparent !important; border-radius: 0 !important; outline: none !important; box-shadow: inset 0 -1px rgba(226,228,222,.22) !important; transition: box-shadow 150ms ease !important; }
  ${FK} .MuiInputBase-root :is(input,textarea) { outline: none !important; }
  ${FK} .MuiInputBase-root:is(:hover,:focus-within) { box-shadow: inset 0 -1px var(--hk-white) !important; }
  ${FK} .MuiOutlinedInput-notchedOutline { border: 0 !important; outline: none !important; }
  ${FK} .MuiInputBase-input::placeholder { color: var(--hk-grey); opacity: 1; }
  /* Things that float over the page keep one hairline. */
  ${FK} :is(.MuiPopover-paper,.MuiMenu-paper,.MuiDialog-paper,.MuiAutocomplete-paper,.MuiTooltip-tooltip) {
    background: #000 !important; color: var(--hk-white); border: 0 !important; border-radius: 0 !important; box-shadow: 0 0 0 1px var(--hk-edge) !important;
  }
}`;

  // What the settings leave out of the song page, with the skin or without it.
  const SONG = 'main section:has(h1)';
  const songOnly = word => `html[data-scl-song~="${word}"]`;
  const SONG_STYLES = `
  ${songOnly('no-art')} ${SONG} > .MuiBox-root:not([role]):has(> img, > span, > picture):not(:has(button,h1,[role="slider"])) { display: none !important; }
  ${songOnly('no-field')} ${SONG} :is(.MuiTextField-root,.MuiAutocomplete-root) { visibility: hidden !important; }
  ${songOnly('no-faces')} ${SONG} li:has(img) { display: none !important; }
  ${songOnly('no-comments')} [data-scl-part="comments"], ${songOnly('no-side')} [data-scl-part="side"] { display: none !important; }
  ${songOnly('round')} ${SONG} > .MuiBox-root:not([role]):has(> img, > span, > picture), ${songOnly('round')} ${SONG} > .MuiBox-root:not([role]) > :is(img,span,picture) { border-radius: var(--scl-round) !important; }`;
  function songWords() {
    return [...OPTIONS.filter(option => option.song && !settings[option.key]).map(option => option.song),
      ...(settings.hideWaveformComments ? ['no-faces'] : []), ...(settings.artRound != null ? ['round'] : [])].join(' ');
  }
  // The two columns under the header have no names of their own: they are the
  // first two things after it that stand side by side.
  function nameSongParts(inside) {
    if (!/no-(comments|side)/.test(inside.documentElement.getAttribute('data-scl-song')) || inside.querySelector('[data-scl-part]')) return;
    const pair = (element, depth) => {
      const seen = [...element.children].map(child => [child, child.getBoundingClientRect()]).filter(([, area]) => area.width > 150 && area.height > 60);
      if (seen.length === 2 && Math.abs(seen[0][1].top - seen[1][1].top) < 40 && seen[0][1].right <= seen[1][1].left + 2) return seen;
      if (depth > 0) for (const [child] of seen) { const found = pair(child, depth - 1); if (found) return found; }
      return null;
    };
    for (let level = inside.querySelector(SONG); level && level.tagName !== 'MAIN'; level = level.parentElement) {
      for (let next = level.nextElementSibling; next; next = next.nextElementSibling) {
        const found = pair(next, 4);
        if (!found) continue;
        found.sort((a, b) => b[1].width - a[1].width);
        found[0][0].setAttribute('data-scl-part', 'comments');
        found[1][0].setAttribute('data-scl-part', 'side');
        return;
      }
    }
  }

  // Every frame of that kind on the page, with its document. Anything from
  // another site cannot be opened, and is skipped.
  const framesOnPage = document.getElementsByTagName('iframe');
  function newPages() {
    const pages = [];
    for (const frame of framesOnPage) {
      try {
        const inside = frame.contentDocument;
        if (inside?.documentElement && inside.head && /^\/n(\/|$)/.test(inside.location.pathname)) pages.push(inside);
      } catch { /* Another site's frame. */ }
    }
    return pages;
  }
  const dressed = new WeakMap(); // Document -> its style sheet, and how often it had to be put back.
  function dressFrames() {
    if (!framesOnPage.length) return;
    const root = document.documentElement, on = root.matches(HK), words = songWords();
    for (const inside of newPages()) {
      const page = inside.documentElement;
      if (on || words) dress(inside);
      if (page.hasAttribute('data-scl-hk') !== on) page.toggleAttribute('data-scl-hk', on);
      if ((page.getAttribute('data-scl-song') || '') !== words) {
        if (words) page.setAttribute('data-scl-song', words); else page.removeAttribute('data-scl-song');
      }
      if (!words) continue;
      const round = `${Number(settings.artRound)}%`;
      if (page.style.getPropertyValue('--scl-round') !== round) page.style.setProperty('--scl-round', round);
      nameSongParts(inside);
    }
  }
  // SoundCloud keeps one frame for the whole visit, so there is no end to how
  // often this may be needed; only a tug-of-war with the page is held back.
  function mayReturn(outfit) {
    const now = performance.now();
    if (now - outfit.since > 2000) { outfit.since = now; outfit.returns = 0; }
    if (outfit.returns++ < 20) return true;
    if (outfit.returns === 21) setTimeout(dressFrames, 2100);
    return false;
  }
  function dress(inside) {
    let outfit = dressed.get(inside);
    if (!outfit) {
      outfit = { sheet: null, returns: 0, since: 0 };
      dressed.set(inside, outfit);
      try {
        // Kept out of the page's own tree, which the site builds and checks itself.
        outfit.sheet = new inside.defaultView.CSSStyleSheet();
        outfit.sheet.replaceSync(FRAME_STYLES + SONG_STYLES);
        inside.adoptedStyleSheets = [...inside.adoptedStyleSheets, outfit.sheet];
      } catch {
        outfit.sheet = null;
        const sheet = inside.createElement('style');
        sheet.textContent = FRAME_STYLES + SONG_STYLES;
        inside.head.append(sheet);
      }
      // Going from page to page in there, the site wipes its root element clean,
      // our attribute included. Put it back before anything is drawn.
      const root = new MutationObserver(dressFrames);
      const watchRoot = () => { root.disconnect(); if (inside.documentElement) root.observe(inside.documentElement, { attributes: true, attributeFilter: ['class', 'data-scl-hk', 'data-scl-song'] }); };
      new MutationObserver(() => { watchRoot(); dressFrames(); }).observe(inside, { childList: true });
      watchRoot();
      // The columns come in later than the page, and again with every song.
      let naming = 0;
      new MutationObserver(records => {
        if (naming || !/no-(comments|side)/.test(inside.documentElement?.getAttribute('data-scl-song'))) return;
        if (!records.some(r => Array.prototype.some.call(r.addedNodes, node => node.nodeType === 1))) return;
        naming = setTimeout(() => { naming = 0; nameSongParts(inside); }, 120);
      }).observe(inside, { childList: true, subtree: true });
    } else if (outfit.sheet && ![...inside.adoptedStyleSheets].includes(outfit.sheet) && mayReturn(outfit)) {
      inside.adoptedStyleSheets = [...inside.adoptedStyleSheets, outfit.sheet];
    }
  }
  // Load events cover navigation. A few bounded retries also catch a
  // delayed head or a replaced stylesheet without polling an empty page.
  let frameTimer = 0;
  function watchFrames() {
    clearTimeout(frameTimer);
    if (!framesOnPage.length) return;
    const delays = [16, 30, 50, 80, 120, 160, 200, 250, 300, 400, 600, 1000, 3200];
    const look = () => {
      if (!framesOnPage.length) return;
      dressFrames();
      if (delays.length) frameTimer = setTimeout(look, delays.shift());
    };
    look();
  }

  const style = document.createElement('style');
  style.id = 'sc-layout-style';
  style.textContent = STYLES;
  whenRoot(() => {
    applyFlags();
    (document.head || document.documentElement).append(style);
  });

  // ===========================================================================
  // Page details
  // ===========================================================================

  const bridge = () => window.scLikesLongLists?.version >= 1 ? window.scLikesLongLists : null;
  let headerNode, playerNode;
  const header = () => headerNode?.isConnected ? headerNode : (headerNode = document.querySelector('header.header'));
  const playerRoot = () => playerNode?.isConnected ? playerNode : (playerNode = document.querySelector('.playControls'));
  const trackLink = () => playerRoot()?.querySelector('.playbackSoundBadge__titleLink');
  function headerBottom() {
    const element = header();
    return element ? Math.max(0, element.getBoundingClientRect().bottom) : 0;
  }
  // Theme colors and the header's size, written as CSS variables.
  let tokensAt = 0;
  function updateTokens(force) {
    if (!force && Date.now() - tokensAt < 2000) return;
    tokensAt = Date.now();
    const root = document.documentElement.style;
    let background = getComputedStyle(document.body).backgroundColor;
    if (!background || /rgba\(0, 0, 0, 0\)|transparent/.test(background)) background = getComputedStyle(document.documentElement).backgroundColor;
    if (!background || /rgba\(0, 0, 0, 0\)|transparent/.test(background)) background = document.body.classList.contains('theme-dark') ? '#121212' : '#fff';
    // Read the theme and geometry before changing any inherited properties.
    const ink = getComputedStyle(document.body).color;
    const height = Math.round(headerBottom());
    const z = parseInt(getComputedStyle(header() || document.body).zIndex, 10);
    const set = (name, value) => {
      if (root.getPropertyValue(name) !== value) root.setProperty(name, value);
    };
    // Sample the native background, which the skin never overwrites.
    const rgb = background.match(/[0-9.]+/g)?.slice(0, 3).map(Number);
    const night = document.body.classList.contains('theme-dark') ||
      (rgb?.length === 3 && (rgb[0] * .213 + rgb[1] * .715 + rgb[2] * .072) < 125);
    document.documentElement.toggleAttribute('data-scl-night', night);
    set('--scl-bg', background);
    set('--scl-ink', ink);
    set('--scl-header', `${height}px`);
    set('--scl-bar-z', String(Number.isFinite(z) && z > 1 ? z - 1 : 5));
  }

  const frames = count => new Promise(resolve => {
    const step = () => (--count <= 0 ? resolve() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });

  // ===========================================================================
  // The list bar
  // ===========================================================================

  // SoundCloud's own filter and grid/list buttons, tidied into one bar that
  // stays under the header. Where you are and the song that is playing are
  // shown on the fast-scroll rail; this script's settings are in the profile
  // menu ("Page layout").
  let bar = null; // { top, section }
  function mountBar() {
    if (!settings.listBar) { unmountBar(); return; }
    const top = document.querySelector('.collection__likesSection .collectionSection__top');
    if (!top) { bar = null; return; }
    if (bar?.top === top) return;
    updateTokens(true);
    bar = { top, section: top.closest('.collection__likesSection') };
    updateBar();
  }
  function unmountBar() {
    if (!bar) return;
    bar.top.classList.remove('scl-stuck');
    bar = null;
  }
  // The hairline once the bar is pinned, and which view button is on.
  function updateBar(scrolling = false, headerY, barY) {
    if (!bar?.top.isConnected) return;
    const pinned = window.scrollY > 0 && (barY ?? bar.top.getBoundingClientRect().top) <= (headerY ?? headerBottom()) + 1;
    bar.top.classList.toggle('scl-stuck', pinned);
    if (scrolling) return;
    const grid = Boolean(bar.section?.querySelector('.collectionSection__list .badgeList'));
    for (const [selector, on] of [['.listDisplayToggle__badgeToggle', grid], ['.listDisplayToggle__listToggle', !grid]]) {
      const toggle = bar.top.querySelector(selector);
      if (!toggle || toggle.classList.contains('scl-on') === on) continue;
      toggle.classList.toggle('scl-on', on);
      toggle.setAttribute('aria-pressed', String(on));
    }
  }
  // Keep this tab's preference across reloads and grid/list changes.
  // Only the companion can sort items outside the rendered window.
  const SORT_STORE = 'sc-layout-likes-sort-v1';
  const sortFields = new Map([
    ['liked',    ['Date liked',    'Newest first',  'Oldest first']],
    ['uploaded', ['Date uploaded', 'Newest first',  'Oldest first']],
    ['plays',    ['Plays',         'Most plays',    'Fewest plays']],
    ['likes',    ['Likes',         'Most likes',    'Fewest likes']],
    ['title',    ['Title',         'Z to A',        'A to Z']],
    ['artist',   ['Artist',        'Z to A',        'A to Z']],
    ['duration', ['Duration',      'Longest first', 'Shortest first']],
  ]);
  let sortChoice = { key: 'liked', descending: true };
  try {
    const saved = JSON.parse(sessionStorage.getItem(SORT_STORE));
    if (sortFields.has(saved?.key) && typeof saved.descending === 'boolean') sortChoice = saved;
  } catch { /* Storage can be disabled. */ }
  let sortUI = null;
  function paintSort() {
    const { key, descending } = sortChoice;
    const { select, button } = sortUI;
    const [name, high, low] = sortFields.get(key);
    const current = descending ? high : low;
    const other = descending ? low : high;
    select.value = key;
    select.title = key === 'plays' ? `Public play count · ${current}` : `Sort Likes by ${name.toLowerCase()} · ${current}`;
    button.textContent = descending ? '↓' : '↑';
    const alphabetic = key === 'title' || key === 'artist';
    button.title = alphabetic ? `${current}. Reverse alphabetical order` : `${current}. Switch to ${other.toLowerCase()}`;
    button.setAttribute('aria-label', button.title);
  }
  function chooseSort(key, descending) {
    const where = container();
    if (!where || !bridge()?.setLikesSort?.(where, key, descending)) { paintSort(); return; }
    sortChoice = { key, descending };
    try { sessionStorage.setItem(SORT_STORE, JSON.stringify(sortChoice)); } catch { /* Keep it in memory. */ }
    paintSort();
    // Old positions and previews describe a different order.
    stopRestore();
    cancelDrag();
    hideBubble();
    const list = listElement();
    if (list) {
      const distance = list.getBoundingClientRect().top - edge();
      if (distance < -1) window.scrollBy(0, distance);
    }
    requestAnimationFrame(() => refresh());
  }
  function syncSort() {
    const top = section?.isConnected && section.querySelector('.collectionSection__top');
    const api = bridge();
    if (!top || !api?.setLikesSort) {
      sortUI?.element.remove();
      sortUI = null;
      return;
    }
    if (sortUI?.element.parentNode !== top) {
      sortUI?.element.remove();
      const element = document.createElement('div');
      element.className = 'scl-sort';
      element.setAttribute('role', 'group');
      element.setAttribute('aria-label', 'Sort Likes');
      const field = document.createElement('div');
      field.className = 'scl-sort__field';
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Sort Likes by');
      for (const [value, [label]] of sortFields) {
        select.append(Object.assign(document.createElement('option'), { value, textContent: label }));
      }
      const button = document.createElement('button');
      button.type = 'button';
      select.addEventListener('change', () => chooseSort(select.value, !['title', 'artist'].includes(select.value)));
      button.addEventListener('click', () => chooseSort(sortChoice.key, !sortChoice.descending));
      element.addEventListener('keydown', event => event.stopPropagation());
      field.append(select);
      element.append(field, button);
      const action = top.querySelector('.collectionSection__action');
      top.insertBefore(element, action?.parentNode === top ? action : null);
      sortUI = { element, select, button };
      paintSort();
    }
    const where = container();
    const ready = where && api.setLikesSort(where, sortChoice.key, sortChoice.descending);
    const disabled = !ready;
    if (sortUI.select.disabled !== disabled) sortUI.select.disabled = disabled;
    if (sortUI.button.disabled !== disabled) sortUI.button.disabled = disabled;
  }

  let section = null; // The Likes section on the page, if any.
  const container = () => (section?.isConnected ? section.querySelector('.collectionSection__list') : null);
  // Where songs should line up when the bar is pinned under the header.
  function edge() {
    return headerBottom() + (bar?.top.isConnected ? bar.top.offsetHeight : 0) + 8;
  }

  // Position in the list, from the Likes script when it is drawing a window,
  // otherwise from the songs on the page.
  function listInfo(where = container(), line = edge()) {
    if (!where) return null;
    const info = bridge()?.listInfo(where, line);
    if (info) return info;
    const list = where.querySelector('.lazyLoadingList__list');
    const children = list?.children;
    if (!children?.length) return { total: 0, first: 0 };
    return { total: children.length, first: firstDrawnAt(children, line), complete: null };
  }
  function firstDrawnAt(children, line) {
    let low = 0, high = children.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (children[middle].getBoundingClientRect().bottom <= line) low = middle + 1; else high = middle;
    }
    return low;
  }
  // The companion reports the first visible index in the full collection.
  // Match its cutoff to recover the start of the rendered window.
  function drawnSong(list, info, index) {
    const rows = list.children;
    if (!rows.length) return null;
    const start = info.windowed ? info.first - firstDrawnAt(rows, edge()) : 0;
    return rows[index - start] || null;
  }
  // The row (or tile) of the song that is playing, in the lists on the page.
  let playingMarked = null;
  function markPlaying() {
    let target = null;
    if (settings.highlightPlaying) {
      const path = trackLink()?.getAttribute('href')?.split('?')[0];
      if (path) {
        const escaped = CSS.escape(path);
        const link = `a[href="${escaped}"], a[href^="${escaped}?"]`;
        if (playingMarked?.isConnected && playingMarked.classList.contains('scl-playing') &&
            playingMarked.closest('.l-main .lazyLoadingList__list, .collectionSection__list .lazyLoadingList__list') &&
            playingMarked.querySelector(link)) return;
        for (const list of document.querySelectorAll('.l-main .lazyLoadingList__list, .collectionSection__list .lazyLoadingList__list')) {
          target = list.querySelector(link)?.closest('.soundList__item, .badgeList__item') || null;
          if (target) break;
        }
      }
    }
    if (target === playingMarked) {
      if (target && !target.classList.contains('scl-playing')) target.classList.add('scl-playing');
      return;
    }
    playingMarked?.classList.remove('scl-playing');
    target?.classList.add('scl-playing');
    playingMarked = target;
  }

  // Clicking a waveform plays, and never pauses. SoundCloud is given a moment
  // to react first; the script only steps in when nothing is playing there,
  // and only ever presses a button that shows "play".
  const pathOfLink = link => link?.getAttribute('href')?.split('?')[0] || null;
  const playingPath = () => pathOfLink(trackLink());
  const playButton = () => document.querySelector('.playControls .playControls__play, .playControls .playControl');
  // A button that would pause if pressed (it shows "pause": its music is playing).
  const showsPause = button => Boolean(button && (button.matches('.sc-button-pause, .playing, .m-playing, [data-state="playing"]')
    || /pause/i.test(button.getAttribute('aria-label') || button.getAttribute('title') || '')));
  const isPlaying = () => showsPause(playButton());
  let replaying = false; // A click this script repeats, to jump to the clicked spot.
  document.addEventListener('click', event => {
    if (!settings.waveformPlays || replaying || event.button !== 0 || !(event.target instanceof Element)) return;
    // The player's waveform: SoundCloud jumps there; resume if paused.
    if (event.target.closest('.playControls__timeline')) {
      setTimeout(() => { if (!isPlaying()) playButton()?.click(); }, 250);
      return;
    }
    // A song's waveform in a list.
    const wave = event.target.closest('.soundList__item .sound__waveform');
    if (!wave) return;
    const row = wave.closest('.soundList__item');
    const path = pathOfLink(row.querySelector('.soundTitle__title'));
    if (!path) return;
    const box = wave.getBoundingClientRect();
    const spot = box.width ? (event.clientX - box.left) / box.width : 0;
    const height = (event.clientY - box.top) / (box.height || 1);
    setTimeout(() => {
      const play = row.isConnected ? row.querySelector('.sc-button-play') : null;
      // This row is playing (e.g. a playlist you are listening to): SoundCloud jumps, nothing to press.
      if (showsPause(play)) return;
      if (playingPath() === path) { if (!isPlaying()) playButton()?.click(); return; } // Already this song: just play.
      if (!play) return;
      play.click();
      // Once it is the song playing, click the same spot again so SoundCloud jumps there.
      const started = performance.now();
      const jump = () => {
        if (playingPath() !== path) { if (performance.now() - started < 4000) setTimeout(jump, 100); return; }
        if (!wave.isConnected || spot < 0.02) return;
        const now = wave.getBoundingClientRect();
        const x = now.left + spot * now.width, y = now.top + height * now.height;
        const target = document.elementFromPoint(x, y);
        if (!target || !wave.contains(target)) return;
        replaying = true;
        try {
          for (const type of ['mousedown', 'mouseup', 'click']) {
            target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, view: window }));
          }
        } finally { replaying = false; }
      };
      setTimeout(jump, 150);
    }, 250);
  });

  // Bar and rail together, from one look at the list.
  function refresh(scrolling = false) {
    // A scroll moves the thumb and sticky bar. Filter, view and song changes
    // are handled by the input and list observers and the fallback check.
    if (!scrolling) {
      syncFilter();
      markPlaying();
    }
    if (!bar && !rail) return;
    // Snapshot the geometry before writing any styles. Do not reuse it
    // across frames, since the sticky bar and virtual rows can move.
    const headerY = headerBottom();
    const barY = bar?.top.isConnected && window.scrollY > 0 ? bar.top.getBoundingClientRect().top : undefined;
    if (rail) {
      const line = headerY + (bar?.top.isConnected ? bar.top.offsetHeight : 0) + 8;
      const where = container();
      updateRail(listInfo(where, line), line, where);
    }
    updateBar(scrolling, headerY, barY);
  }
  let refreshQueued = false;
  addEventListener('scroll', () => {
    if (!bar && !rail) return;
    if (refreshQueued) return;
    railActive();
    refreshQueued = true;
    requestAnimationFrame(() => { refreshQueued = false; refresh(true); });
  }, { passive: true });
  setInterval(() => {
    if (document.hidden) return;
    // A late-starting companion may attach after SoundCloud built the bar.
    if (section?.isConnected) syncSort();
    if (!bar && !rail) { markPlaying(); return; }
    updateTokens(false);
    layoutRail();
    refresh();
  }, 1000);

  // The part of the screen songs are seen in: below the header and the
  // pinned filter bar, above the bottom player.
  function seenArea() {
    const top = headerBottom() + (bar?.top.isConnected ? bar.top.offsetHeight : 0);
    const player = playerRoot();
    const playerTop = player ? player.getBoundingClientRect().top : innerHeight;
    const bottom = playerTop > top + 100 && playerTop <= innerHeight ? playerTop : innerHeight;
    return { top, bottom, middle: (top + bottom) / 2 };
  }
  // Scroll to a song (0-based); resolves with its element once drawn. With
  // `center`, the song is put in the middle of what you can see (used for
  // the song that is playing); otherwise it lines up under the filter bar.
  async function goTo(index, flash, { center = false, line = null, middle = null } = {}) {
    const where = container();
    if (!where) return null;
    const info = listInfo();
    if (!info?.total) return null;
    index = Math.max(0, Math.min(info.total - 1, index));
    let at = line ?? edge();
    if (center) middle ??= seenArea().middle;
    center = middle != null;
    if (center) {
      // A first guess from the songs already drawn, corrected once the song itself is.
      const sample = where.querySelector('.lazyLoadingList__list')?.firstElementChild;
      at = middle - (sample?.getBoundingClientRect().height || 150) / 2;
    }
    let element = null;
    const api = bridge();
    if (api) {
      element = await api.scrollTo(where, index, at, middle);
    } else {
      element = where.querySelector('.lazyLoadingList__list')?.children[index] || null;
      if (element) window.scrollBy(0, element.getBoundingClientRect().top - at);
    }
    if (element && center) {
      const box = element.getBoundingClientRect();
      const off = box.top + box.height / 2 - middle;
      if (Math.abs(off) > 2) { window.scrollBy(0, off); await frames(2); }
    }
    if (element && flash) {
      element.classList.remove('scl-found');
      void element.offsetWidth; // Restart the highlight if it is still showing.
      element.classList.add('scl-found');
      setTimeout(() => element.classList.remove('scl-found'), 1500);
    }
    refresh();
    return element;
  }
  // Where the song that is playing sits in the list (-1 if it is not in it).
  function playingIndex() {
    const href = trackLink()?.getAttribute('href');
    const where = container();
    if (!href || !where) return { href: null, index: -1 };
    let index = bridge()?.indexOf(where, href) ?? -1;
    if (index < 0 && !bridge()) {
      // Without the Likes script: look among the songs on the page.
      const path = href.split('?')[0];
      const items = [...(where.querySelector('.lazyLoadingList__list')?.children || [])];
      index = items.findIndex(item => item.querySelector(`a[href="${CSS.escape(path)}"], a[href^="${CSS.escape(path)}?"]`));
    }
    return { href, index };
  }

  // Switching between grid and list keeps you where you are: the song that is
  // playing if you can see it, otherwise the first song on screen, stays at
  // its height in the new view.
  function switchTarget() {
    const where = container(), list = listElement();
    if (!where || !list) return null;
    const area = seenArea();
    const { index } = playingIndex();
    let seen = null;
    if (index >= 0) {
      const path = playingPath(), escaped = CSS.escape(path);
      const box = list.querySelector(`a[href="${escaped}"], a[href^="${escaped}?"]`)?.closest('.lazyLoadingList__list > *')?.getBoundingClientRect();
      const center = box ? box.top + box.height / 2 : NaN;
      // Kept far enough from the edges to be seen whole in either view.
      const margin = Math.min(150, (area.bottom - area.top) / 2);
      if (center > area.top && center < area.bottom) seen = { index, middle: Math.max(area.top + margin, Math.min(area.bottom - margin, center)) };
    }
    const api = bridge();
    const plan = api?.version && api.expectSwitch ? api.expectSwitch(where, seen || {}) : null;
    if (plan && typeof plan === 'object') return { index: plan.index, line: plan.edge, middle: plan.middle };
    if (seen) return seen;
    const info = listInfo(where);
    const top = info?.total ? drawnSong(list, info, info.first)?.getBoundingClientRect().top : null;
    return top == null ? null : { index: info.first, line: top };
  }
  document.addEventListener('click', event => {
    if (!event.target?.closest?.('.listDisplayToggle')) return;
    const oldList = listElement();
    let target = null;
    // The Likes script starts the new list at that song. The steps below make sure of it.
    try { target = switchTarget(); } catch { /* The page is left as it is. */ }
    if (!target) return;
    const started = performance.now();
    const stop = new AbortController();
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) addEventListener(type, () => stop.abort(), { capture: true, passive: true, signal: stop.signal });
    setTimeout(() => stop.abort(), 5000);
    const step = async () => {
      if (stop.signal.aborted) return;
      const list = listElement();
      // Wait for the new list. If SoundCloud keeps the same one, there is nothing to do.
      if (!list?.children.length || list === oldList) { requestAnimationFrame(step); return; }
      await frames(2);
      if (stop.signal.aborted) return;
      await goTo(target.index, false, target);
      // Once more, in case the page moved again while the list settled (no
      // movement if it is already in place).
      setTimeout(() => {
        if (!stop.signal.aborted) void goTo(target.index, false, target);
        stop.abort();
      }, 600);
    };
    setTimeout(step, 50);
  }, true);

  // ===========================================================================
  // Fast-scroll rail
  // ===========================================================================

  // A rail at the right edge of the screen that stands for the whole list.
  // Drag it, or click anywhere on it, to fly through the list; a preview shows
  // the song you would land on and when you liked it, and markers show where
  // each year (or month) of likes starts. The thumb has a fixed size: one sized
  // to the share of 2,000+ songs on screen would be too small to grab.
  const THUMB = 28;
  const SNAP_PX = 6;
  const DRAG_SCROLL_MS = 100;    // While dragging, scroll at most this often (SoundCloud builds songs at each stop).
  let rail = null;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const listElement = () => container()?.querySelector('.lazyLoadingList__list') || null;

  function mountRail() {
    if (!settings.scrubber || !container()) { unmountRail(); return; }
    if (rail?.element.isConnected) return;
    unmountRail();
    const element = document.createElement('div');
    element.className = 'scl-rail';
    element.hidden = true;
    element.tabIndex = 0;
    element.setAttribute('role', 'slider');
    element.setAttribute('aria-label', 'Scroll through songs');
    element.setAttribute('aria-orientation', 'vertical');
    element.setAttribute('aria-description', 'Drag to browse Likes. Click a year to jump to it or press N for the playing song.');
    const part = name => Object.assign(document.createElement('div'), { className: `scl-rail__${name}` });
    const marks = part('marks');
    const thumb = part('thumb');
    // The song that is playing, if it is in this list: click to go there (or press N on the rail).
    const now = part('now');
    now.classList.add('is-hidden');
    now.setAttribute('aria-hidden', 'true');
    const month = part('month');
    month.setAttribute('aria-hidden', 'true');
    element.append(part('track'), marks, thumb, now, month);
    element.setAttribute('aria-keyshortcuts', 'N');
    const bubble = document.createElement('div');
    bubble.className = 'scl-bubble';
    bubble.setAttribute('aria-hidden', 'true');
    const title = part('title'), artist = part('artist'), meta = part('meta');
    [title, artist, meta].forEach(child => { child.className = child.className.replace('scl-rail__', 'scl-bubble__'); });
    bubble.append(title, artist, meta);
    document.body.append(element, bubble);
    rail = {
      element, bubble, marks, thumb, now, month, title, artist, meta, nowIndex: -1, nowKey: '',
      yearLabels: [],
      top: 0, bottom: 0, height: 0, total: 0, marksKey: '', months: null, list: null,
      dragging: false, lastScroll: 0, trailing: 0, activeTimer: 0,
    };
    layoutRail();

    element.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const label = event.target.closest('.scl-rail__label');
      if (label) { void land(Number(label.dataset.index)); return; }
      if (event.target.closest('.scl-rail__now')) { if (rail.nowIndex >= 0) { hideBubble(); void goTo(rail.nowIndex, true, { center: true }); } return; }
      clearPointer();
      element.setPointerCapture(event.pointerId);
      element.focus({ preventScroll: true });
      rail.dragging = true;
      rail.grab = event.target.closest('.scl-rail__thumb') ? event.clientY - thumbCenter() : null;
      rail.startY = event.clientY;
      rail.moved = false;
      element.classList.add('is-dragging');
      // A press on the track goes to the previewed song at once; letting go does not move the page again.
      if (rail.grab == null) {
        const { f, index } = dragTarget(event.clientY);
        setThumb(f);
        showBubble(index, thumbCenter());
        rail.lastScroll = performance.now();
        rail.pressed = index;
        void goTo(index, false);
      }
    });
    let pendingPointer = null, pointerFrame = 0;
    function clearPointer() {
      if (pointerFrame) cancelAnimationFrame(pointerFrame);
      pointerFrame = 0;
      pendingPointer = null;
    }
    rail.clearPointer = clearPointer;
    element.addEventListener('pointermove', event => {
      pendingPointer = event;
      if (!pointerFrame) pointerFrame = requestAnimationFrame(movePointer);
    });
    function movePointer() {
      pointerFrame = 0;
      const event = pendingPointer;
      pendingPointer = null;
      if (!event || rail?.element !== element || element.hidden) return;
      if (rail.dragging) {
        if (!rail.moved && Math.abs(event.clientY - rail.startY) < 3) return;
        rail.moved = true;
        drag(event.clientY);
      } else if (event.pointerType === 'mouse' && event.target.closest('.scl-rail__now')) {
        if (rail.nowIndex >= 0) showBubble(rail.nowIndex, event.clientY);
      } else if (event.pointerType === 'mouse') {
        const label = event.target.closest('.scl-rail__label');
        if (label) showBubble(Number(label.dataset.index), event.clientY);
        else if (event.target.closest('.scl-rail__thumb')) showBubble(rail.first, thumbCenter());
        else showBubble(indexAt(fractionAt(event.clientY)), event.clientY);
      } else {
        hideBubble();
      }
    }
    const finish = event => {
      if (!rail?.dragging) return;
      if (pendingPointer && Math.abs(pendingPointer.clientY - rail.startY) >= 3) rail.moved = true;
      clearPointer();
      rail.dragging = false;
      clearTimeout(rail.trailing);
      element.classList.remove('is-dragging');
      // Line up exactly on the song the preview showed.
      if (rail.grab != null && !rail.moved) { hideBubble(); return; }
      void land(rail.moved ? dragTarget(event.clientY).index : rail.pressed);
    };
    element.addEventListener('pointerup', finish);
    element.addEventListener('pointercancel', cancelDrag);
    element.addEventListener('lostpointercapture', cancelDrag);
    element.addEventListener('pointerleave', () => { if (rail && !rail.dragging) { clearPointer(); hideBubble(); } });
    element.addEventListener('blur', () => hideBubble());
    element.addEventListener('keydown', event => {
      const info = listInfo();
      if (!info?.total) return;
      const row = info.perRow || 1;
      const steps = { ArrowDown: row, ArrowUp: -row, PageDown: 10 * row, PageUp: -10 * row };
      let target = null;
      if (event.key in steps) target = info.first + steps[event.key];
      else if ((event.key === 'n' || event.key === 'N') && rail.nowIndex >= 0) target = rail.nowIndex;
      else if (event.key === 'Home') target = 0;
      else if (event.key === 'End') target = info.total - 1;
      if (target == null) return;
      event.preventDefault();
      event.stopPropagation(); // Not SoundCloud's own shortcuts.
      target = clamp(target, 0, info.total - 1);
      const center = event.key === 'n' || event.key === 'N';
      void goTo(target, false, { center }).then(() => { if (rail && document.activeElement === rail.element) showBubble(target, thumbCenter()); });
    });
    refresh();
  }
  function cancelDrag() {
    rail?.clearPointer?.();
    if (!rail?.dragging) return;
    clearTimeout(rail.trailing);
    rail.dragging = false;
    rail.element.classList.remove('is-dragging');
    hideBubble();
  }
  function unmountRail() {
    markRail(false);
    if (!rail) return;
    rail.clearPointer?.();
    clearTimeout(rail.trailing);
    clearTimeout(rail.activeTimer);
    rail.element.remove();
    rail.bubble.remove();
    rail = null;
  }
  // Between the list bar and the bottom player.
  function layoutRail() {
    if (!rail) return;
    const area = seenArea();
    const top = Math.round(area.top + 12);
    const bottom = Math.round(innerHeight - area.bottom + 12);
    const height = Math.max(0, innerHeight - top - bottom);
    if (top === rail.top && bottom === rail.bottom && height === rail.height) return;
    Object.assign(rail, { top, bottom, height, viewTop: area.top, viewBottom: area.bottom });
    rail.element.style.top = `${top}px`;
    rail.element.style.bottom = `${bottom}px`;
  }
  // How the rail maps to the list. The list's own height covers every song
  // (a windowed list keeps space for the songs that are not drawn).
  function scrollModel(line = edge(), where = container()) {
    const list = where?.querySelector('.lazyLoadingList__list');
    if (!list) return null;
    const rect = list.getBoundingClientRect();
    if (rect.height <= 0) return null;
    const visible = Math.max(1, rail.viewBottom - rail.viewTop);
    return { list, line, top: rect.top, height: rect.height, screens: rect.height / visible,
      range: Math.max(1, rect.height - (rail.viewBottom - line)) };
  }
  const span = () => Math.max(1, rail.height - THUMB);
  const thumbCenter = () => rail.top + THUMB / 2 + (rail.fraction || 0) * span();
  // Only the thumb follows scroll distance. Dates, previews and the playing
  // song all use the same absolute, reversible mapping from index to rail.
  const yAt = index => THUMB / 2 + index / Math.max(1, rail.total - 1) * span();
  const indexAt = fraction => Math.round(fraction * (rail.total - 1));
  function fractionAt(clientY) {
    const y = clientY - rail.top - THUMB / 2;
    if (y <= SNAP_PX) return 0;
    if (y >= span() - SNAP_PX) return 1;
    return y / span();
  }
  function dragTarget(clientY) {
    // Grabbing the thumb preserves the pointer offset and follows scroll
    // distance. A press on the track goes directly to the previewed song.
    const f = fractionAt(clientY - (rail.grab ?? 0));
    const model = rail.grab != null && f < 1 ? scrollModel() : null;
    const index = model ? Math.floor(f * model.range / model.height * rail.total) : indexAt(f);
    return { f, index, model };
  }
  function setThumb(f) {
    rail.fraction = f;
    const y = (f * span()).toFixed(1);
    if (rail.lastY === y) return;
    rail.lastY = y;
    rail.thumb.style.translate = `0 ${y}px`;
  }
  function drag(clientY) {
    const { f, index, model: measured } = dragTarget(clientY);
    setThumb(f);
    showBubble(index, thumbCenter());
    const go = (model = scrollModel()) => {
      if (!model || !rail) return;
      rail.lastScroll = performance.now();
      const distance = rail.grab == null ? Math.min(model.range, f * model.height) : f * model.range;
      window.scrollBy(0, model.top + distance - model.line);
    };
    clearTimeout(rail.trailing);
    const wait = DRAG_SCROLL_MS - (performance.now() - rail.lastScroll);
    if (wait <= 0) go(measured ?? undefined); else rail.trailing = setTimeout(go, wait);
  }
  async function land(index) {
    hideBubble();
    await goTo(index, true);
  }
  // Use the local calendar, just like the companion's likedMonths() index.
  const monthFormatter = new Intl.DateTimeFormat(undefined, { month: 'short' });
  const monthNames = Array.from({ length: 12 }, (_, i) => monthFormatter.format(new Date(2000, i, 1)));
  const likedMonth = time => Number.isFinite(time) ? monthNames[new Date(time).getMonth()] || '' : '';
  function scrollMonth(first) {
    if (!rail.element.classList.contains('is-active')) return;
    const month = rail.months?.[first];
    const text = month == null ? likedMonth(bridge()?.itemAt(container(), first)?.likedAt)
      : month < 0 ? '' : monthNames[month % 12];
    if (rail.month.textContent !== text) rail.month.textContent = text;
    const y = thumbCenter() - rail.top;
    const topPx = `${y.toFixed(1)}px`;
    if (rail.monthY === topPx && rail.monthText === text) return;
    rail.monthText = text;
    rail.month.style.top = rail.monthY = topPx;
    for (const { label, top } of rail.yearLabels) {
      label.classList.toggle('is-near', !!text && Math.abs(top - y) < 20);
    }
  }
  function showBubble(index, y) {
    if (!rail || rail.element.hidden || index < 0 || index >= rail.total) return;
    const item = bridge()?.itemAt(container(), index);
    // Standalone Layout can still preview a rendered row without a like date.
    const row = item ? null : rail.list?.children[index];
    const title = item?.title || row?.querySelector('.soundTitle__title, .playableTile__mainHeading')?.textContent.trim() || '';
    const artist = item?.artist || row?.querySelector('.soundTitle__username, .playableTile__username')?.textContent.trim() || '';
    const month = likedMonth(item?.likedAt);
    if (!title && !artist && !month) { hideBubble(); return; }
    const changed = rail.title.textContent !== title || rail.artist.textContent !== artist || rail.meta.textContent !== month;
    if (rail.title.textContent !== title) rail.title.textContent = title;
    if (rail.artist.textContent !== artist) rail.artist.textContent = artist;
    if (rail.meta.textContent !== month) rail.meta.textContent = month;
    if (changed || !rail.bubbleHalf) rail.bubbleHalf = rail.bubble.offsetHeight / 2;
    const half = rail.bubbleHalf;
    rail.bubble.style.top = `${clamp(y, rail.top + half, innerHeight - rail.bottom - half)}px`;
    rail.element.classList.add('is-previewing');
    rail.bubble.classList.add('is-visible');
  }
  function hideBubble() {
    if (rail) rail.bubbleHalf = 0;
    rail?.element.classList.remove('is-previewing');
    rail?.bubble.classList.remove('is-visible');
  }
  // Brighten the rail briefly while scrolling.
  function railActive() {
    if (!rail || rail.element.hidden) return;
    if (!rail.dragging && rail.element.classList.contains('is-previewing')) hideBubble();
    if (!rail.element.classList.contains('is-active')) rail.element.classList.add('is-active');
    clearTimeout(rail.activeTimer);
    rail.activeTimer = setTimeout(() => rail?.element.classList.remove('is-active'), 1200);
  }
  // Marks the page while the rail is on screen (the scrollbar setting keys off
  // it). Hiding or showing the scrollbar changes the page's width, so long
  // lists are measured again afterwards (grid columns may change).
  function markRail(showing) {
    const root = document.documentElement;
    if (root.hasAttribute('data-scl-rail') === showing) return;
    root.toggleAttribute('data-scl-rail', showing);
    if (settings.hideScrollbar) widthChanged();
  }
  function widthChanged() {
    requestAnimationFrame(() => {
      bridge()?.relayout();
      updateTokens(true);
      layoutRail();
    });
  }
  function updateRail(info, line = edge(), where = container()) {
    if (!rail) return;
    const model = scrollModel(line, where);
    const total = info?.total || 0;
    const show = !!model && model.screens > 1 && rail.height > THUMB * 3 &&
      total > 1 && !(filterQuery && total <= 5);
    if (rail.element.hidden === show) rail.element.hidden = !show;
    markRail(show);
    if (!show) {
      cancelDrag();
      hideBubble();
      rail.element.classList.remove('is-active');
      rail.total = 0;
      rail.nowIndex = -1;
      rail.now.classList.add('is-hidden');
      return;
    }
    // A non-chronological list has no meaningful boundaries between years.
    // The hover preview still shows each individual song's liked month.
    const byLiked = !info.orderRevision || sortChoice.key === 'liked';
    const mode = !byLiked ? 'minimal' : model.screens > 15 ? 'timeline' : model.screens > 4 ? 'ticks' : 'minimal';
    const months = mode === 'minimal' ? null : bridge()?.likedMonths(where) ?? null;
    const head = info.windowed ? null : model.list.firstElementChild;
    if (rail.total !== total || rail.list !== model.list || rail.months !== months ||
        rail.head !== head || rail.orderRevision !== info.orderRevision) {
      rail.orderRevision = info.orderRevision;
      rail.head = head;
      hideBubble();
      rail.total = total;
      rail.list = model.list;
      rail.months = months;
      rail.nowKey = rail.marksKey = '';
    }
    if (!rail.dragging) setThumb(clamp((line - model.top) / model.range, 0, 1));
    const first = clamp(info.first, 0, total - 1);
    if (rail.ariaTotal !== total || rail.first !== first) {
      if (rail.ariaTotal == null) rail.element.setAttribute('aria-valuemin', '1');
      if (rail.ariaTotal !== total) rail.element.setAttribute('aria-valuemax', String(total));
      rail.ariaTotal = total;
      rail.first = first;
      rail.element.setAttribute('aria-valuenow', String(first + 1));
      rail.element.setAttribute('aria-valuetext', `Song ${(first + 1).toLocaleString()} of ${total.toLocaleString()}`);
    }
    buildMarks(mode);
    if (byLiked) scrollMonth(first);
    else if (rail.month.textContent) rail.month.textContent = '';
    placeNowMarker();
  }

  // A fixed bookmark on the list. Only loss of the song or the filter can
  // remove it. The thumb moves independently, even at exactly the same height.
  function placeNowMarker() {
    const path = playingPath();
    const key = `${path}|${rail.total}`;
    if (key !== rail.nowKey) {
      rail.nowKey = key;
      rail.nowIndex = path ? playingIndex().index : -1;
    }
    const index = rail.nowIndex;
    const found = index >= 0 && index < rail.total;
    if (found) {
      const y = `${yAt(index).toFixed(1)}px`;
      if (rail.markerY !== y) rail.now.style.top = rail.markerY = y;
    }
    if (!found && rail.now.matches(':hover') && !rail.dragging) hideBubble();
    rail.now.classList.toggle('is-hidden', !found);
  }

  function buildMarks(mode) {
    const { total, months, height } = rail;
    const key = `${mode}|${total}|${height}`;
    if (key === rail.marksKey) return;
    rail.marksKey = key;
    rail.marks.replaceChildren();
    rail.yearLabels.length = 0;
    rail.monthY = null;
    if (!months || months.length !== total) return;
    const fragment = document.createDocumentFragment();
    // Click to jump to the topmost song in a year. Keep the year label
    // at the lower edge of its group, in either direction.
    const firstByYear = new Map();
    if (mode === 'timeline') {
      for (let index = 0; index < total; index++) {
        if (months[index] < 0) continue;
        const year = Math.floor(months[index] / 12);
        if (!firstByYear.has(year)) firstByYear.set(year, index);
      }
    }
    // Work upward from the bottom so the oldest label keeps its place
    // even when several year boundaries are close together.
    let previousMonth = -1, lastTick = Infinity, lastLabel = Infinity;
    for (let index = total - 1; index >= 0; index--) {
      const month = months[index];
      if (month < 0 || month === previousMonth) continue;
      previousMonth = month;
      const year = Math.floor(month / 12);
      const y = yAt(index);
      const jumpIndex = firstByYear.get(year);
      firstByYear.delete(year);
      const labelHere = jumpIndex != null && lastLabel - y >= 24;
      if (labelHere) {
        const label = document.createElement('div');
        label.className = 'scl-rail__label';
        label.dataset.index = String(jumpIndex);
        label.textContent = String(year);
        label.style.top = `${y.toFixed(1)}px`;
        fragment.append(label);
        rail.yearLabels.push({ label, top: y });
        lastLabel = y;
      }
      // Thin dense runs of months. A year label is still a click target
      // even if a nearby month already has a tick.
      if (lastTick - y < 6) continue;
      const tick = document.createElement('div');
      tick.className = 'scl-rail__tick';
      tick.classList.toggle('is-year', labelHere);
      tick.style.top = `${y.toFixed(1)}px`;
      fragment.append(tick);
      lastTick = y;
    }
    rail.marks.append(fragment);
  }

  // Remember the unfiltered position across searches, including zero results
  // (SoundCloud can temporarily remove the entire list in that case).
  const FILTER = '.collectionSection__filters input, .collectionSection__top input.textfield__input';
  let filterQuery = '', savedPlace = null, restoreTimer = 0, filterTimer = 0;
  function capturePlace() {
    const info = listInfo();
    const list = listElement();
    if (!info?.total || !list) return null;
    const row = drawnSong(list, info, info.first);
    return { path: location.pathname, y: window.scrollY, total: info.total,
      index: info.first, top: row?.getBoundingClientRect().top };
  }
  function stopRestore() {
    clearTimeout(restoreTimer);
    restoreTimer = 0;
    savedPlace = null;
  }
  function restorePlace(deadline) {
    const place = savedPlace;
    if (!place || location.pathname !== place.path || !section?.isConnected ||
        filterQuery || performance.now() > deadline) { stopRestore(); return; }
    const info = listInfo();
    const list = listElement();
    // Wait for the full collection and its virtual padding to come back.
    if (list && info && info.total >= place.total && list.getBoundingClientRect().height > 0) {
      const row = drawnSong(list, info, place.index);
      const y = row && place.top != null && place.y > 0
        ? window.scrollY + row.getBoundingClientRect().top - place.top : place.y;
      if (Math.abs(window.scrollY - y) > 1) window.scrollTo({ top: y, behavior: 'instant' });
      else if (row && ++place.stable >= 3) { stopRestore(); return; }
    }
    restoreTimer = setTimeout(() => restorePlace(deadline), 90);
  }
  function syncFilter() {
    const input = section?.querySelector(FILTER);
    if (!input) return;
    const query = input.value.trim();
    if (query === filterQuery) return;
    if (query) {
      if (!filterQuery && !savedPlace) savedPlace = capturePlace();
      clearTimeout(restoreTimer);
      restoreTimer = 0;
    } else if (savedPlace) {
      savedPlace.stable = 0;
      const deadline = performance.now() + 4000;
      restoreTimer = setTimeout(() => restorePlace(deadline), 120);
    }
    filterQuery = query;
    if (rail) {
      cancelDrag();
      hideBubble();
      rail.nowKey = rail.marksKey = '';
    }
    // The app debounces input. A new filter can also have the same number
    // of matches as the last one, even when the song playing has disappeared.
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => {
      if (rail) rail.nowKey = rail.marksKey = '';
      refresh();
    }, 500);
  }
  for (const type of ['input', 'search', 'change']) {
    document.addEventListener(type, event => {
      if (section?.contains(event.target) && event.target.matches?.(FILTER)) syncFilter();
    }, true);
  }
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    addEventListener(type, () => { if (restoreTimer) stopRestore(); }, { capture: true, passive: true });
  }

  // ===========================================================================
  // Settings: a small model of the page
  // ===========================================================================

  // Each part of the model has a few controls in the panel beside it. A part with
  // a `line` is a single control under that name; the others get a heading.
  const toggle = (key, label, on = true) => ({ kind: 'toggle', key, label, on });
  const slide = (key, label) => ({ kind: 'slide', key, label });
  const pick = (label, choices) => ({ kind: 'pick', label, choices });
  const PARTS = {
    theme: { line: 'Theme', controls: [pick('Theme', [['New', { harkonnen: true }], ['SoundCloud', { harkonnen: false }]])] },
    header: { line: 'Offers', controls: [toggle('hidePromos', 'Offers', false)] },
    playlists: { line: 'Playlists', controls: [pick('Playlists', [['Last played', { playlistsByPlayed: true }], ['Default', { playlistsByPlayed: false }]])] },
    bar: { line: 'Filter bar', controls: [toggle('listBar', 'Pinned filter bar')] },
    row: { name: 'Songs', controls: [slide('rowGap', 'Row spacing'), toggle('compact', 'Compact'), toggle('modern', 'Hover glow'), toggle('highlightPlaying', 'Mark playing')] },
    playing: { line: 'Playing song', controls: [toggle('highlightPlaying', 'Mark playing')] },
    art: { name: 'Artwork', controls: [slide('artSize', 'Artwork size'), slide('artRound')] },
    title: { line: 'Title', controls: [slide('titleSize', 'Title size')] },
    wave: { name: 'Waveform', controls: [slide('waveHeight'), toggle('waveformPlays', 'Click to play'), toggle('hideWaveformComments', 'Comments', false), { kind: 'more', look: 'big' }] },
    field: { line: 'Comment box', controls: [toggle('hideCommentBox', 'Comment box', false)] },
    actions: { line: 'Repost, Share, Copy link', controls: [pick('Buttons', [
      ['Always', { quietActions: false, hideActions: false }], ['On hover', { quietActions: true, hideActions: false }], ['Never', { hideActions: true }]])] },
    rail: { line: 'Year rail', controls: [toggle('scrubber', 'Year rail')] },
    scrollbar: { line: 'Scrollbar', controls: [toggle('hideScrollbar', 'Scrollbar', false)] },
    footer: { line: 'Footer', controls: [toggle('hideFooter', 'Footer', false)] },
    player: { name: 'Player', controls: [toggle('preloadNext', 'Load next song early'), toggle('skipSilence', 'Close gaps'), { kind: 'more', look: 'bar' }] },
    playerWave: { line: 'Waveform', look: 'bar', controls: [] },
    grid: { name: 'Grid', controls: [slide('gridColumns', 'Columns'), slide('gridGap', 'Tile spacing')] },
    cover: { line: 'Artwork', controls: [slide('artRound', 'Art corners')] },
    songArt: { name: 'Artwork', controls: [toggle('songArt', 'Show artwork'), slide('artRound')] },
    songWave: { name: 'Waveform', controls: [toggle('hideWaveformComments', 'Comments', false), { kind: 'more', look: 'big' }] },
    songField: { line: 'Comment box', controls: [toggle('songField', 'Comment box')] },
    songComments: { line: 'Comments', controls: [toggle('songComments', 'Comments')] },
    songSide: { line: 'Sidebar', controls: [toggle('songSide', 'Sidebar')] },
  };
  const nameOf = part => PARTS[part].name || PARTS[part].line;
  const optionsByKey = new Map(OPTIONS.map(option => [option.key, option]));
  const optionOf = key => optionsByKey.get(key);
  const isOwn = key => settings[key] !== DEFAULTS[key];

  const node = (tag, name, attributes = {}, ...children) => {
    const element = document.createElement(tag);
    if (name) element.className = name;
    for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
    element.append(...children);
    return element;
  };
  const GLYPHS = {
    heart: 'M8 13.4 3 8.3a3 3 0 0 1 5-3.4 3 3 0 0 1 5 3.4Z', repost: 'M3 9.5V5.4h7M8.4 3.2l2.2 2.2-2.2 2.2M13 6.5v4.1H6M7.6 8.4 5.4 10.6l2.2 2.2',
    share: 'M8 10V2.6M5.4 5.2 8 2.6l2.6 2.6M3.5 9v4h9V9', link: 'M6.8 9.2a2.4 2.4 0 0 0 3.4 0l2-2a2.4 2.4 0 0 0-3.4-3.4l-.8.8M9.2 6.8a2.4 2.4 0 0 0-3.4 0l-2 2a2.4 2.4 0 0 0 3.4 3.4l.8-.8',
    more: 'M3.5 8h.01M8 8h.01M12.5 8h.01', search: 'M7 11.2a4.2 4.2 0 1 0 0-8.4 4.2 4.2 0 0 0 0 8.4ZM10.2 10.2 13.4 13.4',
    list: 'M2.5 4h11M2.5 8h11M2.5 12h11', grid: 'M3 3h4v4H3ZM9 3h4v4H9ZM3 9h4v4H3ZM9 9h4v4H9Z',
    chevron: 'M6.5 4 10.5 8 6.5 12',
    close: 'M4 4l8 8M12 4l-8 8', reset: 'M4.2 5.3A4.8 4.8 0 1 1 3.2 8M4.2 2.6v2.9h2.9', theme: 'M8 2.5a5.5 5.5 0 1 0 0 11ZM8 2.5a5.5 5.5 0 0 1 0 11',
    previous: 'M12 3.5v9L5.5 8ZM4 3.5v9', play: 'M5 3v10l8-5Z', pause: 'M5.5 3.5v9M10.5 3.5v9', next: 'M4 3.5v9L10.5 8ZM12 3.5v9',
  };
  const glyph = name => {
    const holder = node('span', `scl-g scl-g--${name}`, { 'aria-hidden': 'true' });
    holder.innerHTML = `<svg viewBox="0 0 16 16"><path d="${GLYPHS[name]}"/></svg>`;
    return holder;
  };

  // A made-up waveform: threads under a curve with the skin, plain bars without.
  let waveCount = 0;
  function modelWave(seed, played, threads, tall = 1) {
    const random = at => { const value = Math.sin(at * 127.1 + seed * 311.7) * 43758.5453; return value - Math.floor(value); };
    const smooth = at => { const low = Math.floor(at), part = at - low, ease = part * part * (3 - 2 * part); return random(low) * (1 - ease) + random(low + 1) * ease; };
    const shape = share => Math.min(1, share * 14, (1 - share) * 14) * (0.12 + 0.5 * smooth(share * 6 + 3) + 0.5 * smooth(share * 38 + 50) * smooth(share * 9 + 90));
    const peak = Math.max(...Array.from({ length: 200 }, (_, at) => shape(at / 200)));
    const loud = share => shape(share) / peak * 0.94;
    const id = `scl-w${++waveCount}`;
    const stops = `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" x2="800" y1="0" y2="0">
      <stop offset="${played}" stop-color="var(--sclm-lit)"/><stop offset="${played}" stop-color="var(--sclm-unlit)"/></linearGradient>`;
    let art = '';
    if (threads) {
      const count = Math.round(11 * tall);
      for (let line = 0; line < count; line++) {
        const share = line / (count - 1), points = [];
        for (let x = 0; x <= 800; x += 5) {
          const sway = smooth(x / 46 + line * 17) - 0.5;
          const height = Math.max(0, loud(x / 800) * (0.1 + 0.9 * share) + sway * 0.16 * loud(x / 800));
          points.push(`${x} ${(99 - height * 98).toFixed(1)}`);
        }
        art += `<path d="M${points.join('L')}" stroke-width="${(1.1 - share * 0.6).toFixed(2)}" opacity="${(0.95 - share * 0.62).toFixed(2)}"/>`;
      }
      art = `<g fill="none" stroke="url(#${id})" stroke-linejoin="round">${art}</g>`;
    } else {
      for (let x = 0; x < 800; x += 4) { const height = Math.max(2, loud(x / 800) * 98); art += `<path d="M${x} ${100 - height}h2.6v${height}h-2.6z"/>`; }
      art = `<g fill="url(#${id})">${art}</g>`;
    }
    return `<svg viewBox="0 0 800 100" preserveAspectRatio="none" aria-hidden="true">${stops}${art}</svg>`;
  }

  // The size a value has until it is changed.
  function usual(key) {
    if (key === 'artSize') return settings.compact ? 88 : 160;
    if (key === 'waveHeight') return settings.compact ? 40 : 60;
    if (key === 'rowGap') return settings.compact ? 20 : 24;
    if (key === 'artRound') return document.documentElement.matches(HK) || !settings.modern ? 0 : 4;
    if (key === 'gridGap') {
      const tile = settings.gridGap == null && document.querySelector('.badgeList__item .playableTile');
      return Math.min(64, tile ? Math.round(parseFloat(getComputedStyle(tile).marginBottom)) || 0 : 24);
    }
    if (key === 'gridColumns') {
      const now = settings.gridColumns == null ? listInfo()?.perRow : 0;
      return now > 1 ? Math.min(10, Math.max(3, now)) : 6;
    }
    return 14;
  }
  const worth = key => settings[key] ?? usual(key);

  let studio = null;
  function closePanel() { studio?.dialog.close(); }
  function togglePanel(opener) {
    if (studio) { closePanel(); return; }
    updateTokens(true);
    const part = (name, className, ...children) => node('div', `${className} sclm-part`, { 'data-part': name }, ...children);
    // Something that can be switched off: it stays as a faint outline, to be switched on again.
    const shown = (test, element) => { shows.push([element, test]); return element; };
    const shows = [];
    const bar = (width, className = '') => { const line = node('i', `sclm-bar ${className}`); line.style.width = `${width}px`; return line; };
    const waves = [];
    const wave = (seed, played, tall) => { const holder = node('div', 'sclm-wave__art'); waves.push([holder, seed, played, tall]); return holder; };
    const faces = places => shown(() => !settings.hideWaveformComments, node('div', 'sclm-faces', {}, ...places.map(at => { const face = node('i'); face.style.left = `${at}%`; return face; })));
    const cover = tone => { const block = node('div', 'sclm-art__in'); block.style.setProperty('--tone', `${tone}deg`); return block; };

    const row = (index, seed, titleWidth, playing) => node('div', `sclm-row${playing ? ' is-playing' : ''}`, {},
      part('row', 'sclm-row__back'),
      ...(playing ? [shown(() => settings.highlightPlaying, part('playing', 'sclm-mark', node('i', 'sclm-mark__line')))] : []),
      part('art', 'sclm-art', cover(20 + index * 70)),
      node('div', 'sclm-row__body', {},
        node('div', 'sclm-row__head', {}, node('span', 'sclm-play', {}, glyph(playing ? 'pause' : 'play')),
          part('title', 'sclm-title', bar(70 + index * 14, 'sclm-bar--dim'), bar(titleWidth, 'sclm-bar--title'))),
        part('wave', 'sclm-wave', wave(seed, playing ? 0.42 : 0, 1), faces([[12, 31, 58, 77], [22, 49], [8, 66, 71]][index % 3])),
        // Switched off, only the first song shows where the box would be.
        shown(() => !settings.hideCommentBox, part('field', `sclm-field${index ? ' sclm-field--more' : ''}`, node('i', 'sclm-dot'), bar(96, 'sclm-bar--dim'))),
        node('div', 'sclm-row__foot', {}, node('span', 'sclm-chip', {}, glyph('heart')), node('span', 'sclm-chip', {}, glyph('more')),
          part('actions', 'sclm-actions', ...['repost', 'share', 'link'].map(name => node('span', 'sclm-chip', {}, glyph(name)))))));
    const tiles = node('div', 'sclm-tiles', { 'data-part': 'grid' });
    const listTools = active => node('div', 'sclm-switch', {}, ...['list', 'grid'].map(name => {
      const button = node('button', `sclm-switch__one${name === active ? ' is-on' : ''}`, { type: 'button', tabindex: '-1', 'aria-hidden': 'true' }, glyph(name));
      button.addEventListener('click', event => { event.stopPropagation(); show(name); });
      return button;
    }));
    const likes = active => [
      node('div', 'sclm-tabs', {}, bar(58, 'sclm-bar--dim'), node('span', 'sclm-tab is-on', {}, 'Likes'), part('playlists', 'sclm-tab', 'Playlists'), bar(46, 'sclm-bar--dim'), bar(64, 'sclm-bar--dim'), bar(52, 'sclm-bar--dim')),
      node('div', 'sclm-tools', {}, part('bar', 'sclm-tools__back'), node('div', 'sclm-filter', {}, glyph('search')), listTools(active)),
    ];
    const pages = {
      list: node('div', 'sclm-page sclm-page--list', {}, ...likes('list'), node('div', 'sclm-rows', { 'data-part': 'row' }, row(0, 3, 210, true), row(1, 8, 150), row(2, 5, 260), row(3, 12, 180), row(4, 21, 230), row(5, 17, 140), row(6, 9, 200))),
      grid: node('div', 'sclm-page sclm-page--grid', {}, ...likes('grid'), tiles),
      song: node('div', 'sclm-page sclm-page--song', {},
        node('div', 'sclm-hero', {},
          node('div', 'sclm-hero__main', {},
            node('div', 'sclm-hero__head', {}, node('span', 'sclm-play sclm-play--big', {}, glyph('pause')), node('div', '', {}, bar(300, 'sclm-bar--h1'), bar(130, 'sclm-bar--dim'))),
            part('songWave', 'sclm-wave sclm-wave--big', wave(6, 0.36, 2), faces([6, 21, 38, 52, 71, 88])),
            node('div', 'sclm-hero__foot', {}, node('span', 'sclm-chip', {}, glyph('heart')), shown(() => settings.songField, part('songField', 'sclm-field', node('i', 'sclm-dot'), bar(120, 'sclm-bar--dim'))),
              ...['share', 'link', 'repost', 'more'].map(name => node('span', 'sclm-chip', {}, glyph(name))))),
          shown(() => settings.songArt, part('songArt', 'sclm-art sclm-art--song', cover(150)))),
        node('div', 'sclm-columns', {},
          shown(() => settings.songComments, part('songComments', 'sclm-comments', ...[230, 330, 170, 280, 210].map(width => node('div', 'sclm-comment', {}, node('i', 'sclm-dot sclm-dot--big'), node('div', '', {}, bar(90, 'sclm-bar--dim'), bar(width)))))),
          shown(() => settings.songSide, part('songSide', 'sclm-side', node('div', 'sclm-comment', {}, node('i', 'sclm-dot sclm-dot--big'), node('div', '', {}, bar(110), bar(70, 'sclm-bar--dim'))),
            ...[130, 90].map(width => node('div', 'sclm-comment', {}, node('i', 'sclm-square'), node('div', '', {}, bar(width), bar(60, 'sclm-bar--dim')))))))),
    };
    const rail = shown(() => settings.scrubber, part('rail', 'sclm-rail', node('i', 'sclm-rail__line'), ...[6, 29, 58, 81].map(at => { const mark = node('i', 'sclm-rail__year'); mark.style.top = `${at}%`; return mark; }), node('i', 'sclm-rail__now')));
    const model = node('div', 'sclm', { 'aria-hidden': 'true' },
      ...Object.values(pages),
      shown(() => !settings.hideScrollbar || !settings.scrubber, part('scrollbar', 'sclm-scroll', node('i', ''))), rail,
      node('div', 'sclm-head', {}, part('header', 'sclm-head__back'), node('i', 'sclm-logo'), bar(44, 'sclm-bar--dim'), bar(38, 'sclm-bar--dim'), bar(52), node('span', 'sclm-search'),
        shown(() => !settings.hidePromos, part('header', 'sclm-offer', bar(74))), node('i', 'sclm-dot sclm-dot--big')),
      shown(() => !settings.hideFooter, part('footer', 'sclm-foot', ...[40, 56, 34, 62, 48].map(width => bar(width, 'sclm-bar--dim')))),
      part('player', 'sclm-player', ...['previous', 'pause', 'next'].map(glyph), part('playerWave', 'sclm-player__wave', wave(6, 0.36, 0.8)), node('i', 'sclm-square'), node('div', '', {}, bar(56, 'sclm-bar--dim'), bar(92)), glyph('heart')),
    );

    let view = 'list', threadsNow = null, hot = null, chosen = null;
    const button = (className, label, run, ...children) => {
      const element = node('button', className, { type: 'button' }, ...children);
      if (label) { element.setAttribute('aria-label', label); element.title = label; }
      element.addEventListener('click', run);
      return element;
    };
    const views = Object.fromEntries([['list', 'List'], ['grid', 'Grid'], ['song', 'Song page'], ['wave', 'Waveforms']]
      .map(([name, label]) => [name, button('scl-studio__view', '', () => show(name), label)]));

    // The section for the waveforms: all of them, drawn for real. The panel has
    // the sliders of the one that was clicked.
    let tuned = 'big';
    const previews = Object.fromEntries([['big', ['page', 'row']], ['bar', ['bar']]].map(([kind, places]) => {
      const canvases = places.map(place => node('div', `scl-wave__art scl-wave__art--${place}`, { 'data-scl-wave-preview': kind, 'data-at': 0.46 }));
      const frame = node('button', 'scl-wave__view', { type: 'button', 'aria-label': kind === 'big' ? 'Big waveforms' : 'Player' },
        ...canvases.map((canvas, index) => node('span', 'scl-wave__part', {}, node('span', 'scl-wave__name', {}, { page: 'Song page', row: 'List', bar: 'Player' }[places[index]]), kind === 'bar' ? node('span', 'scl-wave__hold', {}, canvas) : canvas)));
      let held = false;
      const move = event => { previewPointer.set(kind, event.clientX); drawPreviews(kind); };
      frame.addEventListener('pointerdown', event => {
        held = event.button === 0;
        if (!held) return;
        frame.setPointerCapture(event.pointerId);
        if (tuned === kind) move(event); else tune(kind);
      });
      frame.addEventListener('pointermove', event => { if (held) move(event); });
      for (const type of ['pointerup', 'pointercancel']) frame.addEventListener(type, () => { held = false; });
      frame.addEventListener('click', () => tune(kind));
      return [kind, { frame, canvases }];
    }));
    const missing = node('p', 'scl-wave__missing', {}, 'Needs SoundCloud Bottom Player Waveform 1.50 or newer.');
    missing.hidden = true;
    const wavePage = node('div', 'scl-wave', {}, previews.big.frame, previews.bar.frame, missing);
    // The Waveform script draws them, once a frame at most. While a slider moves,
    // only the first one follows; the other one is drawn as soon as there is time.
    const previewPointer = new Map(), dirtyPreviews = new Set();
    let drawing = 0, drawingRest = 0, resting = 0;
    function drawOne(canvas, words, at) {
      if (at != null && canvas.getAttribute('data-at') !== at) canvas.setAttribute('data-at', at);
      if (canvas.getAttribute('data-look') !== words) canvas.setAttribute('data-look', words);
      canvas.dispatchEvent(new CustomEvent('scl-wave-preview', { bubbles: true }));
    }
    function drawPreviews(only, moving = false) {
      if (view !== 'wave') return;
      for (const kind of only ? [only] : ['big', 'bar']) dirtyPreviews.add(kind);
      if (drawing || resting) return;
      drawing = requestAnimationFrame(() => {
        drawing = 0;
        const started = performance.now();
        if (view === 'wave' && dialog.isConnected) {
          for (const kind of dirtyPreviews) {
            const { canvases } = previews[kind], words = lookWords(kind), x = previewPointer.get(kind);
            let at;
            if (x != null) {
              const area = canvases[0].getBoundingClientRect();
              if (area.width) at = Math.max(0, Math.min(1, (x - area.left) / area.width)).toFixed(4);
            }
            const [first, ...others] = canvases;
            drawOne(first, words, at);
            if (others.length) clearTimeout(drawingRest);
            const rest = () => { if (dialog.isConnected && view === 'wave') for (const canvas of others) drawOne(canvas, lookWords(kind), at); };
            if (moving && others.length) drawingRest = setTimeout(rest, 260); else rest();
          }
          missing.hidden = previews.big.canvases[0].hasAttribute('data-drawn');
        }
        previewPointer.clear();
        dirtyPreviews.clear();
        // Dense ones take a while to draw: leave the slider as much time in between.
        const took = performance.now() - started;
        if (!moving) return;
        resting = 1;
        requestAnimationFrame(() => setTimeout(() => { resting = 0; if (dirtyPreviews.size) drawPreviews([...dirtyPreviews][0], true); }, Math.min(60, took)));
      });
    }
    function tune(kind) {
      tuned = kind;
      for (const [name, { frame }] of Object.entries(previews)) frame.setAttribute('aria-pressed', String(name === kind));
      if (view === 'wave' && pane?.key !== paneKey()) { fillPanel(); paint(); }
    }

    // Keep navigation and edits independent. Switching views never adds an undo step.
    const panes = new Map(), past = [], future = [];
    let pane = null;
    const paneKey = () => view === 'wave' ? 'wave-' + tuned : view;
    const titles = { list: 'List', grid: 'Grid', song: 'Song page', 'wave-big': 'Song & list', 'wave-bar': 'Player' };
    const groups = {
      list: [
        ['Song rows', ['row', 'title', 'art'], true],
        ['Waveform', ['wave'], true],
        ['Comments & actions', ['field', 'actions']],
        ['Navigation & scrolling', ['bar', 'rail', 'scrollbar', 'playlists']],
        ['Page extras', ['header', 'footer']],
        ['Player', ['player']],
      ],
      grid: [
        ['Grid layout', ['grid', 'cover', 'playing'], true],
        ['Navigation & scrolling', ['bar', 'rail', 'scrollbar', 'playlists'], true],
        ['Page extras', ['header', 'footer']],
        ['Player', ['player']],
      ],
      song: [
        ['Artwork', ['songArt'], true],
        ['Waveform', ['songWave'], true],
        ['Page content', ['songField', 'songComments', 'songSide', 'header'], true],
        ['Player', ['player']],
      ],
    };
    const query = node('input', 'scl-find__input', { type: 'search', autocomplete: 'off', spellcheck: 'false', 'aria-keyshortcuts': 'Control+k Meta+k' });
    const clear = button('scl-find__clear', 'Clear search', () => { filter(''); query.focus(); }, glyph('close'));
    const empty = node('div', 'scl-empty', { role: 'status' });
    const find = node('div', 'scl-find', {}, glyph('search'), query, clear);
    find.addEventListener('click', event => { if (event.target !== query) query.focus(); });
    const targets = ['big', 'bar'].map(kind => button('scl-pick__one', '', () => tune(kind), kind === 'big' ? 'Song & list' : 'Player'));
    const switcher = node('div', 'scl-target', { role: 'group', 'aria-label': 'Edit waveform' }, ...targets);
    const panel = node('div', 'scl-panel', {}, switcher, find, empty);
    function makePane(key) {
      const sections = new Map(), controls = [], keys = new Set(), folders = [];
      const waveMode = view === 'wave';
      const element = node('div', 'scl-panel__pane' + (waveMode ? ' scl-panel__pane--look' : ''), { 'aria-label': titles[key] + ' settings', role: 'region' });
      const make = (control, group, part) => {
        const made = build(control);
        const option = optionOf(control.key);
        const names = control.key ? [control.key] : (control.choices || []).flatMap(([, patch]) => Object.keys(patch));
        for (const name of names) if (name !== 'harkonnen') keys.add(name);
        const text = [group, part && nameOf(part), control.label, option?.label, option?.hint, made.element.textContent,
          ...names.map(name => name.replace(/([A-Z])/g, ' $1'))].join(' ').toLowerCase();
        controls.push({ ...made, text });
        return made.element;
      };
      const section = (part, group) => {
        const { controls: own } = PARTS[part];
        const item = node('section', 'scl-sec', { 'aria-label': nameOf(part) }, ...own.map(control => make(control, group, part)));
        sections.set(part, item);
        item.addEventListener('pointerenter', () => point(part, false));
        item.addEventListener('pointerleave', () => point(null));
        return item;
      };
      function folder(name, contents, open) {
        const start = controls.length;
        const body = node('div', 'scl-folder__body', {}, ...contents());
        const members = controls.slice(start);
        const head = button('scl-folder__head', '', () => {
          if (query.value.trim()) return;
          item.open = !item.open;
          reveal();
        }, glyph('chevron'), name);
        const root = node('div', 'scl-folder', {}, head, body);
        const item = { root, head, body, members, open, reveal };
        function reveal() {
          const searching = !!query.value.trim();
          head.setAttribute('aria-expanded', String(item.open || searching));
          head.disabled = searching;
          body.hidden = !item.open && !searching;
        }
        folders.push(item);
        element.append(root);
        reveal();
      }
      let note;
      if (waveMode) {
        const kind = tuned;
        if (kind === 'big') folder('Presets', () => [make({ kind: 'presets' }, 'Presets looks')], true);
        for (const [name, looks] of LOOK_GROUPS[kind]) {
          folder(name, () => looks.map(look => make(slide(lookKey(kind, look)), name)), name === 'Light');
        }
      } else {
        note = node('p', 'scl-note', {}, 'The New theme is available in dark mode.');
        const theme = section('theme', 'Theme');
        theme.append(note);
        element.append(theme);
        for (const [name, parts, open] of groups[view]) {
          folder(name, () => parts.map(part => section(part, name)), !!open);
        }
      }
      return {
        key, element, sections, folders, controls, keys: [...keys], scroll: 0,
        sync() {
          if (note) note.hidden = document.documentElement.hasAttribute('data-scl-night');
          for (const control of controls) control.sync();
        },
      };
    }
    let searching = false;
    function filter(value) {
      const text = value.trim().toLowerCase(), terms = text.split(/\s+/);
      if (!searching && text) pane.scroll = pane.element.scrollTop;
      searching = !!text;
      query.value = value;
      clear.hidden = !value;
      let matches = 0;
      for (const { text: haystack, element } of pane.controls) {
        const match = !text || terms.every(term => haystack.includes(term));
        element.classList.toggle('scl-filtered', !match);
        if (match && !element.hidden) matches++;
      }
      for (const section of pane.sections.values()) {
        section.hidden = ![...section.children].some(item => !item.classList.contains('scl-note') && !item.classList.contains('scl-filtered') && !item.hidden);
      }
      for (const group of pane.folders) {
        group.root.hidden = !group.members.some(({ element }) => !element.classList.contains('scl-filtered') && !element.hidden);
        group.reveal();
      }
      empty.hidden = !text || matches > 0;
      if (!empty.hidden) empty.textContent = 'No matches in ' + titles[pane.key] + '. Try another term or view.';
      pane.element.scrollTop = text ? 0 : pane.scroll;
    }
    query.addEventListener('input', () => filter(query.value));
    function fillPanel() {
      const key = paneKey();
      if (pane?.key === key) return;
      if (pane) {
        if (!query.value.trim()) pane.scroll = pane.element.scrollTop;
        pane.element.remove();
      }
      query.value = '';
      query.placeholder = 'Search ' + titles[key].toLowerCase() + ' settings';
      query.setAttribute('aria-label', query.placeholder);
      switcher.hidden = view !== 'wave';
      targets.forEach((target, index) => target.setAttribute('aria-pressed', String(index === (tuned === 'big' ? 0 : 1))));
      if (!panes.has(key)) panes.set(key, makePane(key));
      pane = panes.get(key);
      panel.append(pane.element);
      filter('');
    }
    const undoEdit = button('scl-studio__action', 'Undo last change', () => travel(false), 'Undo');
    const redoEdit = button('scl-studio__action', 'Redo change', () => travel(true), 'Redo');
    const reset = button('scl-studio__action scl-reset', '', () => {
      set(Object.fromEntries(pane.keys.map(key => [key, DEFAULTS[key]])), 'reset');
    }, 'Reset view');
    const done = button('scl-studio__done', 'Done', closePanel, 'Done');
    // Under the preview, and only when the browser won't keep the settings.
    const status = node('div', 'scl-caption', { role: 'status' });
    const tag = node('span', 'scl-tag', { 'aria-hidden': 'true' });
    const stage = node('div', 'scl-studio__stage', {}, model, wavePage, tag);
    const preview = node('div', 'scl-preview', {}, stage, status);
    const box = node('div', 'scl-studio__box', {},
      node('div', 'scl-studio__top', {},
        node('div', 'scl-studio__views', { role: 'group', 'aria-label': 'Edit view' }, ...Object.values(views)),
        node('div', 'scl-studio__acts', {}, undoEdit, redoEdit, reset, done)),
      node('div', 'scl-studio__main', {}, preview, panel));
    const dialog = node('dialog', 'scl-studio', { 'aria-label': 'Layout editor' }, box);
    box.tabIndex = -1;

    // Parts of the model and sections of the panel light up together.
    const home = part => (pane?.sections.has(part) ? part : ({ playing: 'row', playerWave: 'player' })[part]);
    const alike = part => model.querySelectorAll(`.sclm-page.is-on .sclm-part[data-part="${part}"], .sclm > [data-part="${part}"], :is(.sclm-head, .sclm-player) > [data-part="${part}"]`);
    function light(className, part) {
      for (const element of box.querySelectorAll(`.${className}`)) element.classList.remove(className);
      if (!part) return;
      for (const element of alike(part)) element.classList.add(className);
      pane.sections.get(home(part))?.classList.add(className);
    }
    function point(part, target) {
      if (hot !== part) { hot = part; light('is-hot', part); }
      tag.classList.toggle('is-on', Boolean(part && target));
      if (!part || !target) return;
      const name = PARTS[part].look && threadsNow ? 'Player waveform' : nameOf(part);
      if (tag.textContent !== name) tag.textContent = name;
      const area = target.getBoundingClientRect(), frame = stage.getBoundingClientRect();
      const left = Math.max(1, Math.min(frame.width - tag.offsetWidth - 1, area.left - frame.left - 5));
      const above = area.top - frame.top - 27;
      tag.style.transform = `translate(${Math.round(left)}px, ${Math.round(above > 1 ? above : Math.min(area.bottom - frame.top + 7, frame.height - 22))}px)`;
    }
    function choose(part) {
      chosen = part;
      light('is-open', part);
      const section = part && pane.sections.get(home(part));
      if (!section) return;
      if (query.value) filter('');
      const group = pane.folders.find(group => group.body.contains(section));
      if (group && !group.open) { group.open = true; group.reveal(); }
      // Bring its section into the panel's view, and the keyboard to its first control.
      const list = matchMedia('(max-height: 539px) and (max-width: 570px)').matches
        ? panel.parentElement : pane.element;
      const at = section.getBoundingClientRect(), area = list.getBoundingClientRect();
      const off = at.top < area.top + 8 ? at.top - area.top - 8 : at.bottom > area.bottom - 28 ? Math.min(at.bottom - area.bottom + 28, at.top - area.top - 8) : 0;
      if (off) list.scrollBy({ top: off, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      section.querySelector('input, .scl-pick__one[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
    // One of each kind gets a dot, to show that it can be clicked.
    function dot() {
      for (const element of model.querySelectorAll('.is-spot')) element.classList.remove('is-spot');
      const seen = new Set(['playing']);
      for (const element of model.querySelectorAll('.sclm-page.is-on .sclm-part, .sclm > .sclm-part, :is(.sclm-head, .sclm-player) > .sclm-part')) {
        const { part: name } = element.dataset;
        if (seen.has(name) || (name === 'header' && settings.hidePromos !== element.classList.contains('sclm-head__back'))) continue;
        seen.add(name);
        element.classList.add('is-spot');
      }
    }

    const SIZES = { artSize: ['--sclm-art', 'px'], waveHeight: ['--sclm-wave', 'px'], titleSize: ['--sclm-title', 'px'], rowGap: ['--sclm-gap', 'px'], artRound: ['--sclm-round', '%'], gridGap: ['--sclm-tiles-gap', 'px'], gridColumns: ['--sclm-columns', ''] };
    const size = key => model.style.setProperty(SIZES[key][0], `${worth(key)}${SIZES[key][1]}`);
    function fillTiles() {
      if (view !== 'grid') return;
      const across = Math.max(3, Math.min(10, Math.round(worth('gridColumns')) || 6));
      const count = across * Math.max(1, Math.ceil((modelHeight - 150) / ((1080 / across) + 50)));
      while (tiles.children.length > count) tiles.lastChild.remove();
      while (tiles.children.length < count) {
        const index = tiles.children.length;
        tiles.append(node('div', `sclm-tile${index === 1 ? ' is-playing' : ''}`, {}, part('grid', 'sclm-tile__back'), part('cover', 'sclm-art', cover(index * 47)),
          ...(index === 1 ? [shown(() => settings.highlightPlaying, part('playing', 'sclm-mark', node('i', 'sclm-mark__line')))] : []), bar(96 - index * 13 % 40), bar(58, 'sclm-bar--dim')));
      }
    }
    let modelHeight = 740;
    function paintFoot() {
      reset.disabled = !pane.keys.some(isOwn);
      reset.title = 'Reset ' + titles[pane.key] + ' settings, including shared controls. Keep the theme.';
      for (const [action, stack, label] of [[undoEdit, past, 'Undo'], [redoEdit, future, 'Redo']]) {
        action.disabled = !stack.length;
        action.title = stack.length ? label + ' ' + stack.at(-1).label : label;
        action.setAttribute('aria-label', action.title);
      }
    }
    function paint() {
      const threads = document.documentElement.matches(HK);
      views.wave.hidden = !threads;
      if (view === 'wave') {
        if (!threads) { show('list'); return; }
        pane.sync();
        paintFoot();
        drawPreviews();
        return;
      }
      for (const key of Object.keys(SIZES)) size(key);
      fillTiles();
      for (const [element, test] of shows) element.classList.toggle('is-off', !test());
      model.classList.toggle('sclm--compact', settings.compact);
      model.classList.toggle('sclm--glow', settings.modern);
      model.classList.toggle('sclm--pinned', settings.listBar);
      model.classList.toggle('sclm--quiet', settings.quietActions && !settings.hideActions);
      model.classList.toggle('sclm--fewer', settings.hideActions);
      const changedTheme = threads !== threadsNow;
      if (changedTheme) { threadsNow = threads; for (const [holder, seed, played, tall] of waves) holder.innerHTML = modelWave(seed, played, threads, tall); }
      pane.sync();
      if (searching && changedTheme) { const at = pane.element.scrollTop; filter(query.value); pane.element.scrollTop = at; }
      paintFoot();
      dot();
      if (hot) light('is-hot', hot);
      if (chosen) light('is-open', chosen);
    }
    function commit(patch) {
      const result = apply(patch);
      if ('highlightPlaying' in patch) markPlaying(); // At once, not at the next look.
      status.textContent = stored ? '' : 'Changes apply to this tab only';
      paint();
      return result;
    }
    function travel(redo) {
      const entry = (redo ? future : past).pop();
      if (!entry) return;
      (redo ? past : future).push(entry);
      commit(redo ? entry.next : entry.previous);
    }
    // Keep a preset audition as one step so Undo restores manual tuning.
    function set(patch, type = 'edit') {
      const names = Object.keys(patch);
      if (names.every(key => settings[key] === patch[key])) { paint(); return; }
      const previous = Object.fromEntries(names.map(key => [key, settings[key]]));
      const last = past.at(-1);
      if (type === 'preset' && last?.type === type && !future.length) {
        last.next = patch;
        if (names.every(key => last.previous[key] === patch[key])) past.pop();
      } else {
        const label = type === 'reset' ? 'reset' : type === 'preset' ? 'preset' : names.length === 1 ? optionOf(names[0])?.label || 'change' : 'change';
        past.push({ type, previous, next: patch, label: titles[pane.key] + ' · ' + label });
        if (past.length > 100) past.shift();
      }
      future.length = 0;
      return commit(patch);
    }
    function show(name) {
      point(null);
      chosen = null;
      light('is-open', null);
      view = name;
      for (const [key, page] of Object.entries(pages)) page.classList.toggle('is-on', key === name);
      for (const [key, tab] of Object.entries(views)) tab.setAttribute('aria-pressed', String(key === name));
      model.classList.toggle('sclm--song', name === 'song');
      stage.classList.toggle('is-wave', name === 'wave');
      fillPanel();
      paint();
    }

    function build(control) {
      if (control.kind === 'pick') {
        const choices = control.choices.map(([label, patch]) => [button('scl-pick__one', '', () => set(patch), label), patch]);
        return { element: node('div', 'scl-pick', { role: 'group', 'aria-label': control.label }, control.label, node('span', 'scl-pick__all', {}, ...choices.map(([one]) => one))), sync() {
          const now = choices.findLast(([, patch]) => Object.entries(patch).every(([key, value]) => settings[key] === value));
          for (const choice of choices) choice[0].setAttribute('aria-pressed', String(choice === now));
        } };
      }
      if (control.kind === 'presets') {
        const isOn = patch => Object.entries(patch).every(([key, value]) => settings[key] === value);
        const choices = PRESETS.map(([name, patch], index) => {
          const art = node('span', 'scl-look__art');
          art.style.backgroundPosition = `${index % 3 * 50}% ${Math.floor(index / 3) * 50}%`;
          return [patch, button('scl-look', '', () => {
            set(patch, 'preset');
          }, art, name)];
        });
        return { element: node('div', 'scl-looks', { role: 'group', 'aria-label': 'Looks' }, ...choices.map(([, one]) => one)), sync() {
          for (const [patch, one] of choices) one.setAttribute('aria-pressed', String(isOn(patch)));
        } };
      }
      if (control.kind === 'more') {
        const more = button('scl-line scl-more', '', () => look(control.look), control.look === 'bar' ? 'Edit player waveform' : 'Edit waveform style', glyph('chevron'));
        return { element: more, sync() { more.hidden = !threadsNow; } };
      }
      const option = optionOf(control.key);
      const caption = control.label || option.label;
      const label = node(control.kind === 'toggle' ? 'label' : 'div', `scl-line scl-line--${control.kind}`, option.hint ? { title: option.hint } : {}, node('span', '', {}, caption));
      const input = node('input', '', control.kind === 'toggle' ? { type: 'checkbox', role: 'switch' } : { type: 'range', min: option.min, max: option.max, step: option.step });
      label.append(input);
      if (control.kind === 'toggle') {
        input.addEventListener('change', () => {
          const value = input.checked === control.on;
          // Compact is a set of sizes: it replaces sizes chosen one by one.
          set(option.key === 'compact' ? { compact: value, artSize: null, waveHeight: null, rowGap: null } : { [option.key]: value });
        });
        return { element: label, sync() { input.checked = Boolean(settings[option.key]) === control.on; } };
      }
      const unit = option.size?.[1] || '';
      const limits = option.min + '–' + option.max + unit + ' in steps of ' + option.step;
      input.setAttribute('aria-label', caption);
      const number = node('input', 'scl-value', { type: 'number', inputmode: 'numeric', min: option.min, max: option.max, step: option.step,
        'aria-label': caption + ' value' + (unit ? ' (' + unit + ')' : ''), title: limits });
      const undo = button('scl-line__undo', 'Reset ' + caption.toLowerCase(), () => set({ [option.key]: DEFAULTS[option.key] }), glyph('reset'));
      label.append(node('span', 'scl-entry', {}, number, unit), undo);
      label.firstChild.addEventListener('click', () => input.focus());
      let old, moving = 0;
      const sync = () => {
        const value = worth(option.key), own = isOwn(option.key);
        if (input.value !== String(value)) input.value = value;
        input.style.setProperty('--p', (value - option.min) / (option.max - option.min));
        input.setAttribute('aria-valuetext', value + unit);
        if (document.activeElement !== number && number.value !== String(value)) number.value = value;
        label.classList.toggle('is-own', own);
        undo.classList.toggle('is-idle', !own);
      };
      number.addEventListener('focus', () => number.select());
      number.addEventListener('keydown', event => {
        if (event.key !== 'Escape' && event.key !== 'Enter') return;
        event.preventDefault();
        if (event.key === 'Escape') number.value = worth(option.key);
        number.blur();
        input.focus({ preventScroll: true });
      });
      number.addEventListener('blur', () => {
        const value = number.valueAsNumber;
        if (Number.isFinite(value) && value !== worth(option.key)) {
          const rounded = option.min + Math.round((value - option.min) / option.step) * option.step;
          set({ [option.key]: Math.min(option.max, Math.max(option.min, rounded)) });
        }
        number.value = worth(option.key);
      });
      input.addEventListener('input', () => {
        if (old === undefined) old = settings[option.key];
        settings[option.key] = Number(input.value);
        sync();
        if (moving) return;
        // Only what this slider changes, once a frame.
        moving = requestAnimationFrame(() => {
          moving = 0;
          if (option.look) drawPreviews(option.look, true);
          else { size(option.key); if (option.key === 'gridColumns') { fillTiles(); dot(); } }
        });
      });
      input.addEventListener('change', () => {
        if (moving) { cancelAnimationFrame(moving); moving = 0; }
        const value = Number(input.value);
        settings[option.key] = old === undefined ? settings[option.key] : old;
        old = undefined;
        set({ [option.key]: value });
      });
      return { element: label, sync };
    }
    // From a waveform in the model or the panel to its sliders.
    function look(kind) {
      tuned = kind;
      show('wave');
      tune(kind);
      targets[kind === 'big' ? 0 : 1].focus({ preventScroll: true });
    }

    const partAt = event => event.target.closest?.('.sclm-part');
    model.addEventListener('pointerover', event => { const target = partAt(event); point(target?.dataset.part || null, target); });
    model.addEventListener('pointerleave', () => point(null));
    model.addEventListener('click', event => {
      const name = partAt(event)?.dataset.part || null;
      if (name && PARTS[name].look && threadsNow) look(PARTS[name].look); else choose(name);
    });
    dialog.addEventListener('pointerdown', event => { if (event.target === dialog) closePanel(); });
    dialog.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing) return;
      const mod = (event.metaKey || event.ctrlKey) && !event.altKey, key = event.key.toLowerCase();
      if (mod && key === 'k') {
        event.preventDefault();
        query.focus(); query.select();
      } else if (key === 'escape' && query.value) {
        event.preventDefault();
        filter(''); query.focus();
      } else if (event.target === query && key === 'enter') {
        const first = [...pane.controls].find(({ element }) => !element.hidden && !element.classList.contains('scl-filtered'))?.element;
        (first?.matches('button') ? first : first?.querySelector('input, button'))?.focus();
        event.preventDefault();
      } else if (mod && (key === 'z' || key === 'y') && event.target !== query && !event.target.matches('.scl-value')) {
        event.preventDefault();
        travel(key === 'y' || event.shiftKey);
      }
    });
    // Keep SoundCloud shortcuts and page scrolling out of the editor.
    for (const type of ['keydown', 'keyup', 'keypress']) dialog.addEventListener(type, event => event.stopPropagation());
    dialog.addEventListener('wheel', event => {
      if (event.ctrlKey) return;
      const list = pane.element;
      const compact = matchMedia('(max-height: 539px) and (max-width: 570px)').matches;
      if (compact && event.target.closest?.('.scl-studio__main')) return;
      if (list.contains(event.target) && list.scrollHeight > list.clientHeight && !event.target.matches?.('.scl-value')) return;
      event.preventDefault();
      if (list.scrollHeight > list.clientHeight && box.contains(event.target)) {
        const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? list.clientHeight : 1;
        list.scrollTop += event.deltaY * unit;
      }
    }, { passive: false });
    const fit = new ResizeObserver(() => {
      if (!stage.clientWidth || !stage.clientHeight) return;
      const scale = stage.clientWidth / 1240;
      modelHeight = Math.round(stage.clientHeight / scale);
      model.style.transform = `scale(${scale})`;
      model.style.height = `${modelHeight}px`;
      point(null);
      fillTiles();
      dot();
      drawPreviews();
    });
    dialog.addEventListener('close', () => {
      fit.disconnect();
      clearTimeout(drawingRest);
      if (drawing) cancelAnimationFrame(drawing);
      dirtyPreviews.clear();
      dialog.remove();
      studio = null;
      opener?.setAttribute('aria-expanded', 'false');
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    });

    document.body.append(dialog);
    studio = { dialog };
    opener?.setAttribute('aria-expanded', 'true');
    tune(tuned);
    show(newPages().some(inside => inside.querySelector('main section h1')) ? 'song' : listInfo()?.perRow > 1 ? 'grid' : 'list');
    dialog.showModal();
    fit.observe(stage);
    box.focus({ preventScroll: true });
  }

  // Changes settings, on the page too.
  async function apply(patch) {
    const changed = new Set(OPTIONS.filter(option => option.key in patch && settings[option.key] !== patch[option.key]).map(option => option.key));
    if (!changed.size) return;
    const resized = OPTIONS.some(option => option.relayout && changed.has(option.key));
    // Keep the same song at the top when songs change height.
    const keep = resized && bar ? listInfo()?.first : null;
    for (const key of changed) settings[key] = patch[key];
    save();
    applyFlags();
    if (changed.has('harkonnen')) updateTokens(true);
    if (changed.has('listBar')) { mountBar(); layoutRail(); }
    if (changed.has('scrubber')) mountRail();
    if (changed.has('hideScrollbar') && document.documentElement.hasAttribute('data-scl-rail')) widthChanged();
    if (OPTIONS.some(option => changed.has(option.key) && (option.song || option.key === 'hideWaveformComments' || option.key === 'artRound'))) dressFrames();
    if (!resized) return;
    await frames(1);
    const api = bridge();
    if (api) api.relayout(); else window.dispatchEvent(new Event('resize'));
    if (keep != null && keep > 0) { await frames(2); await goTo(keep, false); }
  }

  // ===========================================================================
  // Profile menu entry
  // ===========================================================================

  // SoundCloud builds its profile menu each time it opens. Copy its Likes
  // entry so the new one looks the same.
  function addMenuEntry() {
    const link = document.querySelector('.dropdownMenu a[href="/you/likes"], [role="menu"] a[href="/you/likes"]');
    const item = link?.closest('li') || link;
    if (!item?.parentNode || item.parentNode.querySelector(':scope > [data-scl-entry]')) return;
    const entry = item.cloneNode(true);
    entry.setAttribute('data-scl-entry', '');
    entry.removeAttribute('id');
    const anchor = entry.matches('a') ? entry : entry.querySelector('a') || entry;
    anchor.setAttribute('href', '#');
    anchor.removeAttribute('aria-current');
    anchor.classList.remove('active', 'selected', 'm-active');
    anchor.setAttribute('role', 'menuitem');
    anchor.textContent = 'Page layout';
    anchor.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      document.body.dispatchEvent(new MouseEvent('click', { bubbles: true })); // Close SoundCloud's menu.
      const opener = document.querySelector('.header__userNavUsernameButton');
      closePanel();
      togglePanel(opener);
    });
    item.parentNode.append(entry);
  }

  // ===========================================================================
  // Watching the page
  // ===========================================================================

  // SoundCloud builds pages as you move around. Check for the Likes list and
  // the profile menu shortly after the page changes, at most a few times a second.
  let checkTimer = 0;
  function check() {
    checkTimer = 0;
    if (document.hidden) return;
    const nextSection = document.querySelector('.collection__likesSection');
    if (nextSection !== section) {
      section = nextSection;
      stopRestore();
      clearTimeout(filterTimer);
      filterQuery = section?.querySelector(FILTER)?.value.trim() || '';
    }
    syncFilter();
    try { syncSort(); } catch { /* A list can be between views. */ }
    try { mountBar(); } catch { /* Try again on the next change. */ }
    try {
      mountRail();
      if (rail) { layoutRail(); updateRail(listInfo()); }
    } catch { /* Try again on the next change. */ }
    markPlaying();
    try { addMenuEntry(); } catch { /* The menu entry is optional. */ }
  }
  function start() {
    updateTokens(true);
    check();
    // The extension's icon opens and closes the settings too.
    document.addEventListener('scl-settings', event => { event.preventDefault(); if (!studio || event.detail !== 'open') togglePanel(); });
    // The rebuilt pages in their frames: dress new ones, and follow this page's theme and settings.
    watchFrames();
    document.addEventListener('load', event => { if (event.target.localName === 'iframe') watchFrames(); }, true);
    new MutationObserver(records => {
      if (!framesOnPage.length) return;
      for (const { addedNodes } of records) for (const node of addedNodes) {
        if (node.nodeType === 1 && (node.localName === 'iframe' || (node.firstElementChild && node.querySelector('iframe')))) { watchFrames(); return; }
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
    new MutationObserver(dressFrames).observe(document.documentElement, { attributes: true, attributeFilter: ['data-scl', 'data-scl-night'] });
    // Follow dark/light switches outside Likes as well. Ignore style changes
    // from our own token writes and leave the light UI unmodified.
    const themeObserver = new MutationObserver(() => updateTokens(true));
    for (const root of [document.documentElement, document.body]) {
      themeObserver.observe(root, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    }
    // Ignore clocks, hover text and the rail's own DOM. A batch of rows
    // needs updated markers without a new menu or sort pass.
    let rowTimer = 0;
    const hasElement = nodes => {
      for (let i = 0; i < nodes.length; i++) if (nodes[i].nodeType === 1) return true;
      return false;
    };
    const changed = records => {
      if (document.hidden || checkTimer) return;
      for (const record of records) {
        if (!hasElement(record.addedNodes) && !hasElement(record.removedNodes)) continue;
        const target = record.target;
        if (studio?.dialog.contains(target)) continue;
        if (rail && (rail.element.contains(target) || rail.bubble.contains(target))) continue;
        if (playerNode?.contains(target) || target.closest('.playControls')) continue;
        if (target.closest('.lazyLoadingList__list')) {
          if (!rowTimer) rowTimer = setTimeout(() => {
            rowTimer = 0;
            if (document.hidden || checkTimer) return;
            markPlaying();
            if (rail && section?.isConnected) updateRail(listInfo());
          }, 80);
          continue;
        }
        checkTimer = setTimeout(check, 150);
        break;
      }
    };
    new MutationObserver(changed).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      clearTimeout(checkTimer);
      check();
    });
    let resizing = false;
    addEventListener('resize', () => {
      if (resizing) return;
      resizing = true;
      requestAnimationFrame(() => { resizing = false; if (rail) rail.bubbleHalf = 0; updateTokens(true); layoutRail(); refresh(); });
    }, { passive: true });
  }
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start, { once: true });
})(); 
