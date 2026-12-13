let allExtractedImages = [];
let filteredImages = [];
let timeoutTimer = null;
let downloadFolder = 'Patreon_Downloads';
let downloadBusy = false;
let activeAbort = null;
let downloadAborting = false;
let acceptProgress = false;
let suggestedCustomName = '';
let folderPrefsReady = false;
let scanNotice = '';
let pendingPageUrls = [];
let currentPageUrl = '';
let currentTabId = 0;
let refreshInjected = null;

function pageKind(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    const host = parsed.hostname;
    if (host === 'patreon.com' || host.endsWith('.patreon.com')) return 'patreon';
    if (host === 'fantia.jp' || host.endsWith('.fantia.jp')) return 'fantia';
    if (typeof GalleryScan !== 'undefined' && GalleryScan.originMatchPattern(url)) return 'generic';
  } catch (e) {}
  return '';
}

function folderForKind(kind) {
  if (kind === 'fantia') return 'Fantia_Downloads';
  if (kind === 'generic') return 'Gallery_Downloads';
  return 'Patreon_Downloads';
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

const scanBtn = document.getElementById('scan-btn');
const downloadBtn = document.getElementById('download-btn');
const sizeFilter = document.getElementById('size-filter');
const sizeVal = document.getElementById('size-val');
const autoLoadCb = document.getElementById('auto-load-cb');
const folderModeSelect = document.getElementById('folder-mode');
const customFolderInput = document.getElementById('custom-folder-name');
const folderNoteEl = document.getElementById('folder-note');
const folderWarningEl = document.getElementById('folder-warning');
const useShortNameBtn = document.getElementById('use-short-name-btn');
const statusEl = document.getElementById('status');
const progressEl = document.getElementById('download-progress');
const progressLabelEl = document.getElementById('progress-label');
const progressTrackEl = document.getElementById('progress-track');
const progressFillEl = document.getElementById('progress-fill');
const progressFilesEl = document.getElementById('progress-files');
const countEl = document.getElementById('count');
const previewContainer = document.getElementById('preview-container');
const probeBtn = document.getElementById('probe-btn');
const autoLoadRow = document.getElementById('auto-load-row');
const duplicateWarningEl = document.getElementById('duplicate-warning');
const duplicateTitleEl = document.getElementById('duplicate-title');
const duplicateListEl = document.getElementById('duplicate-list');
const duplicateHintEl = document.getElementById('duplicate-hint');
const duplicateSkipBtn = document.getElementById('duplicate-skip-btn');
const duplicateOverwriteBtn = document.getElementById('duplicate-overwrite-btn');
const duplicateForceBtn = document.getElementById('duplicate-force-btn');
const duplicateCancelBtn = document.getElementById('duplicate-cancel-btn');
const abortBtn = document.getElementById('abort-download-btn');
let pendingBatch = null;
let historyCheck = 0;
let checkingHistory = false;

// Load saved filter and auto-load preferences
const savedSize = localStorage.getItem('patreon_min_size') || '400';
sizeFilter.value = savedSize;
sizeVal.innerText = `${savedSize} px`;

chrome.storage.local.get(['autoLoad', 'folderNameMode', 'customFolderName'], (result) => {
  if (result.autoLoad !== undefined) {
    autoLoadCb.checked = result.autoLoad;
  }
  if (!folderPrefsReady) {
    if (result.folderNameMode === 'off' || result.folderNameMode === 'auto' || result.folderNameMode === 'custom') {
      folderModeSelect.value = result.folderNameMode;
    }
    if (typeof result.customFolderName === 'string') {
      customFolderInput.value = result.customFolderName;
    }
  }
  folderPrefsReady = true;
  updateFolderUi();
});

// Reflect site-supported status on the toolbar icon when popup opens
function applyGalleryResult(saved) {
  if (!saved || saved.pageUrl !== currentPageUrl) return;
  allExtractedImages = Array.isArray(saved.result) ? saved.result : [];
  scanNotice = saved.notice || '';
  pendingPageUrls = Array.isArray(saved.pendingUrls) ? saved.pendingUrls.slice() : [];
  updateProbeButton();
  if (!allExtractedImages.length) {
    statusEl.innerText = scanNotice || '未找到可下載的原圖。';
    filteredImages = [];
    previewContainer.style.display = 'none';
    downloadBtn.style.display = 'none';
    updateFolderUi();
    return;
  }
  applyFilterAndRender();
}

function restoreGenericScan(pageUrl) {
  if (!chrome.storage || !chrome.storage.session) return;
  chrome.storage.session.get(['galleryScan'], (data) => {
    const saved = data && data.galleryScan;
    if (!saved || saved.pageUrl !== pageUrl) return;
    if (!saved.at || Date.now() - saved.at > 10 * 60 * 1000) return;
    if (scanBtn.disabled) return;
    applyGalleryResult(saved);
  });
}

chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
  const tab = tabs && tabs[0];
  if (!tab) return;
  noteActiveTab(tab);
  currentPageUrl = tab.url || '';
  const kind = pageKind(tab.url);
  if (kind) downloadFolder = folderForKind(kind);
  autoLoadCb.disabled = kind === 'generic';
  if (autoLoadRow) {
    autoLoadRow.classList.toggle('disabled', kind === 'generic');
    autoLoadRow.title = kind === 'generic' ? '同一相簿的其他分頁會在掃瞄時載入（最多 20 頁）。此選項的自動滾動只用於 Patreon 與 Fantia。' : '';
  }
  const supported = kind === 'patreon' || kind === 'fantia';
  updateFolderUi();
  chrome.runtime.sendMessage({
    type: 'SET_ICON_STATE',
    state: supported ? 'supported' : 'default',
    tabId: tab.id
  });
  if (kind === 'generic') restoreGenericScan(tab.url);
  restoreShortcutScan(tab);
});

