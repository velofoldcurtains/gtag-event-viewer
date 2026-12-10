// This function is serialized into the page's MAIN world by chrome.scripting.
// It reads the current page's dataLayer without modifying the page or sending data.
function collectPageEvents() {
  const layer = Array.isArray(window.dataLayer) ? window.dataLayer : [];
  const entries = [];

  function printable(value) {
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

    if (item[0] === 'event' && typeof item[1] === 'string') {
      entries.push({
        index,
        source: 'gtag',
        name: item[1],
        details: printable(item[2])
      });
    } else if (typeof item.event === 'string') {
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
    layerLength: layer.length,
    entries
  };
}
