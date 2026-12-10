const pageNode = document.getElementById('page');
const countNode = document.getElementById('count');
const layerCountNode = document.getElementById('layer-count');
const statusNode = document.getElementById('status');
const listNode = document.getElementById('events');
const searchNode = document.getElementById('search');
const copyButton = document.getElementById('copy');
const clearButton = document.getElementById('clear');

// 历史记录保存在扩展的会话存储中，网页跳转或侧边栏重开后可继续查看。
// 保留最近 500 条，避免持续触发事件时超出 Chrome 的会话存储容量。
const STORAGE_KEY = 'eventViewerState';
const MAX_EVENTS = 500;
let snapshot = null;
let history = [];
// 每个页面文档都有独立游标，记录已读到 dataLayer 的哪个位置，防止轮询和切换标签时重复收录。
let cursors = {};
let droppedCount = 0;
let lastRenderKey = '';
let loading = false;
let readError = '';
let pageLabel = '正在连接当前网页…';
let revision = 0;
let persistQueue = Promise.resolve();

function render() {
  // 搜索只筛选展示内容，不删除已捕获的记录；复制 JSON 时仍可导出全部历史。
  const query = searchNode.value.trim().toLowerCase();
  const entries = history.filter((entry) => entry.name.toLowerCase().includes(query));
  // 页面每 0.8 秒刷新一次。数据未变化时不重建列表，保留用户已经展开的参数面板。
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
    // 页面提供的事件参数一律作为纯文本写入，避免把参数中的 HTML 当成插件界面执行。
    pre.textContent = JSON.stringify(entry.details, null, 2);
    details.append(summary, pre);
    item.append(head, meta, details);
    listNode.append(item);
  }
}

function persist() {
  // 写入按顺序排队，避免“捕获新事件”和“一键清空”接连发生时旧写入覆盖新状态。
  // 每次先复制当前状态，后续状态变化不会改动已经排队的这次写入内容。
  const state = { history: history.slice(), cursors: { ...cursors }, droppedCount };
  persistQueue = persistQueue.then(() => chrome.storage.session.set({ [STORAGE_KEY]: state })).catch((error) => {
    readError = `会话记录保存失败：${error.message || error}`;
    render();
  });
}

async function refresh() {
  // 上一次读取尚未完成时跳过本轮，防止导航期间的旧结果与新结果交错写入。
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
    // 在网页主世界读取 window.dataLayer，才能拿到站点脚本实际写入的事件队列。
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: collectPageEvents
    });
    snapshot = result.result;
    pageLabel = snapshot.title ? `${snapshot.title} · ${snapshot.url}` : snapshot.url;
    // documentId 区分同一标签页的前后两次完整导航；旧页面的历史记录仍留在 history 中。
    const documentKey = `${tab.id}:${result.documentId || snapshot.url}`;
    let cursor = cursors[documentKey] || 0;
    // 若网页重建了 dataLayer 且长度变短，从头读取新的队列；平时只收录游标之后的事件。
    if (snapshot.layerLength < cursor) cursor = 0;
    const newEntries = snapshot.entries.filter((entry) => entry.index >= cursor);
    if (newEntries.length) {
      const capturedAt = Date.now();
      history.push(...newEntries.map((entry) => ({ ...entry, url: snapshot.url, capturedAt })));
      // 超出容量时只移除最早捕获的记录，并保留被移除数量供界面提示。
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
    // 网页跳转中的短暂注入失败、内部页面限制或权限错误只影响本次读取，不清除历史。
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
  // 清空插件保存的历史，但保留当前页面的读取游标，避免下一轮把旧事件重新加入。
  // 网页自身的 dataLayer 不会被修改，后续新触发的事件仍会显示。
  history = [];
  droppedCount = 0;
  revision += 1;
  persist();
  render();
});
copyButton.addEventListener('click', async () => {
  // 导出全部已保存事件及其来源网址，便于跨页面核对；搜索框中的筛选条件不影响导出。
  await navigator.clipboard.writeText(JSON.stringify(history, null, 2));
  const original = copyButton.textContent;
  copyButton.textContent = '已复制';
  setTimeout(() => { copyButton.textContent = original; }, 1200);
});

async function start() {
  // 先恢复会话历史和游标，再开始读取当前页，防止侧边栏重开时重复收录仍在 dataLayer 中的旧事件。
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