if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !changes) return;
    if (changes.galleryScan && changes.galleryScan.newValue) {
      applyGalleryResult(changes.galleryScan.newValue);
    }
    if (changes.shortcutScan && changes.shortcutScan.newValue) {
      showShortcutScan(changes.shortcutScan.newValue, { id: currentTabId, url: currentPageUrl });
    }
  });
}

// Persist size filter setting
sizeFilter.addEventListener('input', () => {
  const minSize = parseInt(sizeFilter.value, 10);
  sizeVal.innerText = `${minSize} px`;
  localStorage.setItem('patreon_min_size', minSize);
  const changed = invalidateDuplicatePrompt();
  applyFilterAndRender();
  if (changed) statusEl.innerText = '篩選條件已變更，請再按一次下載。';
});

// Persist auto-load setting
autoLoadCb.addEventListener('change', () => {
  chrome.storage.local.set({ autoLoad: autoLoadCb.checked });
});

function refreshFolderChoice() {
  const folderChanged = invalidateDuplicatePrompt();
  if (allExtractedImages.length) applyFilterAndRender();
  else updateFolderUi();
  if (folderChanged) statusEl.innerText = '下載資料夾已變更，請再按一次下載。';
}

folderModeSelect.addEventListener('change', () => {
  folderPrefsReady = true;
  chrome.storage.local.set({ folderNameMode: folderModeSelect.value });
  refreshFolderChoice();
});

customFolderInput.addEventListener('input', () => {
  folderPrefsReady = true;
  chrome.storage.local.set({ customFolderName: customFolderInput.value });
  refreshFolderChoice();
});

useShortNameBtn.addEventListener('click', () => {
  if (!suggestedCustomName) return;
  customFolderInput.value = suggestedCustomName;
  chrome.storage.local.set({ customFolderName: suggestedCustomName });
  refreshFolderChoice();
});

function folderOptions() {
  return {
    root: downloadFolder,
    mode: folderModeSelect.value,
    customName: customFolderInput.value,
    today: (typeof DownloadPath !== 'undefined') ? DownloadPath.todayStamp(new Date()) : ''
  };
}

function currentPlan() {
  if (typeof DownloadPath === 'undefined') {
    return {
      ok: true,
      mode: 'off',
      paths: filteredImages.map((img) => downloadFolder + '/' + img.filename),
      folders: filteredImages.map(() => ''),
      preview: '',
      notices: [],
      warnings: ['無法檢查路徑長度，將直接存到下載根目錄。'],
      suggestedCustomName: ''
    };
  }
  return DownloadPath.planDownloadPaths(filteredImages, folderOptions());
}

function updateProbeButton() {
  if (!probeBtn) return;
  if (pendingPageUrls.length) {
    probeBtn.style.display = 'block';
    probeBtn.textContent = '授權並確認其餘 ' + pendingPageUrls.length + ' 個網頁';
  } else {
    probeBtn.style.display = 'none';
  }
}

function updateFolderUi() {
  const mode = folderModeSelect.value;
  customFolderInput.style.display = mode === 'custom' ? 'block' : 'none';
  const plan = currentPlan();
  suggestedCustomName = plan.suggestedCustomName || '';
  const note = [plan.preview].concat(plan.notices || []).filter(Boolean).join('\n');
  folderNoteEl.textContent = note;
  folderWarningEl.textContent = (plan.warnings || []).join('\n');
  folderNoteEl.style.display = note ? 'block' : 'none';
  folderWarningEl.style.display = (plan.warnings || []).length ? 'block' : 'none';
  useShortNameBtn.style.display = suggestedCustomName ? 'block' : 'none';
  const blockDownload = !plan.ok && filteredImages.length > 0;
  if (!downloadBusy) downloadBtn.disabled = blockDownload;
}

