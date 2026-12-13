const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const sandbox = { URL, console };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'download-path.js'), 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'download-batch.js'), 'utf8'), sandbox);
const Batch = sandbox.DownloadBatch;

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

function item(extra) {
  return Object.assign({
    url: 'https://cdn.example/old.jpg?token-time=1&token-hash=supersecret',
    filename: 'sparkle-01.jpg',
    path: 'Patreon_Downloads/sparkle-01.jpg',
    mediaId: '11',
    postId: '174139933',
    canRefresh: true
  }, extra || {});
}

async function run(items, deps) {
  return Batch.runDownloadBatch(items, Object.assign({
    sleep: async () => {},
    refreshUrl: async () => '',
    discard: async () => {},
    wait: async () => ({ ok: true, mime: 'image/jpeg' })
  }, deps || {}));
}

const redacted = Batch.redactSecrets(
  'https://c10.patreonusercontent.com/a.jpg?token-time=1&token-hash=supersecret&share_token=jwt'
);
assert.ok(redacted.indexOf('supersecret') === -1);
assert.ok(redacted.indexOf('share_token=…') !== -1);
assert.ok(redacted.indexOf('token-hash=…') !== -1);

const forbidden = Batch.classifyDownloadError('Download interrupted: SERVER_FORBIDDEN');
assert.strictEqual(forbidden.code, 'SERVER_FORBIDDEN');
assert.strictEqual(forbidden.retryable, true);
assert.strictEqual(forbidden.refresh, true);
assert.ok(forbidden.label.indexOf('過期') !== -1);

const invalidName = Batch.classifyDownloadError('Invalid filename');
assert.strictEqual(invalidName.code, 'INVALID_FILENAME');
assert.strictEqual(invalidName.retryable, false);
assert.strictEqual(invalidName.refresh, false);
assert.strictEqual(invalidName.label, '檔名無法使用');
const firefoxIllegal = Batch.classifyDownloadError('filename must not contain illegal characters');
assert.strictEqual(firefoxIllegal.code, 'INVALID_FILENAME');
assert.strictEqual(firefoxIllegal.retryable, false);

const network = Batch.classifyDownloadError('NETWORK_FAILED');
assert.strictEqual(network.retryable, true);
assert.strictEqual(Batch.planRecovery(network, 1, { canRefresh: false }, 3).action, 'retry');
assert.strictEqual(Batch.planRecovery(network, 1, { canRefresh: true }, 3).action, 'refresh');
assert.strictEqual(Batch.planRecovery(invalidName, 1, { canRefresh: true }, 3).action, 'fail');
assert.strictEqual(Batch.planRecovery(network, 3, { canRefresh: true }, 3).action, 'fail');

const seven = [];
for (let i = 0; i < 7; i++) {
  seven.push({ filename: 'f' + i + '.jpg', error: '網路連線失敗', detail: 'NETWORK_FAILED' });
}
const sevenText = Batch.failureSummary(seven);
assert.ok(sevenText.indexOf('下載結束，有 7 個檔案失敗。') === 0);
assert.ok(sevenText.indexOf('f0.jpg：網路連線失敗（NETWORK_FAILED）') !== -1);
assert.ok(sevenText.indexOf('f5.jpg') !== -1);
assert.ok(sevenText.indexOf('f6.jpg') === -1);
assert.ok(sevenText.indexOf('以及其他 1 個檔案。') !== -1);
assert.strictEqual(Batch.resultText([]), '所有圖片已成功下載！');

async function testSuccessAfterRefresh() {
  const urls = [];
  const discarded = [];
  let refreshes = 0;
  const fresh = 'https://www.patreon.com/file?h=174139933&m=11';
  const result = await run([item()], {
    download: async ({ url }) => {
      urls.push(url);
      if (url === fresh) return { ok: true, id: 2 };
      return { ok: false, error: 'Download interrupted: SERVER_FORBIDDEN https://cdn.example/old.jpg?token-hash=supersecret' };
    },
    discard: async (id) => { discarded.push(id); },
    refreshUrl: async (request) => {
      refreshes += 1;
      assert.ok(request.skipUrls.indexOf(request.url) !== -1);
      assert.ok(request.url.indexOf('token-hash=supersecret') !== -1);
      return fresh;
    }
  });
  assert.deepStrictEqual(urls, [
    'https://cdn.example/old.jpg?token-time=1&token-hash=supersecret',
    fresh
  ]);
  assert.strictEqual(refreshes, 1);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.text, '所有圖片已成功下載！');
  assert.ok(result.text.indexOf('失敗') === -1);
  assert.ok(result.text.indexOf('supersecret') === -1);
  assert.ok(result.text.indexOf('token-hash') === -1);
  assert.deepStrictEqual(discarded, []);
}

