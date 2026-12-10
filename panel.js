const pageNode = document.getElementById('page');
const countNode = document.getElementById('count');
const layerCountNode = document.getElementById('layer-count');
const statusNode = document.getElementById('status');
const listNode = document.getElementById('events');
const searchNode = document.getElementById('search');
const copyButton = document.getElementById('copy');
const clearButton = document.getElementById('clear');

const STORAGE_KEY = 'eventViewerState';
const MAX_EVENTS = 500;
let snapshot = null;
let history = [];
let cursors = {};
let droppedCount = 0;
let lastRenderKey = '';
let loading = false;
let readError = '';
let pageLabel = '正在连接当前网页…';
let revision = 0;
let persistQueue = Promise.resolve();

function render() {
  const query = searchNode.value.trim().toLowerCase();
  const entries = history.filter((entry) => entry.name.toLowerCase().includes(query));
  const renderKey = `${revision}:${query}:${pageLabel}:${readError}:${snapshot?.layerLength || 0}`;
  if (renderKey === lastRenderKey) return;
  lastRenderKey = renderKey;
  listNode.replaceChildren();

  countNode.textContent = String(history.length);
  layerCountNode.textContent = String(snapshot?.layerLength || 0);
  pageNode.textContent = pageLabel;
  statusNode.textContent = readError || (entries.length
    ? `显示 ${entries.length} 条事件（最新在前）${droppedCount ? `；较早的 ${droppedCount} 条已超出保存上限` : ''}`
    : (query ? '没有匹配的事件' : '暂无记录，等待新事件…'));

  for (const entry of entries.slice().reverse()) {
    const item = document.createElement('li');
    item.className = 'event';
    const head = document.createElement('div');
    head.className = 'event-head';
    const name = document.createElement('span');
    name.className = 'event-name';
    name.textContent = entry.name;
    const source = document.createElement('span');
    source.className = 'event-source';
    source.textContent = `${entry.source} #${entry.index + 1}`;
    head.append(name, source);
    const meta = document.createElement('div');
    meta.className = 'event-meta';
    meta.textContent = `${new Date(entry.capturedAt).toLocaleTimeString()} · ${entry.url}`;
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = '查看参数';
    const pre = document.createElement('pre');
    pre.textContent = JSON.stringify(entry.details, null, 2);
    details.append(summary, pre);
    item.append(head, meta, details);
    listNode.append(item);
  }
}

function persist() {
  const state = { history: history.slice(), cursors: { ...cursors }, droppedCount };
  persistQueue = persistQueue.then(() => chrome.storage.session.set({ [STORAGE_KEY]: state })).catch((error) => {
    readError = `会话记录保存失败：${error.message || error}`;
    render();
  });
}

async function refresh() {
  if (loading) return;
  loading = true;
  let tab;
  try {
    [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) throw new Error('请先打开要检查的网页。');
    pageLabel = tab.url || '当前网页';
    if (tab.url && !/^https?:\/\//.test(tab.url)) {
      throw new Error('请切换到普通网页；Chrome 内部页面不可读取。');
    }
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: collectPageEvents
    });
    snapshot = result.result;
    pageLabel = snapshot.title ? `${snapshot.title} · ${snapshot.url}` : snapshot.url;
    const documentKey = `${tab.id}:${result.documentId || snapshot.url}`;
    let cursor = cursors[documentKey] || 0;
    if (snapshot.layerLength < cursor) cursor = 0;
    const newEntries = snapshot.entries.filter((entry) => entry.index >= cursor);
    if (newEntries.length) {
      const capturedAt = Date.now();
      history.push(...newEntries.map((entry) => ({ ...entry, url: snapshot.url, capturedAt })));
      if (history.length > MAX_EVENTS) {
        droppedCount += history.length - MAX_EVENTS;
        history = history.slice(-MAX_EVENTS);
      }
      revision += 1;
    }
    if (cursors[documentKey] !== snapshot.layerLength || newEntries.length) {
      cursors[documentKey] = snapshot.layerLength;
      persist();
    }
    readError = '';
    render();
  } catch (error) {
    snapshot = null;
    const hint = tab?.url && !/^https?:\/\//.test(tab.url)
      ? ''
      : '。请检查扩展程序的网站访问权限';
    readError = `读取失败：${error.message || error}${hint}。`;
    render();
  } finally {
    loading = false;
  }
}

searchNode.addEventListener('input', render);
clearButton.addEventListener('click', () => {
  history = [];
  droppedCount = 0;
  revision += 1;
  persist();
  render();
});
copyButton.addEventListener('click', async () => {
  await navigator.clipboard.writeText(JSON.stringify(history, null, 2));
  const original = copyButton.textContent;
  copyButton.textContent = '已复制';
  setTimeout(() => { copyButton.textContent = original; }, 1200);
});

async function start() {
  try {
    const saved = (await chrome.storage.session.get(STORAGE_KEY))[STORAGE_KEY];
    history = Array.isArray(saved?.history) ? saved.history : [];
    cursors = saved?.cursors || {};
    droppedCount = saved?.droppedCount || 0;
    revision += 1;
  } catch (error) {
    readError = `会话记录读取失败：${error.message || error}`;
  }
  render();
  await refresh();
  setInterval(refresh, 800);
}

start();