function applyScanComplete(msg) {
  if (checkingHistory || pendingBatch) {
    historyCheck += 1;
    pendingBatch = null;
    checkingHistory = false;
    downloadBusy = false;
    if (duplicateWarningEl) duplicateWarningEl.hidden = true;
  }
  if (timeoutTimer) clearTimeout(timeoutTimer);
  scanBtn.disabled = false;

  if (Array.isArray(msg.result)) {
    allExtractedImages = msg.result;

    if (allExtractedImages.length === 0) {
      scanNotice = msg.notice || '';
      pendingPageUrls = Array.isArray(msg.pendingUrls) ? msg.pendingUrls.slice() : [];
      updateProbeButton();
      if (msg.lockedCount) {
        statusEl.innerText = `未找到可下載的圖片。已略過 ${msg.lockedCount} 個尚未解鎖的付費區塊。請先登入 Fantia，且目前的方案必須看得到這些內容。`;
      } else if (msg.notice) {
        statusEl.innerText = msg.notice;
      } else if (pageKind(currentPageUrl) === 'generic') {
        statusEl.innerText = '未找到可下載的原圖。';
      } else {
        statusEl.innerText = "未找到貼文圖片。";
      }
      filteredImages = [];
      previewContainer.style.display = 'none';
      downloadBtn.style.display = 'none';
      updateFolderUi();
      return;
    }

    scanNotice = msg.notice || '';
    pendingPageUrls = Array.isArray(msg.pendingUrls) ? msg.pendingUrls.slice() : [];
    updateProbeButton();
    applyFilterAndRender();
    if (msg.lockedCount) {
      statusEl.innerText += `（已略過 ${msg.lockedCount} 個未解鎖的付費區塊）`;
    }
  } else {
    statusEl.innerText = "掃瞄失敗：解析圖片資料格式錯誤。";
  }
}

function showShortcutScan(saved, tab) {
  const scan = globalThis.ScanCommand;
  if (!scan || typeof scan.popupView !== 'function') return;
  const view = scan.popupView(saved, tab || { id: currentTabId, url: currentPageUrl });
  if (view === 'ignore') return;
  if (view === 'scanning') {
    statusEl.innerText = (saved && saved.text) || '正在初始化掃瞄...';
    if (scanBtn) scanBtn.disabled = true;
    resetTimeoutTimer();
    return;
  }
  if (view === 'needs-permission') {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (scanBtn) scanBtn.disabled = false;
    if (!allExtractedImages.length && saved && saved.text) statusEl.innerText = saved.text;
    return;
  }
  if (view === 'error') {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (scanBtn) scanBtn.disabled = false;
    statusEl.innerText = (saved && saved.text) || '掃瞄失敗：未知錯誤';
    return;
  }
  if (view === 'complete') {
    applyScanComplete({
      result: Array.isArray(saved.result) ? saved.result : [],
      notice: saved.notice || '',
      pendingUrls: Array.isArray(saved.pendingUrls) ? saved.pendingUrls : [],
      lockedCount: saved.lockedCount || 0
    });
  }
}

function restoreShortcutScan(tab) {
  if (!chrome.storage || !chrome.storage.session || typeof chrome.storage.session.get !== 'function') return;
  try {
    chrome.storage.session.get(['shortcutScan'], (data) => {
      void chrome.runtime.lastError;
      showShortcutScan(data && data.shortcutScan, tab);
    });
  } catch (e) {}
}

// Listen for status progress updates and completion messages from content.js
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg) return;

  if (msg.type === 'STATUS_UPDATE') {
    statusEl.innerText = msg.text;
    resetTimeoutTimer();
  } else if (msg.type === 'SCAN_COMPLETE') {
    applyScanComplete(msg);
  }
});

function resetTimeoutTimer() {
  if (timeoutTimer) clearTimeout(timeoutTimer);
  timeoutTimer = setTimeout(() => {
    statusEl.innerText = "掃瞄失敗：回應逾時，請重新整理頁面後再試。";
    scanBtn.disabled = false;
  }, 60000);
}

scanBtn.addEventListener('click', async () => {
  statusEl.innerText = "正在初始化掃瞄...";
  scanBtn.disabled = true;
  resetTimeoutTimer();

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab || !tab.id) {
      throw new Error("無法存取當前分頁。");
    }

    const kind = pageKind(tab.url);
    if (!kind) {
      throw new Error("請先開啟 Patreon、Fantia，或含縮圖的圖庫頁面再執行掃瞄。");
    }
    downloadFolder = folderForKind(kind);
    noteActiveTab(tab);
    currentPageUrl = tab.url || '';
    scanNotice = '';
    pendingPageUrls = [];
    updateProbeButton();

    await chrome.storage.local.set({ autoLoad: autoLoadCb.checked });

    if (kind === 'generic') {
      const pattern = GalleryScan.originMatchPattern(tab.url);
      const has = await chrome.permissions.contains({ origins: [pattern] });
      if (!has) {
        await chrome.windows.create({
          url: chrome.runtime.getURL('permission.html')
            + '?tabId=' + encodeURIComponent(tab.id)
            + '&pageUrl=' + encodeURIComponent(tab.url),
          type: 'popup',
          width: 440,
          height: 340,
          focused: true
        });
        if (timeoutTimer) clearTimeout(timeoutTimer);
        statusEl.innerText = '請在跳出的視窗按「允許並掃瞄」。完成後再開啟這個面板，即可預覽與下載。';
        scanBtn.disabled = false;
        return;
      }
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['gallery-scan.js', 'gallery-content.js']
      });
      return;
    }

    // Inject the scanner; content.js sends 'SCAN_COMPLETE' when done.
    // feed-autoload.js decides when a Patreon feed has actually finished.
    const files = kind === 'fantia' ? ['fantia.js', 'content.js'] : ['feed-autoload.js', 'patreon-media.js', 'content.js'];
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: files
    });
  } catch (err) {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    console.error("Scan error:", err);
    statusEl.innerText = "掃瞄失敗：" + err.message;
    scanBtn.disabled = false;
  }
});

