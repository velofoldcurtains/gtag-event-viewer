// Chrome 会将此函数序列化后注入网页的主世界，因此函数内部不能依赖侧边栏脚本的变量或闭包。
// 这里只读取当前网页的 dataLayer 并返回快照；不会修改页面数据，也不会向外发送请求。
function collectPageEvents() {
  // 并非所有网页都安装了 Google 埋点。没有 dataLayer 时按空数组处理，让侧边栏正常显示空状态。
  const layer = Array.isArray(window.dataLayer) ? window.dataLayer : [];
  const entries = [];

  function printable(value) {
    // 注入脚本的返回值需要跨执行环境传给扩展。先转成 JSON，避免把页面对象直接带回侧边栏。
    // 对过长参数保留前 12000 个字符；遇到循环引用等无法序列化的值时退回字符串表示。
    if (value == null) return {};
    try {
      const serialized = JSON.stringify(value);
      if (!serialized) return String(value);
      if (serialized.length > 12000) return serialized.slice(0, 12000) + '…';
      return JSON.parse(serialized);
    } catch {
      return String(value);
    }
  }

  for (let index = 0; index < layer.length; index += 1) {
    const item = layer[index];
    if (!item || typeof item !== 'object') continue;

    // gtag('event', 名称, 参数) 通常以类数组对象进入 dataLayer，事件名位于下标 1。
    if (item[0] === 'event' && typeof item[1] === 'string') {
      entries.push({
        index,
        source: 'gtag',
        name: item[1],
        details: printable(item[2])
      });
    } else if (typeof item.event === 'string') {
      // GTM 直接推入的事件是带 event 字段的对象；将名称与其余参数分开，便于侧边栏展示。
      const details = { ...item };
      delete details.event;
      entries.push({
        index,
        source: 'dataLayer',
        name: item.event,
        details: printable(details)
      });
    }
  }

  return {
    url: location.href,
    title: document.title,
    // 使用原始数组长度作为读取游标；即使其中包含配置命令或非事件项，也不会重复扫描旧位置。
    layerLength: layer.length,
    entries
  };
}
