// Shared batch download decisions for the popup. No DOM and no chrome.* calls.
// Patreon, Fantia, and generic galleries all use this. Patreon can also ask
// for a fresh media URL; the caller decides whether refresh is possible.
//
// chrome.downloads.download's callback fires when a download is queued or
// refused, not when the file is saved. Interruptions (NETWORK_FAILED,
// SERVER_FORBIDDEN, an expired signed URL, and similar) have to be observed
// separately. The status text keeps the raw reason code so a later failure
// is diagnosable, and it never includes the media URL.
//
// While a batch is running, progress names the files in flight and, when the
// caller supplies bytesReceived with a positive totalBytes, the received
// size. Unknown sizes stay blank. Filenames are redacted the same way as
// failure lines. The popup turns that snapshot into the progress bar.
//
// A path Chrome or Firefox rejects (INVALID_FILENAME) is not a dead end:
// the relative path is sanitized per segment first, and one failure is
// tried again under a different safe path. The media URL is not refreshed
// for that error, and the same bad path is not repeated.
//
// Abort (createAbortHandle) stops workers from taking further files and
// asks the caller to cancel downloads still in progress. Files that already
// finished stay in `saved`. The summary counts those as finished and every
// other file in the batch as not downloaded. That summary has no media URL.
// A download the user cancels in the browser, without this handle, is still
// a normal permanent failure.
(function (root) {
  const MAX_ATTEMPTS = 3;
  const DEFAULT_CONCURRENCY = 3;
  const FAILURE_PREVIEW_LIMIT = 6;
  const SUCCESS_TEXT = '所有圖片已成功下載！';

  const INTERRUPT_CODES = [
    'FILE_SECURITY_CHECK_FAILED',
    'SERVER_CROSS_ORIGIN_REDIRECT',
    'NETWORK_INVALID_REQUEST',
    'FILE_NAME_TOO_LONG',
    'NETWORK_DISCONNECTED',
    'FILE_VIRUS_INFECTED',
    'FILE_ACCESS_DENIED',
    'SERVER_UNAUTHORIZED',
    'SERVER_CERT_PROBLEM',
    'SERVER_BAD_CONTENT',
    'SERVER_FORBIDDEN',
    'NETWORK_TIMEOUT',
    'SERVER_NO_RANGE',
    'FILE_TOO_LARGE',
    'FILE_TOO_SHORT',
    'NETWORK_FAILED',
    'SERVER_FAILED',
    'USER_SHUTDOWN',
    'USER_CANCELED',
    'FILE_BLOCKED',
    'FILE_NO_SPACE',
    'FILE_FAILED',
    'CRASH'
  ];

  const LABELS = {
    INVALID_FILENAME: '檔名無法使用',
    FILE_NAME_TOO_LONG: '檔名過長',
    FILE_FAILED: '無法寫入檔案',
    FILE_ACCESS_DENIED: '沒有權限寫入檔案',
    FILE_NO_SPACE: '磁碟空間不足',
    FILE_TOO_LARGE: '檔案過大',
    FILE_TOO_SHORT: '檔案內容不完整',
    FILE_VIRUS_INFECTED: '檔案被安全性檢查阻擋',
    FILE_BLOCKED: '檔案被瀏覽器阻擋',
    FILE_SECURITY_CHECK_FAILED: '安全性檢查失敗',
    NETWORK_FAILED: '網路連線失敗',
    NETWORK_TIMEOUT: '網路逾時',
    NETWORK_DISCONNECTED: '網路已中斷',
    NETWORK_INVALID_REQUEST: '下載網址無效',
    SERVER_FAILED: '伺服器錯誤',
    SERVER_NO_RANGE: '伺服器不支援續傳',
    SERVER_BAD_CONTENT: '伺服器回應的不是圖片',
    SERVER_UNAUTHORIZED: '沒有權限，可能需要重新登入',
    SERVER_FORBIDDEN: '伺服器拒絕存取，連結可能已過期',
    SERVER_CERT_PROBLEM: '憑證錯誤',
    SERVER_CROSS_ORIGIN_REDIRECT: '下載重新導向失敗',
    USER_CANCELED: '下載已取消',
    USER_SHUTDOWN: '瀏覽器關閉，下載中斷',
    CRASH: '下載程序當掉',
    INTERRUPTED: '下載中斷'
  };

  const PERMANENT = {
    INVALID_FILENAME: true,
    FILE_NAME_TOO_LONG: true,
    FILE_FAILED: true,
    FILE_ACCESS_DENIED: true,
    FILE_NO_SPACE: true,
    FILE_TOO_LARGE: true,
    FILE_VIRUS_INFECTED: true,
    FILE_BLOCKED: true,
    FILE_SECURITY_CHECK_FAILED: true,
    USER_CANCELED: true,
    USER_SHUTDOWN: true
  };

  const REFRESHABLE = {
    SERVER_FORBIDDEN: true,
    SERVER_UNAUTHORIZED: true,
    SERVER_FAILED: true,
    SERVER_BAD_CONTENT: true,
    SERVER_NO_RANGE: true,
    SERVER_CERT_PROBLEM: true,
    SERVER_CROSS_ORIGIN_REDIRECT: true,
    NETWORK_FAILED: true,
    NETWORK_TIMEOUT: true,
    NETWORK_DISCONNECTED: true,
    NETWORK_INVALID_REQUEST: true,
    FILE_TOO_SHORT: true,
    CRASH: true,
    INTERRUPTED: true
  };

  function redactSecrets(text) {
    return String(text == null ? '' : text)
      .replace(/([?#&](?:token-hash|token-time|token|expires|signature|sig|jwt|access_token|share_token|auth)=)[^&#\s]*/gi, '$1…')
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '…');
  }

  function classifyDownloadError(message) {
    const raw = String(message == null ? '' : message);
    const upper = raw.toUpperCase();
    let code = '';
    for (let i = 0; i < INTERRUPT_CODES.length; i++) {
      if (upper.indexOf(INTERRUPT_CODES[i]) !== -1) {
        code = INTERRUPT_CODES[i];
        break;
      }
    }
    if (!code && /INVALID\s+FILENAME|非法檔名|ILLEGAL CHARACTERS/.test(upper)) code = 'INVALID_FILENAME';
    if (!code && /INVALID\s+URL/.test(upper)) code = 'NETWORK_INVALID_REQUEST';
    if (!code && /\b403\b|FORBIDDEN/.test(upper)) code = 'SERVER_FORBIDDEN';
    if (!code && /\b401\b|UNAUTHORIZED/.test(upper)) code = 'SERVER_UNAUTHORIZED';
    if (!code && /TIMEOUT|逾時/.test(upper)) code = 'NETWORK_TIMEOUT';
    if (!code && upper.indexOf('INTERRUPTED') !== -1) code = 'INTERRUPTED';
    if (!code) {
      return {
        code: '',
        label: '下載失敗',
        retryable: true,
        refresh: true,
        raw: raw
      };
    }
    return {
      code: code,
      label: LABELS[code] || '下載失敗',
      retryable: !PERMANENT[code],
      refresh: !!REFRESHABLE[code],
      raw: raw
    };
  }

  function planRecovery(info, nextAttempt, item, maxAttempts) {
    const limit = maxAttempts || MAX_ATTEMPTS;
    if (!info || !info.retryable || nextAttempt >= limit) {
      return { action: 'fail', waitMs: 0 };
    }
    const canRefresh = !!(item && item.canRefresh);
    if (canRefresh && info.refresh) {
      return { action: 'refresh', waitMs: 400 * nextAttempt };
    }
    return { action: 'retry', waitMs: 350 * nextAttempt };
  }

  function isHttpUrl(url) {
    try {
      const parsed = new URL(String(url || ''));
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch (e) {
      return false;
    }
  }

  function isNonImageBody(mime) {
    const value = String(mime || '').split(';')[0].trim().toLowerCase();
    if (!value) return false;
    if (value.indexOf('image/') === 0) return false;
    if (value === 'application/octet-stream' || value === 'binary/octet-stream') return false;
    return value === 'text/html'
      || value === 'application/xhtml+xml'
      || value === 'text/plain'
      || value === 'application/json';
  }

  function displayName(item) {
    const name = item && item.filename ? String(item.filename) : '';
    if (name) return name;
    const pathName = item && item.path ? String(item.path).split('/').pop() : '';
    return pathName || '未命名檔案';
  }

  function publicDetail(info) {
    if (!info) return '';
    if (info.code) return info.code;
    const raw = redactSecrets(info.raw || '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    return raw.length > 80 ? raw.slice(0, 77) + '...' : raw;
  }

  function failureLine(fail) {
    const name = redactSecrets(fail && fail.filename ? fail.filename : '未命名檔案');
    const label = redactSecrets(fail && fail.error ? fail.error : '下載失敗');
    const detail = redactSecrets(fail && fail.detail ? fail.detail : '');
    if (detail && detail !== label) return name + '：' + label + '（' + detail + '）';
    return name + '：' + label;
  }

  function failureSummary(failures) {
    const list = Array.isArray(failures) ? failures : [];
    if (!list.length) return '';
    const lines = ['下載結束，有 ' + list.length + ' 個檔案失敗。'];
    const shown = list.slice(0, FAILURE_PREVIEW_LIMIT);
    for (let i = 0; i < shown.length; i++) lines.push(failureLine(shown[i]));
    if (list.length > shown.length) {
      lines.push('以及其他 ' + (list.length - shown.length) + ' 個檔案。');
    }
    return lines.join('\n');
  }

  function progressText(settled, total, retrying) {
    const base = '下載進度：' + settled + ' / ' + total;
    return retrying ? base + '（正在重試）' : base;
  }

  function formatByteCount(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n < 0) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let value = n;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024;
      unit += 1;
    }
    if (unit === 0) return Math.round(value) + ' B';
    const rounded = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
    const shown = String(rounded).replace(/\.0$/, '');
    return shown + ' ' + units[unit];
  }

  function knownByteLine(received, total) {
    const got = Number(received);
    const size = Number(total);
    if (!Number.isFinite(got) || got < 0) return null;
    if (!Number.isFinite(size) || size <= 0) return null;
    const shown = Math.min(got, size);
    return {
      fraction: shown / size,
      text: formatByteCount(shown) + ' / ' + formatByteCount(size)
    };
  }

  function describeProgress(state) {
    const settled = Math.max(0, Number(state && state.settled) || 0);
    const total = Math.max(0, Number(state && state.total) || 0);
    const active = Array.isArray(state && state.active) ? state.active : [];
    let retrying = !!(state && state.retrying);
    let partial = 0;
    const files = [];
    for (let i = 0; i < active.length; i++) {
      const entry = active[i] || {};
      if (entry.retrying) retrying = true;
      const line = knownByteLine(entry.bytesReceived, entry.totalBytes);
      if (line && line.fraction > 0) partial += line.fraction;
      files.push({
        name: redactSecrets(entry.filename || '未命名檔案'),
        bytes: line ? line.text : ''
      });
    }
    let percent = 0;
    if (total > 0) {
      const ratio = Math.max(0, Math.min(1, (settled + partial) / total));
      percent = Math.round(ratio * 100);
      if (settled < total && percent >= 100) percent = 99;
      if (settled >= total) percent = 100;
    }
    const label = progressText(settled, total, retrying);
    return {
      settled: settled,
      total: total,
      failed: Math.max(0, Number(state && state.failed) || 0),
      retrying: retrying,
      percent: percent,
      files: files,
      label: label,
      text: label
    };
  }

  function resultText(failed) {
    if (!failed || !failed.length) return SUCCESS_TEXT;
    return failureSummary(failed);
  }

  function abortText(finished, notDownloaded) {
    const done = Math.max(0, Number(finished) || 0);
    const skipped = Math.max(0, Number(notDownloaded) || 0);
    return '已中止下載。已完成 ' + done + ' 個檔案，未下載 ' + skipped + ' 個。';
  }

  function createAbortHandle() {
    let aborted = false;
    const listeners = [];
    return {
      get aborted() { return aborted; },
      abort: function () {
        if (aborted) return;
        aborted = true;
        const pending = listeners.splice(0, listeners.length);
        for (let i = 0; i < pending.length; i++) {
          try { pending[i](); } catch (e) {}
        }
      },
      onAbort: function (fn) {
        if (typeof fn !== 'function') return;
        if (aborted) {
          try { fn(); } catch (e) {}
          return;
        }
        listeners.push(fn);
      }
    };
  }

  function abortRequested(options) {
    return !!(options && typeof options.isAborted === 'function' && options.isAborted());
  }

  function abortedItem(item) {
    return { ok: false, aborted: true, filename: displayName(item) };
  }

  async function releaseDownload(started, options) {
    if (!started || !started.ok || started.id == null) return;
    if (typeof options.untrack === 'function') {
      try { options.untrack(started.id); } catch (e) {}
    }
    if (typeof options.cancel === 'function') {
      try { await options.cancel(started.id); } catch (e) {}
    }
  }

  function sanitizeDownloadPath(value) {
    const api = root.DownloadPath;
    if (api && typeof api.sanitizeRelativePath === 'function') return api.sanitizeRelativePath(value);
    const text = String(value == null ? '' : value).replace(/\\/g, '/').replace(/^[A-Za-z]:(?=\/)/, '').replace(/^\/+/, '');
    const parts = text.split('/').filter(function (part) {
      return part && part !== '.' && part !== '..';
    });
    return parts.join('/') || 'image.jpg';
  }

  function alternateSafePath(item, current) {
    const api = root.DownloadPath;
    const leafRaw = (item && item.filename) || String(current || '').split('/').pop() || 'image.jpg';
    const leaf = api && typeof api.cleanFilename === 'function' ? api.cleanFilename(leafRaw) : String(leafRaw || 'image.jpg');
    const first = String(current || '').split('/')[0] || 'Downloads';
    const rootName = api && typeof api.sanitizeFolderName === 'function' ? api.sanitizeFolderName(first) : first;
    const postRaw = item && item.postId ? String(item.postId) : '';
    const postSeg = postRaw && api && typeof api.sanitizeFolderName === 'function'
      ? api.sanitizeFolderName(postRaw)
      : postRaw;
    let next = postSeg && postSeg !== 'untitled'
      ? rootName + '/' + postSeg + '/' + leaf
      : rootName + '/' + leaf;
    next = sanitizeDownloadPath(next);
    if (next === current) {
      const dot = leaf.lastIndexOf('.');
      const alt = dot > 0 ? leaf.slice(0, dot) + '_' + leaf.slice(dot) : leaf + '_';
      next = sanitizeDownloadPath(rootName + '/' + alt);
    }
    return next;
  }

  async function runOne(item, options) {
    const opts = options || {};
    const maxAttempts = Math.max(1, Number(opts.maxAttempts) || MAX_ATTEMPTS);
    let url = String(item && item.url || '');
    const overwritePath = confirmedOverwriteTarget(item);
    let conflictAction = overwritePath ? 'overwrite' : 'uniquify';
    let saveAs = overwritePath || sanitizeDownloadPath((item && (item.path || item.filename)) || '');
    let filenameRetried = false;
    const tried = [];
    let lastInfo = classifyDownloadError('下載沒有開始');

    function adoptSafeFilename() {
      if (filenameRetried || !lastInfo || lastInfo.code !== 'INVALID_FILENAME') return false;
      filenameRetried = true;
      const next = alternateSafePath(item, saveAs);
      if (!next || next === saveAs) return false;
      saveAs = next;
      // The fallback folder was not the file the user agreed to replace.
      conflictAction = 'uniquify';
      if (typeof opts.noteRetry === 'function') opts.noteRetry();
      return true;
    }

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      if (abortRequested(opts)) return abortedItem(item);
      if (!isHttpUrl(url)) {
        lastInfo = classifyDownloadError('Invalid URL');
      } else {
        let started = null;
        try {
          started = await opts.download({
            url: url,
            filename: saveAs,
            conflictAction: conflictAction
          });
        } catch (e) {
          started = { ok: false, error: (e && e.message) || String(e) };
        }
        if (tried.indexOf(url) === -1) tried.push(url);
        if (abortRequested(opts)) {
          await releaseDownload(started, opts);
          return abortedItem(item);
        }
        if (!started || !started.ok) {
          lastInfo = classifyDownloadError((started && started.error) || '下載沒有開始');
          if (adoptSafeFilename()) {
            attempt -= 1;
            continue;
          }
        } else {
          if (typeof opts.track === 'function') opts.track(started.id);
          if (abortRequested(opts)) {
            await releaseDownload(started, opts);
            return abortedItem(item);
          }
          let finished = null;
          try {
            finished = await opts.wait(started.id, function (info) {
              if (typeof opts.onBytes !== 'function' || !info) return;
              try { opts.onBytes(info); } catch (e) {}
            });
          } catch (e) {
            finished = { ok: false, error: (e && e.message) || String(e) };
          } finally {
            if (typeof opts.untrack === 'function' && started.id != null) {
              try { opts.untrack(started.id); } catch (e) {}
            }
          }
          const badBody = !!(finished && finished.ok && isNonImageBody(finished.mime));
          if (finished && finished.ok && !badBody) {
            return { ok: true, filename: displayName(item), savedPath: saveAs };
          }
          if (abortRequested(opts)) return abortedItem(item);
          lastInfo = classifyDownloadError(
            badBody ? 'SERVER_BAD_CONTENT' : ((finished && finished.error) || 'interrupted')
          );
          if (!badBody && adoptSafeFilename()) {
            if (started.id && typeof opts.discard === 'function') {
              try { await opts.discard(started.id); } catch (e) {}
            }
            attempt -= 1;
            continue;
          }
          const recoveryNow = planRecovery(lastInfo, attempt + 1, item, maxAttempts);
          const giveUp = recoveryNow.action === 'fail';
          if (started.id && typeof opts.discard === 'function' && (!giveUp || badBody)) {
            try { await opts.discard(started.id); } catch (e) {}
          }
          if (giveUp) break;
          if (typeof opts.noteRetry === 'function') opts.noteRetry();
          if (recoveryNow.waitMs && typeof opts.sleep === 'function') await opts.sleep(recoveryNow.waitMs);
          if (abortRequested(opts)) return abortedItem(item);
          if (recoveryNow.action === 'refresh' && typeof opts.refreshUrl === 'function') {
            await applyRefresh(opts, item, tried, function (next) { url = next; });
          }
          continue;
        }
      }

      if (abortRequested(opts)) return abortedItem(item);
      const recovery = planRecovery(lastInfo, attempt + 1, item, maxAttempts);
      if (recovery.action === 'fail') break;
      if (typeof opts.noteRetry === 'function') opts.noteRetry();
      if (recovery.waitMs && typeof opts.sleep === 'function') await opts.sleep(recovery.waitMs);
      if (abortRequested(opts)) return abortedItem(item);
      if (recovery.action === 'refresh' && typeof opts.refreshUrl === 'function') {
        await applyRefresh(opts, item, tried, function (next) { url = next; });
      }
    }

    if (abortRequested(opts)) return abortedItem(item);
    return {
      ok: false,
      filename: displayName(item),
      error: lastInfo.label,
      detail: publicDetail(lastInfo)
    };
  }

  async function applyRefresh(opts, item, tried, assign) {
    let fresh = '';
    try {
      fresh = await opts.refreshUrl(Object.assign({}, item, {
        url: tried.length ? tried[tried.length - 1] : (item && item.url) || '',
        skipUrls: tried.slice()
      }));
    } catch (e) {
      fresh = '';
    }
    if (typeof fresh === 'string' && fresh && tried.indexOf(fresh) === -1 && isHttpUrl(fresh)) {
      assign(fresh);
    }
  }

  async function runDownloadBatch(items, deps) {
    const options = deps || {};
    const list = Array.isArray(items) ? items : [];
    const concurrency = Math.max(1, Number(options.concurrency) || DEFAULT_CONCURRENCY);
    const failed = [];
    const saved = [];
    let settled = 0;
    const active = new Map();
    const inflight = new Set();

    function isAborted() {
      return !!(options.signal && options.signal.aborted);
    }

    function cancelId(id) {
      inflight.delete(id);
      if (typeof options.cancel !== 'function') return;
      try {
        const pending = options.cancel(id);
        if (pending && typeof pending.then === 'function') pending.catch(function () {});
      } catch (e) {}
    }

    if (options.signal && typeof options.signal.onAbort === 'function') {
      options.signal.onAbort(function () {
        Array.from(inflight).forEach(cancelId);
      });
    }

    function emit() {
      if (isAborted()) return;
      if (typeof options.onProgress !== 'function') return;
      const current = [];
      active.forEach(function (entry) {
        current.push({
          filename: entry.filename,
          bytesReceived: entry.bytesReceived,
          totalBytes: entry.totalBytes,
          retrying: entry.retrying
        });
      });
      options.onProgress(describeProgress({
        settled: settled,
        total: list.length,
        failed: failed.length,
        active: current
      }));
    }

    function abortableSleep(ms) {
      let timer = null;
      let settledSleep = false;
      return new Promise(function (resolve) {
        const finish = function () {
          if (settledSleep) return;
          settledSleep = true;
          if (timer) clearTimeout(timer);
          resolve();
        };
        const base = typeof options.sleep === 'function' ? options.sleep(ms) : null;
        if (base && typeof base.then === 'function') base.then(finish, finish);
        else timer = setTimeout(finish, Number(ms) || 0);
        if (options.signal && typeof options.signal.onAbort === 'function') {
          options.signal.onAbort(finish);
        }
      });
    }

    function abortableWait(id, onUpdate) {
      const waiting = options.wait(id, onUpdate);
      if (!options.signal || typeof options.signal.onAbort !== 'function') return waiting;
      return new Promise(function (resolve) {
        let settledWait = false;
        const finish = function (value) {
          if (settledWait) return;
          settledWait = true;
          resolve(value || { ok: false, error: 'USER_CANCELED' });
        };
        Promise.resolve(waiting).then(
          function (value) { finish(value); },
          function (err) { finish({ ok: false, error: (err && err.message) || String(err) }); }
        );
        options.signal.onAbort(function () {
          finish({ ok: false, error: 'USER_CANCELED' });
        });
      });
    }

    if (!list.length) {
      return { ok: true, failed: [], succeeded: 0, saved: [], text: SUCCESS_TEXT };
    }

    if (isAborted()) {
      return {
        ok: false,
        aborted: true,
        failed: [],
        succeeded: 0,
        saved: [],
        finished: 0,
        notDownloaded: list.length,
        text: abortText(0, list.length)
      };
    }

    emit();
    let cursor = 0;

    async function worker() {
      while (cursor < list.length) {
        if (isAborted()) return;
        const index = cursor;
        const item = list[index];
        cursor += 1;
        const entry = {
          filename: displayName(item),
          bytesReceived: 0,
          totalBytes: 0,
          retrying: false
        };
        active.set(index, entry);
        emit();
        const outcome = await runOne(item, Object.assign({}, options, {
          isAborted: isAborted,
          track: function (id) {
            if (id == null) return;
            inflight.add(id);
          },
          untrack: function (id) { inflight.delete(id); },
          sleep: abortableSleep,
          wait: abortableWait,
          noteRetry: function () {
            entry.retrying = true;
            emit();
          },
          onBytes: function (info) {
            const received = Number(info && info.bytesReceived);
            const fileTotal = Number(info && info.totalBytes);
            if (!Number.isFinite(received) || received < 0) return;
            if (!Number.isFinite(fileTotal) || fileTotal <= 0) return;
            const shown = Math.min(received, fileTotal);
            if (shown === entry.bytesReceived && fileTotal === entry.totalBytes) return;
            entry.bytesReceived = shown;
            entry.totalBytes = fileTotal;
            emit();
          }
        }));
        active.delete(index);
        settled += 1;
        if (outcome && outcome.ok) {
          saved.push({
            index: index,
            filename: outcome.filename,
            path: outcome.savedPath || savePathOf(item)
          });
        } else if (!outcome || !outcome.aborted) {
          if (!isAborted()) {
            failed.push({
              filename: outcome && outcome.filename,
              error: outcome && outcome.error,
              detail: outcome && outcome.detail
            });
          }
        }
        emit();
      }
    }

    const workers = [];
    const pool = Math.min(concurrency, list.length);
    for (let i = 0; i < pool; i++) workers.push(worker());
    await Promise.all(workers);

    if (isAborted()) {
      const finished = saved.length;
      return {
        ok: false,
        aborted: true,
        failed: failed,
        succeeded: finished,
        saved: saved,
        finished: finished,
        notDownloaded: list.length - finished,
        text: abortText(finished, list.length - finished)
      };
    }

    return {
      ok: failed.length === 0,
      failed: failed,
      succeeded: list.length - failed.length,
      saved: saved,
      text: resultText(failed)
    };
  }

  function savePathOf(item) {
    return sanitizeDownloadPath((item && (item.path || item.filename)) || '');
  }

  function confirmedOverwriteTarget(item) {
    if (!item || item.conflictAction !== 'overwrite') return '';
    let text = String(item.path || '').replace(/\\/g, '/');
    text = text.replace(/^[A-Za-z]:(?=\/)/, '').replace(/^\/+/, '');
    const rawParts = text.split('/');
    if (rawParts.some(function (part) { return part === '..'; })) return '';
    const parts = rawParts.filter(function (part) {
      return part && part !== '.';
    });
    if (parts.length < 2) return '';
    const rootName = parts[0];
    if (rootName !== 'Patreon_Downloads' && rootName !== 'Fantia_Downloads' && rootName !== 'Gallery_Downloads') {
      return '';
    }
    return parts.join('/');
  }

  root.DownloadBatch = {
    MAX_ATTEMPTS: MAX_ATTEMPTS,
    DEFAULT_CONCURRENCY: DEFAULT_CONCURRENCY,
    SUCCESS_TEXT: SUCCESS_TEXT,
    redactSecrets: redactSecrets,
    classifyDownloadError: classifyDownloadError,
    planRecovery: planRecovery,
    failureSummary: failureSummary,
    progressText: progressText,
    describeProgress: describeProgress,
    resultText: resultText,
    abortText: abortText,
    createAbortHandle: createAbortHandle,
    isNonImageBody: isNonImageBody,
    runDownloadBatch: runDownloadBatch
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