function applyFilterAndRender() {
  if (allExtractedImages.length === 0) return;

  const minSize = parseInt(sizeFilter.value, 10);

  filteredImages = allExtractedImages.filter((img) => {
    if (globalThis.PatreonMedia && typeof PatreonMedia.passesMinSize === 'function') {
      return PatreonMedia.passesMinSize(img, minSize);
    }
    return (img.width === 0 && img.height === 0) || img.width >= minSize || img.height >= minSize;
  });

  statusEl.innerText = `找到 ${allExtractedImages.length} 張，篩選後剩餘 ${filteredImages.length} 張`;
  if (scanNotice) statusEl.innerText += '。' + scanNotice;
  countEl.innerText = filteredImages.length;

  if (filteredImages.length > 0) {
    downloadBtn.style.display = 'block';
  } else {
    downloadBtn.style.display = 'none';
  }

  previewContainer.innerHTML = '';
  previewContainer.style.display = 'block';

  const plan = currentPlan();
  filteredImages.forEach((img, index) => {
    const item = document.createElement('div');
    item.className = 'preview-item';
    const safeUrl = escapeHtml(img.url);
    const safeName = escapeHtml(img.filename);
    const folder = plan.folders && plan.folders[index] ? plan.folders[index] : '';
    const folderLine = folder
      ? `<span class="preview-size">${escapeHtml(downloadFolder + '/' + folder + '/')}</span>`
      : '';
    item.innerHTML = `
      <img src="${safeUrl}" />
      <div class="preview-info">
        <span class="preview-filename" title="${safeName}">${safeName}</span>
        ${folderLine}
        <span class="preview-size">${img.width > 0 ? `${img.width} ×${img.height} px` : '原圖 (未讀取解析度)'}</span>
      </div>
    `;
    previewContainer.appendChild(item);
  });
  updateFolderUi();
}

probeBtn.addEventListener('click', async () => {
  if (!pendingPageUrls.length || !currentPageUrl) return;
  probeBtn.disabled = true;
  try {
    await chrome.storage.session.set({
      galleryProbeRequest: {
        pageUrl: currentPageUrl,
        urls: pendingPageUrls.slice(),
        result: allExtractedImages.slice()
      }
    });
    await chrome.windows.create({
      url: chrome.runtime.getURL('permission.html')
        + '?mode=probe&tabId=' + encodeURIComponent('')
        + '&pageUrl=' + encodeURIComponent(currentPageUrl),
      type: 'popup',
      width: 440,
      height: 340,
      focused: true
    });
    statusEl.innerText = '請在跳出的視窗允許這些網站。確認完成後，這個面板會更新可下載的原圖。';
  } catch (err) {
    statusEl.innerText = '無法開啟授權視窗：' + err.message;
  }
  probeBtn.disabled = false;
});

function noteActiveTab(tab) {
  const nextId = tab && tab.id ? tab.id : 0;
  if (nextId !== currentTabId) refreshInjected = null;
  currentTabId = nextId;
}

// Runs in the Patreon tab, after patreon-media.js is injected. Numeric post
// and media ids are the only values turned into API paths. Signed query
// parameters stay on the download URL and are not written into the popup.
function pageRefreshDownloadUrls(requests) {
  const media = globalThis.PatreonMedia;
  if (!media || typeof media.refreshDownloadUrls !== 'function') {
    return Promise.resolve((requests || []).map(() => ''));
  }
  const rootCache = globalThis.__patreonUrlRefreshCache || (globalThis.__patreonUrlRefreshCache = {});
  function fetchJson(path) {
    if (Object.prototype.hasOwnProperty.call(rootCache, path) && rootCache[path]) {
      return Promise.resolve(rootCache[path]);
    }
    return fetch(path, {
      credentials: 'same-origin',
      headers: { 'Accept': 'application/vnd.api+json' }
    }).then((res) => {
      if (!res.ok) return null;
      return res.json();
    }).then((json) => {
      if (json) rootCache[path] = json;
      return json || null;
    }).catch(() => null);
  }
  return media.refreshDownloadUrls(requests, fetchJson);
}

