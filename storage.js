const scSaved = new Map();
let scReady = false;
const scWaiting = [];
function whenSaved(start) { if (scReady) start(); else scWaiting.push(start); }

(() => {
  const begin = () => {
    if (scReady) return;
    scReady = true;
    for (const start of scWaiting.splice(0)) start();
  };
  chrome.storage.local.get(null).then(all => {
    for (const [name, value] of Object.entries(all)) if (!scSaved.has(name)) scSaved.set(name, value);
  }).catch(() => { /* bleh */ }).finally(begin);
  setTimeout(begin, 3000);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const [name, change] of Object.entries(changes)) {
      if (scChanged.has(name)) continue;
      if ('newValue' in change) scSaved.set(name, change.newValue); else scSaved.delete(name);
    }
  });
})();

const scChanged = new Set();
let scTimer = 0;
function scWrite() {
  clearTimeout(scTimer);
  scTimer = 0;
  const set = {}, gone = [];
  for (const name of scChanged) if (scSaved.has(name)) set[name] = scSaved.get(name); else gone.push(name);
  scChanged.clear();
  try {
    if (gone.length) chrome.storage.local.remove(gone).catch(() => {});
    if (Object.keys(set).length) chrome.storage.local.set(set).catch(() => {});
  } catch { /* bleh */}
}
function scChange(name) {
  scChanged.add(name);
  if (!scTimer) scTimer = setTimeout(scWrite, 400);
}
addEventListener('pagehide', scWrite);

function GM_getValue(name, fallback) { return scSaved.has(name) ? scSaved.get(name) : fallback; }
function GM_setValue(name, value) { scSaved.set(name, value); scChange(name); }
function GM_deleteValue(name) { scSaved.delete(name); scChange(name); }
function GM_listValues() { return [...scSaved.keys()]; }

function GM_xmlhttpRequest({ url, anonymous, timeout, onload, onerror, ontimeout }) {
  const stop = new AbortController();
  let late = false;
  const timer = setTimeout(() => { late = true; stop.abort(); }, timeout || 15000);
  fetch(url, { credentials: anonymous ? 'omit' : 'include', signal: stop.signal })
    .then(async response => ({ status: response.status, responseText: await response.text(), finalUrl: response.url }))
    .then(onload, () => (late ? ontimeout : onerror)?.())
    .finally(() => clearTimeout(timer));
}

chrome.runtime.onMessage.addListener((message, sender, answer) => {
  if (message?.for !== 'scl-settings') return;
  answer(!document.dispatchEvent(new CustomEvent('scl-settings', { cancelable: true, detail: message.how })));
});
