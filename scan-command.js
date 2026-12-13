// Decides how a user-defined commands shortcut starts the same page scan the
// popup runs, and how the popup shows that scan later. No DOM and no chrome.*
// calls. The background owns injection; this file only classifies the page,
// names the scripts, and stores a result the popup can read. Media URLs stay
// on the image records so a later download can use them. Status text is
// redacted and is not a log.
(function (root) {
  const COMMAND_NAME = 'start-scan';
  const DESCRIPTION = '掃瞄目前頁面的圖片';
  const TTL_MS = 10 * 60 * 1000;
  const FILES = {
    fantia: ['fantia.js', 'content.js'],
    generic: ['gallery-scan.js', 'gallery-content.js'],
    patreon: ['feed-autoload.js', 'patreon-media.js', 'content.js']
  };

  function redact(text) {
    return String(text == null ? '' : text)
      .replace(/([?#&](?:token-hash|token-time|token|expires|signature|sig|jwt|access_token|share_token|auth)=)[^&#\s]*/gi, '$1…')
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '…');
  }

  function pageKind(url) {
    if (!url) return '';
    try {
      const parsed = new URL(url);
      const host = parsed.hostname;
      if (host === 'patreon.com' || host.endsWith('.patreon.com')) return 'patreon';
      if (host === 'fantia.jp' || host.endsWith('.fantia.jp')) return 'fantia';
      const scan = root.GalleryScan;
      if (scan && typeof scan.originMatchPattern === 'function' && scan.originMatchPattern(url)) return 'generic';
    } catch (e) {}
    return '';
  }

  function filesForKind(kind) {
    const files = FILES[kind];
    return files ? files.slice() : null;
  }

  function emptyState(tab) {
    return {
      tabId: tab && tab.id ? tab.id : 0,
      pageUrl: tab && tab.url ? String(tab.url) : '',
      status: 'scanning',
      text: '正在初始化掃瞄...',
      result: [],
      notice: '',
      pendingUrls: [],
      lockedCount: 0,
      at: Date.now()
    };
  }

  function noteStatus(state, text) {
    const next = Object.assign({}, state || emptyState(null));
    next.status = 'scanning';
    next.text = redact(text || next.text || '');
    next.at = Date.now();
    return next;
  }

  function noteComplete(state, msg) {
    const next = Object.assign({}, state || emptyState(null));
    const body = msg || {};
    next.status = 'complete';
    next.result = Array.isArray(body.result) ? body.result : [];
    next.notice = redact(body.notice || '');
    next.pendingUrls = Array.isArray(body.pendingUrls) ? body.pendingUrls : [];
    next.lockedCount = Number(body.lockedCount) || 0;
    next.text = '';
    next.at = Date.now();
    return next;
  }

  function noteError(state, message) {
    const next = Object.assign({}, state || emptyState(null));
    next.status = 'error';
    next.text = '掃瞄失敗：' + redact(message || '未知錯誤');
    next.at = Date.now();
    return next;
  }

  function noteNeedsPermission(state) {
    const next = Object.assign({}, state || emptyState(null));
    next.status = 'needs-permission';
    next.text = '請在跳出的視窗按「允許並掃瞄」。完成後再開啟這個面板，即可預覽與下載。';
    next.at = Date.now();
    return next;
  }

  function matches(saved, tab, now) {
    if (!saved || !tab || !tab.id) return false;
    const at = Number(saved.at) || 0;
    const clock = Number(now) || Date.now();
    if (!at || clock - at > TTL_MS) return false;
    if (Number(saved.tabId) !== Number(tab.id)) return false;
    if (saved.pageUrl && tab.url && saved.pageUrl !== tab.url) return false;
    return true;
  }

  function popupView(saved, tab, now) {
    if (!matches(saved, tab, now)) return 'ignore';
    if (saved.status === 'scanning' || saved.status === 'complete' || saved.status === 'error' || saved.status === 'needs-permission') {
      return saved.status;
    }
    return 'ignore';
  }

  root.ScanCommand = {
    COMMAND_NAME: COMMAND_NAME,
    DESCRIPTION: DESCRIPTION,
    TTL_MS: TTL_MS,
    redact: redact,
    pageKind: pageKind,
    filesForKind: filesForKind,
    emptyState: emptyState,
    noteStatus: noteStatus,
    noteComplete: noteComplete,
    noteError: noteError,
    noteNeedsPermission: noteNeedsPermission,
    matches: matches,
    popupView: popupView
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