function startChromeDownload(request) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      const action = request && request.conflictAction === 'overwrite' ? 'overwrite' : 'uniquify';
      const returned = chrome.downloads.download({
        url: request.url,
        filename: request.filename,
        conflictAction: action
      }, (downloadId) => {
        const err = chrome.runtime.lastError;
        if (err) finish({ ok: false, error: err.message || String(err) });
        else if (downloadId == null) finish({ ok: false, error: '下載沒有開始' });
        else finish({ ok: true, id: downloadId });
      });
      // Chrome calls the callback and may also return a promise. Firefox can
      // settle the promise when the callback does not run. The first result wins.
      if (returned && typeof returned.then === 'function') {
        returned.then((downloadId) => {
          if (downloadId == null) finish({ ok: false, error: '下載沒有開始' });
          else finish({ ok: true, id: downloadId });
        }, (err) => {
          finish({ ok: false, error: (err && err.message) || String(err) });
        });
      }
    } catch (e) {
      finish({ ok: false, error: (e && e.message) || String(e) });
    }
  });
}

const DOWNLOAD_BYTE_POLL_MS = 400;

function waitForChromeDownload(id, onUpdate) {
  return new Promise((resolve) => {
    if (id == null) {
      resolve({ ok: false, error: '下載沒有開始' });
      return;
    }
    let settled = false;
    let timer = null;
    let pollTimer = null;
    let lastReceived = null;
    let lastTotal = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (pollTimer) clearInterval(pollTimer);
      try { chrome.downloads.onChanged.removeListener(onChanged); } catch (e) {}
      resolve(result);
    };
    // onChanged omits bytesReceived in Chrome and Firefox. search() is the
    // reliable source for bytes received and total size. Unknown totals
    // (missing or <= 0) are forwarded once; the batch view leaves them blank.
    const publishBytes = (item) => {
      if (settled || typeof onUpdate !== 'function' || !item) return;
      const received = Number(item.bytesReceived);
      const total = Number(item.totalBytes);
      if (!Number.isFinite(received) || !Number.isFinite(total)) return;
      if (received === lastReceived && total === lastTotal) return;
      lastReceived = received;
      lastTotal = total;
      try { onUpdate({ bytesReceived: received, totalBytes: total }); } catch (e) {}
    };
    const lookUp = (fallbackError) => {
      try {
        chrome.downloads.search({ id: id }, (items) => {
          if (settled) return;
          void chrome.runtime.lastError;
          const item = items && items[0];
          if (!item) {
            if (fallbackError) finish({ ok: false, error: fallbackError });
            return;
          }
          publishBytes(item);
          if (item.state === 'complete') finish({ ok: true, mime: item.mime || '' });
          else if (item.state === 'interrupted') finish({ ok: false, error: item.error || fallbackError || 'interrupted' });
          else if (fallbackError) finish({ ok: false, error: fallbackError });
        });
      } catch (e) {
        if (fallbackError) finish({ ok: false, error: fallbackError });
      }
    };
    const onChanged = (delta) => {
      if (!delta || delta.id !== id || settled) return;
      const state = delta.state && delta.state.current;
      if (delta.error && delta.error.current && state !== 'complete') {
        finish({ ok: false, error: String(delta.error.current) });
        return;
      }
      if (state === 'complete' || state === 'interrupted') lookUp(state === 'interrupted' ? 'interrupted' : '');
    };
    try { chrome.downloads.onChanged.addListener(onChanged); } catch (e) {}
    timer = setTimeout(() => lookUp('NETWORK_TIMEOUT'), 120000);
    if (chrome.downloads && typeof chrome.downloads.search === 'function') {
      pollTimer = setInterval(() => lookUp(''), DOWNLOAD_BYTE_POLL_MS);
    }
    lookUp('');
  });
}

function cancelChromeDownload(id) {
  return new Promise((resolve) => {
    if (id == null || !chrome.downloads || typeof chrome.downloads.cancel !== 'function') {
      resolve();
      return;
    }
    try {
      const returned = chrome.downloads.cancel(id, () => {
        void chrome.runtime.lastError;
        resolve();
      });
      if (returned && typeof returned.then === 'function') {
        returned.then(() => resolve(), () => resolve());
      }
    } catch (e) {
      resolve();
    }
  });
}

function discardChromeDownload(id) {
  return new Promise((resolve) => {
    if (id == null || !chrome.downloads) {
      resolve();
      return;
    }
    try {
      chrome.downloads.cancel(id, () => {
        void chrome.runtime.lastError;
        try {
          chrome.downloads.erase({ id: id }, () => {
            void chrome.runtime.lastError;
            resolve();
          });
        } catch (e) {
          resolve();
        }
      });
    } catch (e) {
      resolve();
    }
  });
}

async function refreshPatreonItem(item) {
  if (!item || !item.canRefresh || !currentTabId) return '';
  if (pageKind(currentPageUrl) !== 'patreon') return '';
  try {
    if (!refreshInjected) {
      const tabId = currentTabId;
      refreshInjected = chrome.scripting.executeScript({
        target: { tabId: tabId },
        files: ['patreon-media.js']
      }).catch((err) => {
        if (currentTabId === tabId) refreshInjected = null;
        throw err;
      });
    }
    await refreshInjected;
    const injected = await chrome.scripting.executeScript({
      target: { tabId: currentTabId },
      func: pageRefreshDownloadUrls,
      args: [[{
        mediaId: item.mediaId || '',
        postId: item.postId || '',
        url: item.url || '',
        skipUrls: Array.isArray(item.skipUrls) ? item.skipUrls.slice(0, 8) : []
      }]]
    });
    const row = injected && injected[0] && injected[0].result;
    const fresh = Array.isArray(row) ? row[0] : '';
    return typeof fresh === 'string' ? fresh : '';
  } catch (e) {
    return '';
  }
}