async function testFourFailuresReportDetail() {
  const names = ['sparkle-01.jpg', 'sparkle-02.jpg', 'sparkle-03.jpg', 'sparkle-04.jpg'];
  let downloads = 0;
  const result = await run(names.map((name, index) => item({
    filename: name,
    path: 'Patreon_Downloads/' + name,
    url: 'https://cdn.example/' + index + '.jpg?token-hash=supersecret',
    mediaId: String(11 + index)
  })), {
    concurrency: 1,
    download: async () => {
      downloads += 1;
      return { ok: false, error: 'SERVER_FORBIDDEN ?token-hash=supersecret' };
    },
    refreshUrl: async () => ''
  });
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.failed.length, 4);
  assert.strictEqual(downloads, 12);
  assert.ok(result.text.indexOf('下載結束，有 4 個檔案失敗。') === 0);
  names.forEach((name) => {
    assert.ok(result.text.indexOf(name + '：伺服器拒絕存取，連結可能已過期（SERVER_FORBIDDEN）') !== -1);
  });
  assert.ok(result.text.indexOf('supersecret') === -1);
  assert.ok(result.text.indexOf('https://') === -1);
}

async function testFantiaRetriesWithoutRefresh() {
  let downloads = 0;
  let refreshes = 0;
  const result = await run([item({
    url: 'https://c.fantia.jp/uploads/a.png',
    filename: 'a.png',
    path: 'Fantia_Downloads/a.png',
    canRefresh: false,
    mediaId: '',
    postId: '9'
  })], {
    download: async () => {
      downloads += 1;
      if (downloads === 1) return { ok: false, error: 'NETWORK_FAILED' };
      return { ok: true, id: 4 };
    },
    refreshUrl: async () => {
      refreshes += 1;
      return 'https://c.fantia.jp/should-not-be-used.png';
    }
  });
  assert.strictEqual(downloads, 2);
  assert.strictEqual(refreshes, 0);
  assert.strictEqual(result.text, '所有圖片已成功下載！');
}

