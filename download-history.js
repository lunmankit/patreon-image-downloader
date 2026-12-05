// Decides which planned files were already downloaded, before a batch saves.
// No DOM and no chrome.* calls. Popup asks chrome.downloads.search and reads
// the local ledger, then passes both lists here.
//
// A file counts as already downloaded only when a completed browser download
// or a ledger row from a previous successful save matches it. Interrupted
// downloads do not count. The popup shows the match and waits; nothing is
// saved again until the user skips the duplicates or chooses to download again.
//
// Matching is deliberately wider than an exact relative path, because a later
// run may sanitize, shorten, or fall back to a post-id folder:
//   1. Same relative path under Patreon_Downloads, Fantia_Downloads, or
//      Gallery_Downloads (a browser "file (1)" suffix still counts).
//   2. Same Patreon media id, or the same content key. Content keys are a
//      32-hex Patreon file hash, a Patreon /file identity (h, m, i only), or
//      an http(s) URL with signed query parameters and JWT-like path segments
//      removed. Two renditions of one Patreon file share a hash. A hash key
//      and a /file key are not treated as different files.
//   3. Same leaf filename when the folders only differ by separators, a
//      shortened title, or the post-id folder used after INVALID_FILENAME.
//      The same leaf in two different posts does not match. A flat file and a
//      per-post folder match when the post id agrees, the content key agrees,
//      or the leaf name is specific (not image_001 / Title_001).
//
// Signed query values and JWT segments are never returned for the popup.
(function (root) {
  const ROOTS = ['Patreon_Downloads', 'Fantia_Downloads', 'Gallery_Downloads'];
  const PREVIEW_LIMIT = 8;
  const LEDGER_LIMIT = 4000;
  const LEAF_CHUNK = 10;
  const VOLATILE_QUERY = /^(token-hash|token-time|token|expires|signature|sig|jwt|access_token|share_token|auth)$/i;
  const SECRET_QUERY = /token|signature|sig|jwt|auth|expires/i;

  const REASONS = {
    'same-path': '路徑相同',
    'same-media': '同一張圖片（媒體 ID 相同）',
    'same-image': '同一張圖片，儲存位置不同',
    'same-post': '同一篇貼文的相同檔名，資料夾不同',
    'same-name': '檔名相同，資料夾名稱略有不同',
    'post-folder': '檔名相同，先前存在貼文 ID 資料夾',
    'same-leaf': '檔名相同，只是資料夾不同'
  };

  function cleanLeaf(name) {
    const api = root.DownloadPath;
    const raw = String(name == null ? '' : name);
    if (api && typeof api.cleanFilename === 'function') return api.cleanFilename(raw);
    return raw.replace(/[\\/:*?"<>|]/g, '_').trim() || 'image.jpg';
  }

  function sanitizeRelative(input) {
    const api = root.DownloadPath;
    if (api && typeof api.sanitizeRelativePath === 'function') return api.sanitizeRelativePath(input);
    return String(input == null ? '' : input).replace(/\\/g, '/').replace(/^\/+/, '');
  }

  function redact(text) {
    const api = root.DownloadBatch;
    if (api && typeof api.redactSecrets === 'function') return api.redactSecrets(text);
    return String(text == null ? '' : text)
      .replace(/([?#&](?:token-hash|token-time|token|expires|signature|sig|jwt|access_token|share_token|auth)=)[^&#\s]*/gi, '$1…')
      .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '…');
  }

  function canonicalRoot(name) {
    const text = String(name || '');
    for (let i = 0; i < ROOTS.length; i++) {
      if (ROOTS[i].toLowerCase() === text.toLowerCase()) return ROOTS[i];
    }
    return '';
  }

  function looseKey(name) {
    return String(name == null ? '' : name)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  function extensionOf(filename) {
    const match = String(filename || '').match(/(\.[A-Za-z0-9]{1,8})$/);
    return match ? match[1] : '';
  }

  function looseLeaf(name) {
    const cleaned = String(cleanLeaf(name) || '').toLowerCase();
    const ext = extensionOf(cleaned).toLowerCase();
    let base = ext ? cleaned.slice(0, -ext.length) : cleaned;
    base = base.replace(/ \(\d+\)$/, '');
    base = base.replace(/[~_ ]+/g, '');
    return base + ext;
  }

  function isDistinctiveLeaf(name) {
    const cleaned = String(cleanLeaf(name) || '').toLowerCase();
    const ext = extensionOf(cleaned);
    let base = ext ? cleaned.slice(0, -ext.length) : cleaned;
    base = base.replace(/ \(\d+\)$/, '');
    if (!base || base.length < 8) return false;
    if (/^(image|img|photo|picture|untitled|patreon_media|fantia)[_-]?\d{0,4}$/.test(base)) return false;
    if (/_\d{3}$/.test(base)) return false;
    return true;
  }

  function fileHash(url) {
    const path = String(url || '').split('?')[0];
    const parts = path.split('/');
    for (let i = parts.length - 1; i >= 0; i--) {
      if (/^[a-f0-9]{32}$/i.test(parts[i])) return parts[i].toLowerCase();
    }
    return '';
  }

  function numericParam(params, key) {
    const value = params.get(key) || '';
    return /^\d+$/.test(value) ? value : '';
  }

  function contentKey(url) {
    const value = String(url || '');
    if (!value) return '';
    const hash = fileHash(value);
    if (hash) return 'hash:' + hash;
    let parsed;
    try {
      parsed = new URL(value);
    } catch (e) {
      return '';
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    if (/\/file$/i.test(parsed.pathname) && /(^|\.)patreon\.com$/i.test(parsed.hostname)) {
      const h = numericParam(parsed.searchParams, 'h');
      const m = numericParam(parsed.searchParams, 'm');
      const i = numericParam(parsed.searchParams, 'i');
      if (h || m || i) return 'file:' + h + ':' + m + ':' + i;
    }
    const segments = parsed.pathname.split('/').filter((segment) => {
      return segment && !/^eyJ[A-Za-z0-9_-]{8,}(?:\.|$)/.test(segment);
    });
    if (!segments.length) return '';
    const stable = [];
    parsed.searchParams.forEach((paramValue, key) => {
      if (VOLATILE_QUERY.test(key) || SECRET_QUERY.test(key)) return;
      if (/^eyJ[A-Za-z0-9_-]{8,}/.test(paramValue)) return;
      stable.push(encodeURIComponent(key) + '=' + encodeURIComponent(paramValue));
    });
    stable.sort();
    return 'url:' + parsed.origin + '/' + segments.map(encodeURIComponent).join('/')
      + (stable.length ? '?' + stable.join('&') : '');
  }

  function postIdFromUrl(url) {
    const fromPath = String(url || '').match(/\/p\/post\/(\d+)(?:\/|$)/i);
    if (fromPath) return fromPath[1];
    try {
      const parsed = new URL(String(url || ''));
      return numericParam(parsed.searchParams, 'h') || numericParam(parsed.searchParams, 'post_id');
    } catch (e) {
      return '';
    }
  }

  function mediaIdFromUrl(url) {
    try {
      const parsed = new URL(String(url || ''));
      return numericParam(parsed.searchParams, 'm') || numericParam(parsed.searchParams, 'media_id');
    } catch (e) {
      return '';
    }
  }

  function cleanPostId(value) {
    const text = String(value == null ? '' : value).trim();
    return /^\d+$/.test(text) ? text : '';
  }

  function cleanMediaId(value) {
    const text = String(value == null ? '' : value).trim();
    return /^\d+$/.test(text) ? text : '';
  }

  function relativeUnderKnownRoot(filename) {
    const parts = String(filename == null ? '' : filename).replace(/\\/g, '/').split('/');
    for (let i = 0; i < parts.length; i++) {
      if (canonicalRoot(parts[i])) return parts.slice(i).join('/');
    }
    return '';
  }

  function splitRel(rel) {
    const parts = String(rel || '').replace(/\\/g, '/').split('/').filter((part) => {
      return part && part !== '.' && part !== '..';
    });
    const rootName = parts.length ? canonicalRoot(parts[0]) : '';
    if (!rootName || parts.length < 2) return { root: rootName, folder: '', leaf: '' };
    return {
      root: rootName,
      folder: parts.slice(1, -1).join('/'),
      leaf: parts[parts.length - 1]
    };
  }

  function displayPath(parts) {
    if (!parts.root || !parts.leaf) return '';
    return parts.root + (parts.folder ? '/' + parts.folder + '/' : '/') + parts.leaf;
  }

  function describeParts(parts, extra) {
    const leaf = parts.leaf || '';
    return Object.assign({
      path: displayPath(parts),
      root: parts.root,
      folder: parts.folder,
      leaf: leaf,
      looseLeaf: looseLeaf(leaf),
      distinctive: isDistinctiveLeaf(leaf),
      postId: '',
      mediaId: '',
      contentKey: '',
      exists: null
    }, extra || {});
  }

  function recordFromDownload(item) {
    if (!item || item.state !== 'complete') return null;
    const raw = relativeUnderKnownRoot(item.filename || item.path || '');
    const parts = splitRel(raw);
    if (!parts.root || !parts.leaf) return null;
    const url = item.finalUrl || item.url || '';
    let exists = null;
    if (item.exists === true) exists = true;
    else if (item.exists === false) exists = false;
    return describeParts(parts, {
      postId: postIdFromUrl(url) || cleanPostId(item.postId),
      mediaId: mediaIdFromUrl(url) || cleanMediaId(item.mediaId),
      contentKey: contentKey(url),
      exists: exists
    });
  }

  function recordFromLedger(entry) {
    if (!entry || !entry.path) return null;
    const parts = splitRel(entry.path);
    if (!parts.root || !parts.leaf) return null;
    return describeParts(parts, {
      postId: cleanPostId(entry.postId),
      mediaId: cleanMediaId(entry.mediaId),
      contentKey: typeof entry.contentKey === 'string' ? entry.contentKey : '',
      exists: null
    });
  }

  function plannedRecord(item) {
    const source = item || {};
    const rel = sanitizeRelative(source.path || '');
    const parts = splitRel(rel);
    const leafName = source.filename || parts.leaf;
    const leafParts = parts.leaf ? parts : { root: parts.root, folder: parts.folder, leaf: leafName };
    return describeParts(leafParts.root ? leafParts : parts, {
      postId: cleanPostId(source.postId),
      mediaId: cleanMediaId(source.mediaId),
      contentKey: contentKey(source.url || ''),
      exists: null,
      looseLeaf: looseLeaf(leafName || parts.leaf),
      distinctive: isDistinctiveLeaf(leafName || parts.leaf)
    });
  }

  function strictPathKey(record) {
    const leaf = String(cleanLeaf(record.leaf || '')).toLowerCase().replace(/ \(\d+\)(?=\.[a-z0-9]{1,8}$)/, '');
    return (record.root + '/' + (record.folder || '') + '/' + leaf).toLowerCase();
  }

  function keysConflict(left, right) {
    if (!left || !right) return false;
    const leftType = left.split(':')[0];
    const rightType = right.split(':')[0];
    if (leftType !== rightType) return false;
    return left !== right;
  }

  function prefixWithoutNumericTail(left, right) {
    if (!left || !right || left === right) return false;
    const short = left.length < right.length ? left : right;
    const long = left.length < right.length ? right : left;
    if (short.length < 20 || long.indexOf(short) !== 0) return false;
    return !/^\d+$/.test(long.slice(short.length));
  }

  function foldersCompatible(plannedFolder, priorFolder, postId) {
    if ((plannedFolder || '') === (priorFolder || '')) return true;
    const plannedKey = looseKey(plannedFolder);
    const priorKey = looseKey(priorFolder);
    if (plannedKey && priorKey && plannedKey === priorKey) return true;
    const id = looseKey(postId);
    if (id && (plannedKey === id || priorKey === id)) return true;
    if (plannedKey && priorKey && prefixWithoutNumericTail(plannedKey, priorKey)) return true;
    return false;
  }

  function scoreMatch(planned, prior) {
    if (!planned.root || !prior.root || planned.root !== prior.root) return null;
    if (!planned.looseLeaf || !prior.looseLeaf) return null;
    const sameLeaf = planned.looseLeaf === prior.looseLeaf;
    const mediaConflict = !!(planned.mediaId && prior.mediaId && planned.mediaId !== prior.mediaId);
    const postConflict = !!(planned.postId && prior.postId && planned.postId !== prior.postId);
    if (strictPathKey(planned) === strictPathKey(prior)) return { score: 100, reason: 'same-path' };
    if (mediaConflict) return null;
    if (planned.mediaId && prior.mediaId && planned.mediaId === prior.mediaId) {
      return { score: 90, reason: 'same-media' };
    }
    if (!keysConflict(planned.contentKey, prior.contentKey)
      && planned.contentKey
      && planned.contentKey === prior.contentKey) {
      return { score: 80, reason: 'same-image' };
    }
    if (keysConflict(planned.contentKey, prior.contentKey) || !sameLeaf || postConflict) return null;
    const id = looseKey(planned.postId || prior.postId);
    const priorIsPostFolder = !!(id && looseKey(prior.folder) === id && looseKey(planned.folder) !== id);
    const plannedIsPostFolder = !!(id && looseKey(planned.folder) === id && looseKey(prior.folder) !== id);
    if (priorIsPostFolder || plannedIsPostFolder) return { score: 75, reason: 'post-folder' };
    if (planned.postId && prior.postId && planned.postId === prior.postId) {
      return { score: 70, reason: 'same-post' };
    }
    if (foldersCompatible(planned.folder, prior.folder, planned.postId || prior.postId)
      && planned.folder && prior.folder) {
      return { score: 60, reason: 'same-name' };
    }
    if ((!planned.folder || !prior.folder) && planned.distinctive) {
      return { score: 55, reason: 'same-leaf' };
    }
    return null;
  }

  function betterMatch(current, next) {
    if (!current) return next;
    if (next.score !== current.score) return next.score > current.score ? next : current;
    const rank = (value) => (value === true ? 2 : value == null ? 1 : 0);
    return rank(next.record.exists) > rank(current.record.exists) ? next : current;
  }

  function bestMatch(planned, records) {
    let best = null;
    let sawExists = false;
    let sawMissing = false;
    for (let i = 0; i < records.length; i++) {
      const scored = scoreMatch(planned, records[i]);
      if (!scored) continue;
      if (records[i].exists === true) sawExists = true;
      else if (records[i].exists === false) sawMissing = true;
      best = betterMatch(best, { score: scored.score, reason: scored.reason, record: records[i] });
    }
    if (!best) return null;
    let exists = best.record.exists;
    if (sawExists) exists = true;
    else if (sawMissing) exists = false;
    if (exists === best.record.exists) return best;
    return {
      score: best.score,
      reason: best.reason,
      record: Object.assign({}, best.record, { exists: exists })
    };
  }

  function findDuplicates(plannedItems, historyItems, ledgerEntries) {
    const records = [];
    const history = Array.isArray(historyItems) ? historyItems : [];
    const ledger = Array.isArray(ledgerEntries) ? ledgerEntries : [];
    for (let i = 0; i < history.length; i++) {
      const record = recordFromDownload(history[i]);
      if (record) records.push(record);
    }
    for (let i = 0; i < ledger.length; i++) {
      const record = recordFromLedger(ledger[i]);
      if (record) records.push(record);
    }
    const existing = [];
    const fresh = [];
    const planned = Array.isArray(plannedItems) ? plannedItems : [];
    for (let i = 0; i < planned.length; i++) {
      const item = planned[i] || {};
      const normalized = plannedRecord(item);
      const match = bestMatch(normalized, records);
      if (!match) {
        fresh.push({ index: i });
        continue;
      }
      const name = item.filename || normalized.leaf || '未命名檔案';
      existing.push({
        index: i,
        filename: redact(name),
        path: redact(match.record.path || normalized.path || ''),
        savePath: confirmedOverwritePath(match.record.path || ''),
        reason: match.reason,
        exists: match.record.exists
      });
    }
    return { existing: existing, fresh: fresh };
  }

  function lineNote(entry) {
    let note = REASONS[entry && entry.reason] || '先前已下載';
    if (entry && entry.exists === false) note += '，檔案可能已移動或刪除';
    return note;
  }

  function warningModel(result) {
    const found = result || {};
    const existing = Array.isArray(found.existing) ? found.existing : [];
    const freshCount = Array.isArray(found.fresh) ? found.fresh.length : 0;
    const count = existing.length;
    const lines = [];
    const shown = existing.slice(0, PREVIEW_LIMIT);
    for (let i = 0; i < shown.length; i++) {
      lines.push({
        name: redact(shown[i].filename || '未命名檔案'),
        path: redact(shown[i].path || ''),
        note: lineNote(shown[i])
      });
    }
    const extra = count > shown.length ? count - shown.length : 0;
    return {
      title: freshCount
        ? '有 ' + count + ' 個檔案先前已下載過。重新下載前請先選擇。'
        : '這 ' + count + ' 個檔案先前都已下載過。要重新下載嗎？',
      lines: lines,
      extra: extra,
      extraText: extra ? '以及其他 ' + extra + ' 個檔案。' : '',
      hint: '比對瀏覽器已完成的下載紀錄，以及這個擴充功能成功存過的檔案。路徑相同，或檔名相同但資料夾名稱略有不同（整理過的名稱、縮短的標題、貼文 ID 資料夾），都算已下載。不會自動覆蓋原檔。選擇「覆蓋」才會取代上面列出的檔案；新檔案與「仍要重新下載」都會另外儲存，不會覆蓋其他檔案。',
      skipLabel: freshCount
        ? '略過已下載（' + count + '），只下載新的 ' + freshCount + ' 個'
        : '略過，不重新下載',
      overwriteLabel: overwriteChoiceLabel(count, freshCount),
      forceLabel: '仍要重新下載',
      cancelLabel: '取消',
      freshCount: freshCount,
      existingCount: count,
      uncertain: false
    };
  }

  function uncertainModel() {
    return {
      title: '無法確認哪些檔案已經下載。繼續的話，可能會再儲存一次已有的圖片。',
      lines: [],
      extra: 0,
      extraText: '',
      hint: '讀取瀏覽器下載紀錄失敗。請選擇要取消，或是仍要下載。',
      skipLabel: '',
      overwriteLabel: '',
      forceLabel: '仍要下載',
      cancelLabel: '取消',
      freshCount: 0,
      existingCount: 0,
      uncertain: true
    };
  }

  function withSkipNote(text, skipped) {
    const count = Number(skipped) || 0;
    const body = String(text == null ? '' : text);
    if (count <= 0) return body;
    const line = '已略過 ' + count + ' 個先前下載過的檔案。';
    return body ? line + '\n' + body : line;
  }

  function overwriteChoiceLabel(count, freshCount) {
    const n = Number(count) || 0;
    if (n <= 0) return '';
    const fresh = Number(freshCount) || 0;
    if (fresh > 0) return '覆蓋已下載（' + n + '），並下載新的 ' + fresh + ' 個';
    return '覆蓋已下載的 ' + n + ' 個檔案';
  }

  function confirmedOverwritePath(value) {
    let text = String(value == null ? '' : value).replace(/\\/g, '/');
    text = text.replace(/^[A-Za-z]:(?=\/)/, '').replace(/^\/+/, '');
    const rawParts = text.split('/');
    if (rawParts.some((part) => part === '..')) return '';
    const parts = rawParts.filter((part) => part && part !== '.');
    if (parts.length < 2) return '';
    const rootName = canonicalRoot(parts[0]);
    if (!rootName) return '';
    parts[0] = rootName;
    return parts.join('/');
  }

  function applyOverwriteChoice(items, existing) {
    const targets = new Map();
    const listed = Array.isArray(existing) ? existing : [];
    for (let i = 0; i < listed.length; i++) {
      const entry = listed[i];
      if (!entry || entry.index == null) continue;
      const target = confirmedOverwritePath(entry.savePath || '');
      if (target) targets.set(entry.index, target);
    }
    const planned = Array.isArray(items) ? items : [];
    return planned.map((item, index) => {
      const copy = Object.assign({}, item || {});
      if (!targets.has(index)) {
        copy.conflictAction = 'uniquify';
        return copy;
      }
      copy.conflictAction = 'overwrite';
      copy.path = targets.get(index);
      return copy;
    });
  }

  function nothingNewText(skipped) {
    const count = Number(skipped) || 0;
    return '已略過 ' + count + ' 個先前下載過的檔案，沒有新圖片需要下載。';
  }

  function escapeRegex(text) {
    return String(text).replace(/[|\\{}()[\]^$+*?.]/g, '\\$&').replace(/[A-Za-z]/g, (ch) => {
      const lower = ch.toLowerCase();
      const upper = ch.toUpperCase();
      return lower === upper ? ch : '[' + upper + lower + ']';
    });
  }

  function looseLeafPattern(leaf) {
    const cleaned = String(cleanLeaf(leaf) || '');
    const ext = extensionOf(cleaned);
    let base = ext ? cleaned.slice(0, -ext.length) : cleaned;
    base = base.replace(/ \(\d+\)$/, '');
    const parts = base.split(/[~_ ]+/).filter(Boolean).map(escapeRegex);
    if (!parts.length) return '';
    const body = parts.join('[~_ ]*');
    const extPattern = ext ? escapeRegex(ext) : '';
    return body + '(?: \\(\\d+\\))?' + extPattern;
  }

  function filenameRegexes(leaves) {
    const patterns = [];
    const seen = new Set();
    const list = Array.isArray(leaves) ? leaves : [];
    for (let i = 0; i < list.length; i++) {
      const pattern = looseLeafPattern(list[i]);
      if (!pattern || seen.has(pattern)) continue;
      seen.add(pattern);
      patterns.push(pattern);
    }
    const regexes = [];
    for (let i = 0; i < patterns.length; i += LEAF_CHUNK) {
      regexes.push('(?:Patreon_Downloads|Fantia_Downloads|Gallery_Downloads)[/\\\\].*(?:'
        + patterns.slice(i, i + LEAF_CHUNK).join('|') + ')$');
    }
    regexes.push('(?:Patreon_Downloads|Fantia_Downloads|Gallery_Downloads)[/\\\\]');
    return regexes.filter((pattern) => {
      try {
        RegExp(pattern);
        return true;
      } catch (e) {
        return false;
      }
    });
  }

  function historyQueries(leaves) {
    return filenameRegexes(leaves).map((pattern) => ({
      state: 'complete',
      filenameRegex: pattern,
      limit: 1000,
      orderBy: ['-startTime']
    }));
  }

  function ledgerEntry(item, savedPath) {
    const source = item || {};
    const rel = sanitizeRelative(savedPath || source.path || '');
    const parts = splitRel(rel);
    if (!parts.root || !parts.leaf) return null;
    return {
      path: displayPath(parts),
      root: parts.root,
      folder: parts.folder,
      leaf: parts.leaf,
      postId: cleanPostId(source.postId),
      mediaId: cleanMediaId(source.mediaId),
      contentKey: contentKey(source.url || ''),
      at: Date.now()
    };
  }

  function identityKeys(entry) {
    const keys = [];
    const rootName = canonicalRoot(entry.root) || canonicalRoot(splitRel(entry.path).root);
    if (entry.mediaId && rootName) keys.push('m:' + rootName + ':' + entry.mediaId);
    if (entry.contentKey && rootName) keys.push('c:' + rootName + ':' + entry.contentKey);
    if (entry.path) keys.push('p:' + String(entry.path).toLowerCase());
    return keys;
  }

  function mergeLedger(existing, additions) {
    const list = [];
    const indexByKey = new Map();
    const seed = Array.isArray(existing) ? existing : [];
    function remember(entry, index) {
      const keys = identityKeys(entry);
      for (let i = 0; i < keys.length; i++) indexByKey.set(keys[i], index);
    }
    function forget(index) {
      const old = list[index];
      if (!old) return;
      const keys = identityKeys(old);
      for (let i = 0; i < keys.length; i++) {
        if (indexByKey.get(keys[i]) === index) indexByKey.delete(keys[i]);
      }
      list[index] = null;
    }
    for (let i = 0; i < seed.length; i++) {
      if (!seed[i] || !seed[i].path) continue;
      list.push(seed[i]);
      remember(seed[i], list.length - 1);
    }
    const incoming = Array.isArray(additions) ? additions : [];
    for (let i = 0; i < incoming.length; i++) {
      const entry = incoming[i];
      if (!entry || !entry.path) continue;
      const keys = identityKeys(entry);
      const hits = [];
      for (let k = 0; k < keys.length; k++) {
        if (!indexByKey.has(keys[k])) continue;
        const index = indexByKey.get(keys[k]);
        if (hits.indexOf(index) === -1) hits.push(index);
      }
      for (let h = 0; h < hits.length; h++) forget(hits[h]);
      list.push(entry);
      remember(entry, list.length - 1);
    }
    const kept = [];
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].path) kept.push(list[i]);
    }
    kept.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
    return kept.slice(0, LEDGER_LIMIT);
  }

  root.DownloadHistory = {
    PREVIEW_LIMIT: PREVIEW_LIMIT,
    LEDGER_LIMIT: LEDGER_LIMIT,
    contentKey: contentKey,
    ledgerEntry: ledgerEntry,
    mergeLedger: mergeLedger,
    findDuplicates: findDuplicates,
    warningModel: warningModel,
    uncertainModel: uncertainModel,
    applyOverwriteChoice: applyOverwriteChoice,
    withSkipNote: withSkipNote,
    nothingNewText: nothingNewText,
    historyQueries: historyQueries,
    filenameRegexes: filenameRegexes
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