function renderDownloadProgress(progress) {
  if (!progressEl || !progress) return;
  const label = progress.label || progress.text || '';
  const percent = Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)));
  const files = Array.isArray(progress.files) ? progress.files : [];
  progressEl.hidden = false;
  if (progressLabelEl) progressLabelEl.textContent = label;
  if (progressFillEl) progressFillEl.style.width = percent + '%';
  if (progressTrackEl) {
    progressTrackEl.setAttribute('aria-valuenow', String(percent));
    progressTrackEl.setAttribute('aria-valuetext', label);
  }
  if (abortBtn) abortBtn.disabled = !!downloadAborting;
  if (downloadAborting && progressLabelEl) {
    progressLabelEl.textContent = '正在中止下載…';
    if (progressTrackEl) progressTrackEl.setAttribute('aria-valuetext', '正在中止下載…');
  }
  if (progressFilesEl) {
    progressFilesEl.textContent = '';
    if (files.length) {
      const caption = document.createElement('div');
      caption.className = 'progress-caption';
      caption.textContent = '正在下載';
      progressFilesEl.appendChild(caption);
      files.forEach((file) => {
        const row = document.createElement('div');
        row.className = 'progress-file';
        const name = document.createElement('span');
        name.className = 'progress-file-name';
        name.textContent = file && file.name ? file.name : '未命名檔案';
        name.title = name.textContent;
        row.appendChild(name);
        if (file && file.bytes) {
          const bytes = document.createElement('span');
          bytes.className = 'progress-file-bytes';
          bytes.textContent = file.bytes;
          row.appendChild(bytes);
        }
        progressFilesEl.appendChild(row);
      });
    }
  }
  statusEl.textContent = '';
}

function clearDownloadProgress() {
  downloadAborting = false;
  if (progressEl) progressEl.hidden = true;
  if (progressFillEl) progressFillEl.style.width = '0%';
  if (progressTrackEl) {
    progressTrackEl.setAttribute('aria-valuenow', '0');
    progressTrackEl.setAttribute('aria-valuetext', '');
  }
  if (progressFilesEl) progressFilesEl.textContent = '';
  if (progressLabelEl) progressLabelEl.textContent = '';
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error('timeout')), ms);
    promise.then((value) => finish(resolve, value), (err) => finish(reject, err));
  });
}

function chromeCallback(invoke) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (err) reject(err instanceof Error ? err : new Error(String(err && err.message || err)));
      else resolve(value);
    };
    try {
      const returned = invoke((value) => {
        const err = chrome.runtime && chrome.runtime.lastError;
        if (err) finish(new Error(err.message || String(err)));
        else finish(null, value);
      });
      if (returned && typeof returned.then === 'function') {
        returned.then((value) => finish(null, value), (err) => finish(err));
      }
    } catch (e) {
      finish(e);
    }
  });
}

function runHistoryQuery(query) {
  const search = chrome.downloads && chrome.downloads.search;
  if (typeof search !== 'function') return Promise.reject(new Error('downloads.search unavailable'));
  const attempt = (next) => chromeCallback((done) => search.call(chrome.downloads, next, done));
  return attempt(query).catch((err) => {
    if (!query.orderBy) throw err;
    const retry = Object.assign({}, query);
    delete retry.orderBy;
    return attempt(retry);
  });
}

function collectPriorDownloads(items) {
  const historyApi = globalThis.DownloadHistory;
  const leaves = items.map((item) => item.filename || (item.path ? String(item.path).split('/').pop() : ''));
  const queries = historyApi.historyQueries(leaves);
  const history = [];
  const seen = new Set();
  let failed = 0;
  let chain = Promise.resolve();
  queries.forEach((query) => {
    chain = chain.then(() => runHistoryQuery(query).then((batch) => {
      const list = Array.isArray(batch) ? batch : [];
      list.forEach((item) => {
        const id = item && item.id != null ? String(item.id) : String(item && item.filename || '');
        if (!id || seen.has(id)) return;
        seen.add(id);
        history.push(item);
      });
    }).catch(() => {
      failed += 1;
    }));
  });
  return chain.then(() => {
    if (!chrome.storage || !chrome.storage.local) {
      return { history: history, ledger: [], failed: failed > 0 };
    }
    return chromeCallback((done) => chrome.storage.local.get(['downloadLedger'], done)).then((data) => {
      const ledger = data && Array.isArray(data.downloadLedger) ? data.downloadLedger : [];
      return { history: history, ledger: ledger, failed: failed > 0 };
    }).catch(() => ({ history: history, ledger: [], failed: failed > 0 }));
  });
}