async function testUnsafePathIsSavedWithoutRefresh() {
  const seen = [];
  let refreshes = 0;
  const result = await run([
    item({
      filename: 'Chun Refill Patreon Sets-18.jpg',
      path: 'Patreon_Downloads/20261118_Our Cute Sparkle~/Chun Refill Patreon Sets-18.jpg'
    }),
    item({
      filename: 'DSC00534.jpg',
      path: 'Fantia_Downloads/20261118_Sparkle\u200b~/DSC00534.jpg',
      url: 'https://c.fantia.jp/uploads/a.jpg',
      canRefresh: false,
      postId: '9',
      mediaId: ''
    }),
    item({
      filename: 'a~1.jpg',
      path: '/Gallery_Downloads/../a~1.jpg',
      url: 'https://cdn.example/a.jpg',
      canRefresh: false,
      postId: '',
      mediaId: ''
    })
  ], {
    concurrency: 1,
    download: async ({ filename }) => {
      seen.push(filename);
      if (/~|\u200b|^\//.test(filename) || filename.split('/').some((part) => part === '..')) {
        return { ok: false, error: 'Invalid filename' };
      }
      return { ok: true, id: seen.length };
    },
    refreshUrl: async () => {
      refreshes += 1;
      return 'https://cdn.example/should-not-refresh.jpg';
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.text, '所有圖片已成功下載！');
  assert.strictEqual(refreshes, 0);
  assert.strictEqual(seen.length, 3);
  assert.strictEqual(seen[0], 'Patreon_Downloads/20261118_Our Cute Sparkle/Chun Refill Patreon Sets-18.jpg');
  assert.strictEqual(seen[1], 'Fantia_Downloads/20261118_Sparkle/DSC00534.jpg');
  assert.strictEqual(seen[2], 'Gallery_Downloads/a_1.jpg');
  assert.ok(result.text.indexOf('token') === -1);
}

async function testInvalidFilenameRetriesWithSafePath() {
  const seen = [];
  let refreshes = 0;
  const result = await run([item({
    filename: 'Chun Refill Patreon Sets-19.jpg',
    path: 'Patreon_Downloads/20261118_Our Cute Sparkle~/Chun Refill Patreon Sets-19.jpg'
  })], {
    maxAttempts: 1,
    download: async ({ filename }) => {
      seen.push(filename);
      if (seen.length === 1) return { ok: false, error: 'Invalid filename' };
      return { ok: true, id: 9 };
    },
    refreshUrl: async () => {
      refreshes += 1;
      return 'https://cdn.example/other.jpg?token-hash=supersecret';
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(refreshes, 0);
  assert.strictEqual(seen.length, 2);
  assert.notStrictEqual(seen[0], seen[1]);
  assert.strictEqual(seen[0], 'Patreon_Downloads/20261118_Our Cute Sparkle/Chun Refill Patreon Sets-19.jpg');
  assert.strictEqual(seen[1], 'Patreon_Downloads/174139933/Chun Refill Patreon Sets-19.jpg');
  assert.strictEqual(result.text, '所有圖片已成功下載！');
  assert.ok(result.text.indexOf('supersecret') === -1);
}

async function testSavedPathIsReportedAfterFilenameRetry() {
  const seen = [];
  const result = await run([item({
    filename: 'Chun Refill Patreon Sets-19.jpg',
    path: 'Patreon_Downloads/20261118_Our Cute Sparkle~/Chun Refill Patreon Sets-19.jpg'
  })], {
    maxAttempts: 1,
    download: async ({ filename }) => {
      seen.push(filename);
      if (seen.length === 1) return { ok: false, error: 'Invalid filename' };
      return { ok: true, id: 9 };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.saved.length, 1);
  assert.strictEqual(result.saved[0].index, 0);
  assert.strictEqual(result.saved[0].filename, 'Chun Refill Patreon Sets-19.jpg');
  assert.strictEqual(result.saved[0].path, 'Patreon_Downloads/174139933/Chun Refill Patreon Sets-19.jpg');
  assert.ok(JSON.stringify(result.saved).indexOf('token') === -1);
}

async function testOverwriteReplacesOnlyTheConfirmedPath() {
  const seen = [];
  const result = await run([
    item({
      conflictAction: 'overwrite',
      filename: 'card.png',
      path: 'Patreon_Downloads/20261118_Our_Cute_Sparkle~/card.png',
      url: 'https://cdn.example/card.png?token-hash=supersecret'
    }),
    item({
      filename: 'new.jpg',
      path: 'Patreon_Downloads/new.jpg',
      url: 'https://cdn.example/new.jpg',
      canRefresh: false,
      mediaId: '',
      postId: ''
    })
  ], {
    concurrency: 1,
    download: async (request) => {
      seen.push({ filename: request.filename, conflictAction: request.conflictAction });
      return { ok: true, id: seen.length };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(seen[0].conflictAction, 'overwrite');
  assert.strictEqual(seen[0].filename, 'Patreon_Downloads/20261118_Our_Cute_Sparkle~/card.png');
  assert.strictEqual(seen[1].conflictAction, 'uniquify');
  assert.strictEqual(seen[1].filename, 'Patreon_Downloads/new.jpg');
  assert.strictEqual(result.saved[0].path, 'Patreon_Downloads/20261118_Our_Cute_Sparkle~/card.png');
}

async function testOverwriteFallbackDoesNotReplaceAnotherPath() {
  const seen = [];
  const result = await run([item({
    conflictAction: 'overwrite',
    filename: 'card.png',
    path: 'Patreon_Downloads/bad~/card.png'
  })], {
    maxAttempts: 1,
    download: async (request) => {
      seen.push({ filename: request.filename, conflictAction: request.conflictAction });
      if (seen.length === 1) return { ok: false, error: 'Invalid filename' };
      return { ok: true, id: 4 };
    }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(seen.length, 2);
  assert.strictEqual(seen[0].conflictAction, 'overwrite');
  assert.strictEqual(seen[0].filename, 'Patreon_Downloads/bad~/card.png');
  assert.strictEqual(seen[1].conflictAction, 'uniquify');
  assert.notStrictEqual(seen[1].filename, seen[0].filename);
  assert.ok(seen[1].filename.indexOf('174139933') !== -1);
}

async function testTraversalPathIsNotOverwritten() {
  const seen = [];
  await run([item({
    conflictAction: 'overwrite',
    filename: 'secret.jpg',
    path: 'Patreon_Downloads/../../secret.jpg'
  })], {
    download: async (request) => {
      seen.push(request);
      return { ok: true, id: 1 };
    }
  });
  assert.strictEqual(seen[0].conflictAction, 'uniquify');
  assert.ok(seen[0].filename.indexOf('..') === -1);
  assert.ok(seen[0].filename.indexOf('Patreon_Downloads/') === 0);
}

async function testInvalidFilenameStillReported() {
  let downloads = 0;
  let refreshes = 0;
  const result = await run([item({ filename: 'bad.jpg' })], {
    download: async () => {
      downloads += 1;
      return { ok: false, error: 'Invalid filename' };
    },
    refreshUrl: async () => {
      refreshes += 1;
      return 'https://cdn.example/other.jpg?token-hash=supersecret';
    }
  });
  assert.strictEqual(downloads, 2);
  assert.strictEqual(refreshes, 0);
  assert.ok(result.text.indexOf('bad.jpg：檔名無法使用（INVALID_FILENAME）') !== -1);
  assert.ok(result.text.indexOf('supersecret') === -1);
  assert.ok(result.text.indexOf('https://') === -1);
}

async function testHtmlBodyIsRetried() {
  let waits = 0;
  const discarded = [];
  const urls = [];
  const result = await run([item({ canRefresh: false, filename: 'page.jpg' })], {
    download: async ({ url }) => {
      urls.push(url);
      return { ok: true, id: urls.length };
    },
    wait: async () => {
      waits += 1;
      if (waits === 1) return { ok: true, mime: 'text/html; charset=utf-8' };
      return { ok: true, mime: 'image/jpeg' };
    },
    discard: async (id) => { discarded.push(id); }
  });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(waits, 2);
  assert.deepStrictEqual(discarded, [1]);
  assert.strictEqual(urls.length, 2);
}

async function testConcurrency() {
  let active = 0;
  let max = 0;
  const pending = [];
  const items = [];
  for (let n = 1; n <= 5; n++) {
    items.push(item({
      url: 'https://cdn.example/g' + n + '.jpg',
      filename: 'g' + n + '.jpg',
      path: 'Gallery_Downloads/g' + n + '.jpg',
      canRefresh: false,
      mediaId: '',
      postId: ''
    }));
  }
  const resultPromise = run(items, {
    concurrency: 2,
    download: () => {
      active += 1;
      if (active > max) max = active;
      return new Promise((resolve) => {
        pending.push(() => {
          active -= 1;
          resolve({ ok: true, id: pending.length });
        });
      });
    },
    refreshUrl: async () => {
      throw new Error('gallery download should not refresh');
    }
  });
  for (let guard = 0; guard < 20; guard++) {
    await flush();
    if (!pending.length) continue;
    const wave = pending.splice(0, pending.length);
    assert.ok(wave.length <= 2, 'wave ' + wave.length);
    wave.forEach((release) => release());
  }
  const result = await resultPromise;
  assert.strictEqual(result.succeeded, 5);
  assert.strictEqual(result.text, '所有圖片已成功下載！');
  assert.strictEqual(max, 2);
}

async function testProgressStaysQuietOnSuccess() {
  const texts = [];
  const result = await run([
    item({ filename: 'a.jpg', url: 'https://cdn.example/a.jpg', canRefresh: false }),
    item({ filename: 'b.jpg', url: 'https://cdn.example/b.jpg', canRefresh: false })
  ], {
    concurrency: 1,
    download: async () => ({ ok: true, id: 1 }),
    onProgress: (progress) => texts.push(progress.text)
  });
  assert.ok(texts.indexOf('下載進度：0 / 2') !== -1);
  assert.ok(texts.indexOf('下載進度：2 / 2') !== -1);
  assert.ok(texts.every((text) => text.indexOf('失敗') === -1));
  assert.strictEqual(result.text, '所有圖片已成功下載！');
}

const almost = Batch.describeProgress({
  settled: 0,
  total: 1,
  active: [{ filename: 'big.jpg', bytesReceived: 9990, totalBytes: 10000 }]
});
assert.strictEqual(almost.percent, 99);
assert.strictEqual(almost.label, '下載進度：0 / 1');
assert.strictEqual(almost.files[0].bytes, '9.8 KB / 9.8 KB');

const doneView = Batch.describeProgress({ settled: 2, total: 2, active: [] });
assert.strictEqual(doneView.percent, 100);
assert.strictEqual(doneView.text, '下載進度：2 / 2');
assert.strictEqual(doneView.files.length, 0);

const secretName = Batch.describeProgress({
  settled: 0,
  total: 1,
  active: [{ filename: 'a.jpg?token-hash=supersecret&token=jwt', bytesReceived: 10, totalBytes: 10 }]
});
assert.strictEqual(secretName.files[0].name, 'a.jpg?token-hash=…&token=…');
assert.ok(JSON.stringify(secretName).indexOf('supersecret') === -1);
assert.ok(JSON.stringify(secretName).indexOf('jwt') === -1);

const unknownSize = Batch.describeProgress({
  settled: 1,
  total: 4,
  active: [
    { filename: 'a.jpg', bytesReceived: 500, totalBytes: -1 },
    { filename: 'b.jpg', bytesReceived: 500, totalBytes: 0 }
  ]
});
assert.strictEqual(unknownSize.files[0].bytes, '');
assert.strictEqual(unknownSize.files[1].bytes, '');
assert.strictEqual(unknownSize.percent, 25);

const retryView = Batch.describeProgress({
  settled: 1,
  total: 3,
  active: [{ filename: 'c.jpg', retrying: true, bytesReceived: 0, totalBytes: 0 }]
});
assert.strictEqual(retryView.label, '下載進度：1 / 3（正在重試）');
assert.strictEqual(retryView.text, retryView.label);
assert.strictEqual(retryView.files[0].name, 'c.jpg');
assert.strictEqual(retryView.files[0].bytes, '');

async function testLiveProgressNamesBytesAndRetries() {
  const seen = [];
  let attempts = 0;
  const gates = [];
  const resultPromise = run([
    item({
      filename: 'one.jpg',
      url: 'https://cdn.example/one.jpg?token-hash=supersecret',
      canRefresh: false,
      mediaId: '',
      postId: ''
    }),
    item({
      filename: 'two.jpg',
      url: 'https://cdn.example/two.jpg?token-hash=supersecret',
      canRefresh: false,
      mediaId: '',
      postId: ''
    })
  ], {
    concurrency: 2,
    download: async () => {
      attempts += 1;
      if (attempts === 1) return { ok: false, error: 'NETWORK_FAILED' };
      return { ok: true, id: attempts };
    },
    wait: (id, onUpdate) => new Promise((resolve) => {
      assert.strictEqual(typeof onUpdate, 'function');
      onUpdate({ bytesReceived: id === 2 ? 1024 : 2048, totalBytes: 4096 });
      onUpdate({ bytesReceived: 50, totalBytes: -1 });
      gates.push(() => resolve({ ok: true, mime: 'image/jpeg' }));
    }),
    onProgress: (progress) => seen.push(progress)
  });
  for (let guard = 0; guard < 20 && gates.length < 2; guard++) await flush();
  assert.strictEqual(gates.length, 2);
  const mid = seen[seen.length - 1];
  assert.strictEqual(mid.settled, 0);
  assert.strictEqual(mid.total, 2);
  assert.strictEqual(mid.files.length, 2);
  assert.strictEqual(mid.files[0].name, 'one.jpg');
  assert.strictEqual(mid.files[1].name, 'two.jpg');
  assert.ok(mid.files[0].bytes === '1 KB / 4 KB' || mid.files[0].bytes === '2 KB / 4 KB');
  assert.ok(mid.files[1].bytes === '1 KB / 4 KB' || mid.files[1].bytes === '2 KB / 4 KB');
  assert.notStrictEqual(mid.files[0].bytes, mid.files[1].bytes);
  assert.strictEqual(mid.percent, 38);
  assert.ok(mid.label.indexOf('正在重試') !== -1);
  assert.ok(mid.text.indexOf('失敗') === -1);
  assert.ok(mid.text.indexOf('下載結束') === -1);
  assert.ok(JSON.stringify(mid).indexOf('supersecret') === -1);
  assert.ok(JSON.stringify(mid).indexOf('https://') === -1);
  gates.forEach((release) => release());
  const result = await resultPromise;
  assert.strictEqual(result.succeeded, 2);
  assert.strictEqual(result.text, '所有圖片已成功下載！');
  const last = seen[seen.length - 1];
  assert.strictEqual(last.settled, 2);
  assert.strictEqual(last.percent, 100);
  assert.strictEqual(last.files.length, 0);
  assert.ok(seen.some((progress) => progress.text === '下載進度：0 / 2'));
  assert.ok(seen.some((progress) => progress.text === '下載進度：2 / 2'));
}

function plainItem(name, extra) {
  return item(Object.assign({
    url: 'https://cdn.example/' + name,
    filename: name,
    path: 'Patreon_Downloads/' + name,
    canRefresh: false,
    mediaId: '',
    postId: ''
  }, extra || {}));
}

let abortNotices = 0;
const once = Batch.createAbortHandle();
once.onAbort(() => { abortNotices += 1; });
assert.strictEqual(once.aborted, false);
once.abort();
once.abort();
assert.strictEqual(abortNotices, 1);
assert.strictEqual(once.aborted, true);
assert.strictEqual(Batch.abortText(3, 5), '已中止下載。已完成 3 個檔案，未下載 5 個。');

async function testAbortBeforeStartDownloadsNothing() {
  const handle = Batch.createAbortHandle();
  handle.abort();
  let calls = 0;
  const result = await run([plainItem('a.jpg'), plainItem('b.jpg')], {
    signal: handle,
    download: async () => {
      calls += 1;
      return { ok: true, id: calls };
    }
  });
  assert.strictEqual(calls, 0);
  assert.strictEqual(result.aborted, true);
  assert.strictEqual(result.finished, 0);
  assert.strictEqual(result.notDownloaded, 2);
  assert.strictEqual(result.text, Batch.abortText(0, 2));
  assert.ok(result.text.indexOf('http') === -1);
}

async function testAbortStopsFurtherFilesAndCancelsInflight() {
  const handle = Batch.createAbortHandle();
  let calls = 0;
  const cancelled = [];
  const discarded = [];
  const gates = new Map();
  const result = await run([plainItem('a.jpg'), plainItem('b.jpg'), plainItem('c.jpg')], {
    concurrency: 1,
    signal: handle,
    download: async () => {
      calls += 1;
      return { ok: true, id: calls };
    },
    wait: (id) => new Promise((resolve) => {
      gates.set(id, resolve);
      if (id === 1) handle.abort();
    }),
    cancel: async (id) => {
      cancelled.push(id);
      const release = gates.get(id);
      if (release) release({ ok: false, error: 'USER_CANCELED' });
    },
    discard: async (id) => { discarded.push(id); }
  });
  assert.strictEqual(calls, 1);
  assert.ok(cancelled.indexOf(1) !== -1);
  assert.deepStrictEqual(discarded, []);
  assert.strictEqual(result.aborted, true);
  assert.strictEqual(result.finished, 0);
  assert.strictEqual(result.notDownloaded, 3);
  assert.strictEqual(result.saved.length, 0);
  assert.strictEqual(result.failed.length, 0);
  assert.strictEqual(result.text, '已中止下載。已完成 0 個檔案，未下載 3 個。');
  assert.ok(result.text.indexOf('http') === -1);
  assert.ok(result.text.indexOf('下載結束') === -1);
  const again = await run([plainItem('z.jpg')], {
    download: async () => ({ ok: true, id: 1 })
  });
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.text, '所有圖片已成功下載！');
}

async function testAbortKeepsFinishedOverwriteAndSkipsTheRest() {
  const handle = Batch.createAbortHandle();
  let calls = 0;
  const cancelled = [];
  const seen = [];
  const gates = new Map();
  const result = await run([
    plainItem('card.png', {
      conflictAction: 'overwrite',
      path: 'Patreon_Downloads/20261118_Sparkle/card.png'
    }),
    plainItem('b.jpg'),
    plainItem('c.jpg'),
    plainItem('d.jpg')
  ], {
    concurrency: 1,
    signal: handle,
    download: async (request) => {
      calls += 1;
      seen.push({ filename: request.filename, conflictAction: request.conflictAction });
      return { ok: true, id: calls };
    },
    wait: (id) => new Promise((resolve) => {
      if (id === 1) {
        resolve({ ok: true, mime: 'image/png' });
        return;
      }
      gates.set(id, resolve);
      handle.abort();
    }),
    cancel: async (id) => {
      cancelled.push(id);
      const release = gates.get(id);
      if (release) release({ ok: false, error: 'USER_CANCELED' });
    }
  });
  assert.strictEqual(calls, 2);
  assert.ok(cancelled.indexOf(2) !== -1);
  assert.strictEqual(seen[0].conflictAction, 'overwrite');
  assert.strictEqual(seen[0].filename, 'Patreon_Downloads/20261118_Sparkle/card.png');
  assert.strictEqual(result.finished, 1);
  assert.strictEqual(result.notDownloaded, 3);
  assert.strictEqual(result.saved.length, 1);
  assert.strictEqual(result.saved[0].path, 'Patreon_Downloads/20261118_Sparkle/card.png');
  assert.strictEqual(result.text, Batch.abortText(1, 3));
  assert.ok(result.text.indexOf('http') === -1);
}

async function testAbortCancelsEveryInflightDownload() {
  const handle = Batch.createAbortHandle();
  let calls = 0;
  const cancelled = [];
  const gates = new Map();
  const result = await run([plainItem('a.jpg'), plainItem('b.jpg'), plainItem('c.jpg')], {
    concurrency: 2,
    signal: handle,
    download: async () => {
      calls += 1;
      return { ok: true, id: calls };
    },
    wait: (id) => new Promise((resolve) => {
      gates.set(id, resolve);
      if (gates.size === 2) handle.abort();
    }),
    cancel: async (id) => {
      cancelled.push(id);
      const release = gates.get(id);
      if (release) release({ ok: false, error: 'USER_CANCELED' });
    }
  });
  assert.strictEqual(calls, 2);
  assert.deepStrictEqual(cancelled.slice().sort(), [1, 2]);
  assert.strictEqual(result.finished, 0);
  assert.strictEqual(result.notDownloaded, 3);
  assert.strictEqual(result.text, Batch.abortText(0, 3));
}

async function testAbortSkipsRetryAndRefresh() {
  const handle = Batch.createAbortHandle();
  let calls = 0;
  let refreshes = 0;
  const result = await run([plainItem('a.jpg', { canRefresh: true, mediaId: '11', postId: '9' })], {
    signal: handle,
    maxAttempts: 3,
    download: async () => {
      calls += 1;
      return { ok: false, error: 'NETWORK_FAILED' };
    },
    sleep: () => new Promise(() => {
      handle.abort();
    }),
    refreshUrl: async () => {
      refreshes += 1;
      return 'https://cdn.example/fresh.jpg';
    }
  });
  assert.strictEqual(calls, 1);
  assert.strictEqual(refreshes, 0);
  assert.strictEqual(result.aborted, true);
  assert.strictEqual(result.finished, 0);
  assert.strictEqual(result.notDownloaded, 1);
  assert.strictEqual(result.text, Batch.abortText(0, 1));
  assert.ok(result.text.indexOf('http') === -1);
  assert.ok(result.text.indexOf('fresh.jpg') === -1);
}

async function testBrowserCancelIsNotBatchAbort() {
  let calls = 0;
  const result = await run([plainItem('a.jpg', { canRefresh: true, mediaId: '11', postId: '9' })], {
    download: async () => {
      calls += 1;
      return { ok: true, id: 7 };
    },
    wait: async () => ({ ok: false, error: 'USER_CANCELED' }),
    refreshUrl: async () => 'https://cdn.example/should-not-refresh.jpg'
  });
  assert.strictEqual(calls, 1);
  assert.strictEqual(result.aborted, undefined);
  assert.ok(result.text.indexOf('已中止下載') === -1);
  assert.ok(result.text.indexOf('a.jpg：下載已取消（USER_CANCELED）') !== -1);
  assert.strictEqual(result.failed.length, 1);
  assert.ok(result.text.indexOf('http') === -1);
}

const popupJs = fs.readFileSync(path.join(root, 'popup.js'), 'utf8');
const popupHtml = fs.readFileSync(path.join(root, 'popup.html'), 'utf8');
const stage = fs.readFileSync(path.join(root, 'scripts/stage-firefox.py'), 'utf8');
assert.ok(popupHtml.includes('download-batch.js'));
assert.ok(popupHtml.indexOf('download-path.js') < popupHtml.indexOf('download-batch.js'));
assert.ok(popupHtml.includes('id="download-progress"'));
assert.ok(popupHtml.includes('id="progress-track"'));
assert.ok(popupHtml.includes('role="progressbar"'));
assert.ok(popupHtml.includes('id="progress-fill"'));
assert.ok(popupJs.includes('batch.runDownloadBatch(items'));
assert.ok(popupJs.includes("typeof batch.runDownloadBatch !== 'function'"));
assert.ok(popupJs.includes('chrome.downloads.onChanged'));
assert.ok(popupJs.includes('pageRefreshDownloadUrls'));
assert.ok(popupJs.includes('plan.paths[index]'));
assert.ok(popupJs.includes('function renderDownloadProgress'));
assert.ok(popupJs.includes('function clearDownloadProgress'));
assert.ok(popupJs.includes('bytesReceived'));
assert.ok(popupJs.includes('totalBytes'));
assert.ok(popupJs.includes('DOWNLOAD_BYTE_POLL_MS'));
assert.ok(popupJs.includes('renderDownloadProgress(progress)'));
const progressClearedAt = popupJs.indexOf('clearDownloadProgress();');
const resultStatusAt = popupJs.indexOf('statusEl.innerText = result && result.text');
assert.ok(progressClearedAt !== -1);
assert.ok(resultStatusAt > progressClearedAt);
assert.ok(!popupJs.includes('failedCount'));
assert.ok(stage.includes('download-batch.js'));
assert.ok(popupHtml.includes('id="abort-download-btn"'));
assert.ok(popupHtml.includes('>中止下載</button>'));
const progressAt = popupHtml.indexOf('id="download-progress"');
const abortAt = popupHtml.indexOf('id="abort-download-btn"');
const previewAt = popupHtml.indexOf('id="preview-container"');
assert.ok(progressAt !== -1 && abortAt > progressAt && abortAt < previewAt);
assert.ok(popupHtml.includes('id="duplicate-cancel-btn"'));
assert.ok(popupJs.includes('createAbortHandle'));
assert.ok(popupJs.includes('cancelChromeDownload'));
assert.ok(popupJs.includes('chrome.downloads.cancel'));
assert.ok(popupJs.includes('signal: activeAbort'));
assert.ok(popupJs.includes('result.aborted'));
assert.ok(popupJs.includes('正在中止下載…'));
assert.ok(popupJs.includes('if (!aborted)'));
assert.ok(popupJs.includes("conflictAction: action"));
assert.ok(Batch.isNonImageBody('text/html; charset=utf-8'));
assert.ok(!Batch.isNonImageBody('image/jpeg'));
assert.ok(!Batch.isNonImageBody(''));

testSuccessAfterRefresh()
  .then(testFourFailuresReportDetail)
  .then(testFantiaRetriesWithoutRefresh)
  .then(testUnsafePathIsSavedWithoutRefresh)
  .then(testInvalidFilenameRetriesWithSafePath)
  .then(testSavedPathIsReportedAfterFilenameRetry)
  .then(testOverwriteReplacesOnlyTheConfirmedPath)
  .then(testOverwriteFallbackDoesNotReplaceAnotherPath)
  .then(testTraversalPathIsNotOverwritten)
  .then(testInvalidFilenameStillReported)
  .then(testHtmlBodyIsRetried)
  .then(testConcurrency)
  .then(testProgressStaysQuietOnSuccess)
  .then(testLiveProgressNamesBytesAndRetries)
  .then(testAbortBeforeStartDownloadsNothing)
  .then(testAbortStopsFurtherFilesAndCancelsInflight)
  .then(testAbortKeepsFinishedOverwriteAndSkipsTheRest)
  .then(testAbortCancelsEveryInflightDownload)
  .then(testAbortSkipsRetryAndRefresh)
  .then(testBrowserCancelIsNotBatchAbort)
  .then(() => {
    console.log('download batch tests passed');
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
