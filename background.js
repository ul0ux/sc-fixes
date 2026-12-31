const ask = (id, how) => chrome.tabs.sendMessage(id, { for: 'scl-settings', how }, { frameId: 0 }).catch(() => false);
let busy = false;

chrome.action.onClicked.addListener(async tab => {
  if (busy) return;
  busy = true;
  try {
    if (await ask(tab.id, 'toggle')) return;
    const others = (await chrome.tabs.query({})).filter(other => other.id !== tab.id)
      .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
    for (const other of others) {
      if (!await ask(other.id, 'open')) continue;
      await chrome.tabs.update(other.id, { active: true });
      await chrome.windows.update(other.windowId, { focused: true });
      return;
    }
    const made = await chrome.tabs.create({ url: 'https://soundcloud.com/you/likes', index: tab.index + 1, windowId: tab.windowId });
    for (let i = 0; i < 60; i++) {
      await new Promise(done => setTimeout(done, 250));
      if (await ask(made.id, 'open')) return;
    }
  } catch { } finally { busy = false; }
});