function rememberDownloads(items, saved) {
  const historyApi = globalThis.DownloadHistory;
  if (!historyApi || typeof historyApi.ledgerEntry !== 'function' || !Array.isArray(saved) || !saved.length) {
    return Promise.resolve();
  }
  if (!chrome.storage || !chrome.storage.local) return Promise.resolve();
  const additions = [];
  saved.forEach((entry) => {
    const item = items[entry.index];
    if (!item) return;
    const row = historyApi.ledgerEntry(item, entry.path || item.path);
    if (row) additions.push(row);
  });
  if (!additions.length) return Promise.resolve();
  return chromeCallback((done) => chrome.storage.local.get(['downloadLedger'], done)).then((data) => {
    const existing = data && Array.isArray(data.downloadLedger) ? data.downloadLedger : [];
    const next = historyApi.mergeLedger(existing, additions);
    return chromeCallback((done) => chrome.storage.local.set({ downloadLedger: next }, done));
  }).catch(() => {});
}

function hideDuplicateWarning() {
  if (duplicateWarningEl) duplicateWarningEl.hidden = true;
  if (downloadBtn && filteredImages.length) downloadBtn.style.display = 'block';
}

function unlockDownload() {
  downloadBusy = false;
  checkingHistory = false;
  pendingBatch = null;
  hideDuplicateWarning();
  if (scanBtn) scanBtn.disabled = false;
  updateFolderUi();
}

function invalidateDuplicatePrompt() {
  if (!checkingHistory && !pendingBatch) return false;
  historyCheck += 1;
  const hadPrompt = !!pendingBatch;
  checkingHistory = false;
  if (!hadPrompt) return true;
  pendingBatch = null;
  unlockDownload();
  return true;
}

function showDuplicateWarning(model) {
  if (!duplicateWarningEl || !model) return;
  duplicateTitleEl.textContent = model.title || '';
  duplicateHintEl.textContent = model.hint || '';
  duplicateListEl.textContent = '';
  const lines = Array.isArray(model.lines) ? model.lines : [];
  lines.forEach((line) => {
    const row = document.createElement('div');
    row.className = 'duplicate-file';
    const name = document.createElement('div');
    name.className = 'duplicate-name';
    name.textContent = line && line.name ? line.name : '未命名檔案';
    const meta = document.createElement('div');
    meta.className = 'duplicate-meta';
    const bits = [];
    if (line && line.path) bits.push(line.path);
    if (line && line.note) bits.push(line.note);
    meta.textContent = bits.join(' — ');
    row.appendChild(name);
    row.appendChild(meta);
    duplicateListEl.appendChild(row);
  });
  if (model.extraText) {
    const more = document.createElement('div');
    more.className = 'duplicate-meta';
    more.textContent = model.extraText;
    duplicateListEl.appendChild(more);
  }
  duplicateListEl.hidden = !lines.length && !model.extraText;
  if (model.skipLabel) {
    duplicateSkipBtn.hidden = false;
    duplicateSkipBtn.textContent = model.skipLabel;
  } else if (duplicateSkipBtn) {
    duplicateSkipBtn.hidden = true;
  }
  if (model.overwriteLabel && duplicateOverwriteBtn) {
    duplicateOverwriteBtn.hidden = false;
    duplicateOverwriteBtn.textContent = model.overwriteLabel;
  } else if (duplicateOverwriteBtn) {
    duplicateOverwriteBtn.hidden = true;
  }
  duplicateForceBtn.textContent = model.forceLabel || '仍要重新下載';
  duplicateCancelBtn.textContent = model.cancelLabel || '取消';
  duplicateWarningEl.hidden = false;
  if (downloadBtn) downloadBtn.style.display = 'none';
  clearDownloadProgress();
  statusEl.textContent = '';
}

function runBatch(items, skippedCount) {
  const batch = globalThis.DownloadBatch;
  pendingBatch = null;
  checkingHistory = false;
  hideDuplicateWarning();
  if (scanBtn) scanBtn.disabled = false;
  downloadBusy = true;
  acceptProgress = true;
  downloadAborting = false;
  activeAbort = typeof batch.createAbortHandle === 'function' ? batch.createAbortHandle() : null;
  downloadBtn.disabled = true;
  if (abortBtn) abortBtn.disabled = false;
  renderDownloadProgress(batch.describeProgress({
    settled: 0,
    total: items.length,
    failed: 0,
    retrying: false,
    active: []
  }));
  batch.runDownloadBatch(items, {
    concurrency: batch.DEFAULT_CONCURRENCY,
    signal: activeAbort,
    download: startChromeDownload,
    wait: waitForChromeDownload,
    cancel: cancelChromeDownload,
    discard: discardChromeDownload,
    refreshUrl: refreshPatreonItem,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    onProgress: (progress) => {
      if (!acceptProgress) return;
      renderDownloadProgress(progress);
    }
  }).then((result) => {
    acceptProgress = false;
    const aborted = !!(result && result.aborted);
    const remember = rememberDownloads(items, result && result.saved);
    activeAbort = null;
    clearDownloadProgress();
    statusEl.innerText = result && result.text ? result.text : '所有圖片已成功下載！';
    if (skippedCount && globalThis.DownloadHistory && typeof DownloadHistory.withSkipNote === 'function') {
      statusEl.innerText = DownloadHistory.withSkipNote(statusEl.innerText, skippedCount);
    }
    if (!aborted) {
      try {
        chrome.runtime.sendMessage({ type: 'DOWNLOAD_COMPLETE' });
      } catch (e) {}
    }
    withTimeout(Promise.resolve(remember), 3000).finally(() => {
      downloadBusy = false;
      updateFolderUi();
    });
  }).catch((err) => {
    acceptProgress = false;
    activeAbort = null;
    downloadBusy = false;
    clearDownloadProgress();
    const message = err && err.message ? err.message : '未知錯誤';
    statusEl.innerText = '下載失敗：' + message;
    updateFolderUi();
  });
}

if (abortBtn) {
  abortBtn.addEventListener('click', () => {
    if (!activeAbort || activeAbort.aborted) return;
    downloadAborting = true;
    abortBtn.disabled = true;
    if (progressLabelEl) progressLabelEl.textContent = '正在中止下載…';
    activeAbort.abort();
  });
}

function presentDuplicateChoice(items, found, uncertain) {
  const history = globalThis.DownloadHistory;
  if (uncertain) {
    pendingBatch = { items: items, uncertain: true, freshIndexes: new Set(), existingCount: 0 };
    showDuplicateWarning(history.uncertainModel());
    return;
  }
  pendingBatch = {
    items: items,
    uncertain: false,
    freshIndexes: new Set(found.fresh.map((entry) => entry.index)),
    existingCount: found.existing.length,
    existing: found.existing
  };
  showDuplicateWarning(history.warningModel(found));
}

downloadBtn.addEventListener('click', () => {
  if (filteredImages.length === 0 || downloadBusy) return;

  const plan = currentPlan();
  updateFolderUi();
  if (!plan.ok || !plan.paths || plan.paths.length !== filteredImages.length) {
    statusEl.innerText = '資料夾路徑過長，無法儲存。請縮短名稱後再下載。';
    return;
  }

  const batch = globalThis.DownloadBatch;
  const history = globalThis.DownloadHistory;
  if (!batch || typeof batch.runDownloadBatch !== 'function' || !history || typeof history.findDuplicates !== 'function') {
    statusEl.innerText = '下載元件未載入，請重新載入擴充功能後再試。';
    return;
  }

  const kind = pageKind(currentPageUrl);
  const items = filteredImages.map((img, index) => ({
    url: img.url,
    filename: img.filename,
    path: plan.paths[index],
    mediaId: img.mediaId ? String(img.mediaId) : '',
    postId: img.postId ? String(img.postId) : '',
    canRefresh: kind === 'patreon' && !!(img.mediaId || img.postId)
  }));

  const ticket = historyCheck;
  downloadBusy = true;
  checkingHistory = true;
  downloadBtn.disabled = true;
  scanBtn.disabled = true;
  clearDownloadProgress();
  statusEl.innerText = '正在檢查是否已下載…';
  withTimeout(collectPriorDownloads(items), 10000).then((prior) => {
    if (ticket !== historyCheck) {
      unlockDownload();
      statusEl.innerText = '下載資料夾已變更，請再按一次下載。';
      return;
    }
    checkingHistory = false;
    const found = history.findDuplicates(items, prior.history, prior.ledger);
    if (prior.failed && !found.existing.length) {
      presentDuplicateChoice(items, found, true);
      return;
    }
    if (found.existing.length) {
      presentDuplicateChoice(items, found, false);
      return;
    }
    runBatch(items, 0);
  }).catch(() => {
    if (ticket !== historyCheck) {
      unlockDownload();
      statusEl.innerText = '下載資料夾已變更，請再按一次下載。';
      return;
    }
    checkingHistory = false;
    presentDuplicateChoice(items, null, true);
  });
});

duplicateSkipBtn.addEventListener('click', () => {
  const pending = pendingBatch;
  if (!pending || pending.uncertain) return;
  pendingBatch = null;
  const fresh = pending.items.filter((item, index) => pending.freshIndexes.has(index));
  if (!fresh.length) {
    const note = DownloadHistory.nothingNewText(pending.existingCount);
    unlockDownload();
    statusEl.innerText = note;
    return;
  }
  runBatch(fresh, pending.existingCount);
});

duplicateOverwriteBtn.addEventListener('click', () => {
  const pending = pendingBatch;
  if (!pending || pending.uncertain || !globalThis.DownloadHistory) return;
  pendingBatch = null;
  const items = DownloadHistory.applyOverwriteChoice(pending.items, pending.existing);
  runBatch(items, 0);
});

duplicateForceBtn.addEventListener('click', () => {
  const pending = pendingBatch;
  if (!pending) return;
  pendingBatch = null;
  runBatch(pending.items, 0);
});

duplicateCancelBtn.addEventListener('click', () => {
  if (!pendingBatch) return;
  pendingBatch = null;
  unlockDownload();
  statusEl.innerText = '已取消下載。';
});