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
vm.runInContext(fs.readFileSync(path.join(root, 'download-history.js'), 'utf8'), sandbox);
const History = sandbox.DownloadHistory;

const HASH = 'f3ce039176cc4694aaa48f782c17bf0d';
const SECRET = 'https://c10.patreonusercontent.com/4/patreon-media/p/post/163709981/'
  + HASH + '/eyJhbGciOiJIUzI1NiJ9.payload.sig/1.jpg?token-time=1&token-hash=supersecret&share_token=jwt';
const OTHER_RENDITION = 'https://c10.patreonusercontent.com/4/patreon-media/p/post/163709981/'
  + HASH + '/eyJ3IjoxMDB9/1.jpg?token-hash=different';

assert.strictEqual(History.contentKey(SECRET), 'hash:' + HASH);
assert.strictEqual(History.contentKey(OTHER_RENDITION), History.contentKey(SECRET));
assert.ok(History.contentKey(SECRET).indexOf('supersecret') === -1);
assert.ok(History.contentKey(SECRET).indexOf('eyJ') === -1);

const fileA = 'https://www.patreon.com/file?token-hash=supersecret&h=174139933&m=11';
const fileB = 'https://www.patreon.com/file?h=174139933&m=11&token-time=9';
assert.strictEqual(History.contentKey(fileA), 'file:174139933:11:');
assert.strictEqual(History.contentKey(fileA), History.contentKey(fileB));
assert.notStrictEqual(
  History.contentKey('https://www.patreon.com/file?h=10&i=1'),
  History.contentKey('https://www.patreon.com/file?h=10&i=2')
);

const fantiaA = 'https://c.fantia.jp/uploads/post/art.jpg?token=supersecret';
const fantiaB = 'https://c.fantia.jp/uploads/post/art.jpg?token=other';
assert.strictEqual(History.contentKey(fantiaA), History.contentKey(fantiaB));
assert.ok(History.contentKey(fantiaA).indexOf('supersecret') === -1);

const entry = History.ledgerEntry({
  url: SECRET,
  filename: 'card.png?token-hash=supersecret',
  path: 'Patreon_Downloads/20261118_Our Cute Sparkle~/card.png',
  postId: '163709981',
  mediaId: '725534910'
}, 'Patreon_Downloads/20261118_Our Cute Sparkle~/card.png');
assert.strictEqual(entry.root, 'Patreon_Downloads');
assert.strictEqual(entry.postId, '163709981');
assert.strictEqual(entry.mediaId, '725534910');
assert.strictEqual(entry.contentKey, 'hash:' + HASH);
assert.ok(entry.path.indexOf('~') === -1);
assert.ok(JSON.stringify(entry).indexOf('supersecret') === -1);
assert.ok(JSON.stringify(entry).indexOf('eyJ') === -1);
assert.ok(!Object.prototype.hasOwnProperty.call(entry, 'url'));

function planned(extra) {
  return Object.assign({
    url: SECRET,
    filename: 'card.png',
    path: 'Patreon_Downloads/20261026_Art card/card.png',
    postId: '163709981',
    mediaId: '725534910'
  }, extra || {});
}

function download(extra) {
  return Object.assign({
    id: 1,
    state: 'complete',
    exists: true,
    filename: 'C:\\Users\\Kit\\Downloads\\Patreon_Downloads\\20261026_Art card\\card.png',
    url: SECRET
  }, extra || {});
}

function found(items, history, ledger) {
  return History.findDuplicates(items, history || [], ledger || []);
}

const exact = found([planned()], [download()]);
assert.strictEqual(exact.existing.length, 1);
assert.strictEqual(exact.fresh.length, 0);
assert.strictEqual(exact.existing[0].reason, 'same-path');
assert.strictEqual(exact.existing[0].filename, 'card.png');
assert.ok(exact.existing[0].path.indexOf('C:\\') === -1);
assert.ok(exact.existing[0].path.indexOf('Users') === -1);
assert.ok(JSON.stringify(exact).indexOf('supersecret') === -1);
assert.ok(JSON.stringify(exact).indexOf('eyJ') === -1);

const posix = found([planned({
  path: 'Fantia_Downloads/20261026_Art/art.jpg',
  filename: 'art.jpg',
  url: fantiaA,
  postId: '55',
  mediaId: ''
})], [download({
  id: 2,
  filename: '/home/kit/Downloads/Fantia_Downloads/20261026_Art/art.jpg',
  url: fantiaB
})]);
assert.strictEqual(posix.existing[0].reason, 'same-path');

const looseFolder = found([planned({
  path: 'Patreon_Downloads/20261118_Our Cute Sparkle/Chun Refill Patreon Sets-18.jpg',
  filename: 'Chun Refill Patreon Sets-18.jpg',
  mediaId: ''
})], [download({
  id: 3,
  filename: '/home/kit/Downloads/Patreon_Downloads/20261118_Our_Cute_Sparkle~/Chun Refill Patreon Sets-18.jpg',
  url: 'https://www.patreon.com/file?h=163709981&m=88'
})]);
assert.strictEqual(looseFolder.existing.length, 1);
assert.ok(looseFolder.existing[0].reason === 'same-name' || looseFolder.existing[0].reason === 'same-post');

const postFolder = found([planned({
  path: 'Patreon_Downloads/20261118_Our Cute Sparkle/Chun Refill Patreon Sets-19.jpg',
  filename: 'Chun Refill Patreon Sets-19.jpg',
  postId: '174139933',
  mediaId: '',
  url: 'https://www.patreon.com/file?h=174139933&m=19'
})], [download({
  id: 4,
  filename: 'C:/Users/Kit/Downloads/Patreon_Downloads/174139933/Chun Refill Patreon Sets-19.jpg',
  url: 'https://cdn.example/old.jpg?token-hash=supersecret'
})]);
assert.strictEqual(postFolder.existing.length, 1);
assert.strictEqual(postFolder.existing[0].reason, 'post-folder');
assert.ok(JSON.stringify(postFolder).indexOf('supersecret') === -1);

const otherPost = found([planned({
  path: 'Patreon_Downloads/20261026_Hello_22/one.jpg',
  filename: 'one.jpg',
  postId: '22',
  mediaId: '',
  url: 'https://c10.patreonusercontent.com/4/patreon-media/p/post/22/' + HASH + '/eyJ3IjoxMDB9/1.jpg?token-hash=supersecret'
})], [download({
  id: 5,
  filename: '/home/kit/Downloads/Patreon_Downloads/20261026_Hello_11/one.jpg',
  url: 'https://c10.patreonusercontent.com/4/patreon-media/p/post/11/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/eyJ3IjoxMDB9/1.jpg'
})]);
assert.strictEqual(otherPost.existing.length, 0);
assert.strictEqual(otherPost.fresh.length, 1);

const samePostOtherFolder = found([planned({
  path: 'Patreon_Downloads/20261026_Hello/one.jpg',
  filename: 'one.jpg',
  postId: '11',
  mediaId: '',
  url: fileA
})], [download({
  id: 6,
  filename: '/home/kit/Downloads/Patreon_Downloads/flat-name/one.jpg',
  url: 'https://c10.patreonusercontent.com/4/patreon-media/p/post/11/' + HASH + '/1.jpg?token-hash=supersecret'
})]);
assert.strictEqual(samePostOtherFolder.existing.length, 1);
assert.strictEqual(samePostOtherFolder.existing[0].reason, 'same-post');

const flatSamePost = found([planned({
  path: 'Patreon_Downloads/20261026_Hello/DSC00534.jpg',
  filename: 'DSC00534.jpg',
  postId: '11',
  mediaId: '',
  url: ''
})], [download({
  id: 7,
  filename: '/home/kit/Downloads/Patreon_Downloads/DSC00534.jpg',
  url: '',
  postId: '11'
})]);
assert.strictEqual(flatSamePost.existing.length, 1);

const flatOtherPost = found([planned({
  path: 'Patreon_Downloads/20261026_Hello/DSC00534.jpg',
  filename: 'DSC00534.jpg',
  postId: '22',
  mediaId: '',
  url: ''
})], [download({
  id: 8,
  filename: '/home/kit/Downloads/Patreon_Downloads/DSC00534.jpg',
  url: '',
  postId: '11'
})]);
assert.strictEqual(flatOtherPost.existing.length, 0);

const flatDistinctive = found([planned({
  path: 'Gallery_Downloads/vacation/DSC00534.jpg',
  filename: 'DSC00534.jpg',
  postId: '',
  mediaId: '',
  url: ''
})], [download({
  id: 9,
  filename: '/home/kit/Downloads/Gallery_Downloads/DSC00534.jpg',
  url: ''
})]);
assert.strictEqual(flatDistinctive.existing.length, 1);
assert.strictEqual(flatDistinctive.existing[0].reason, 'same-leaf');

const flatGeneric = found([planned({
  path: 'Gallery_Downloads/album/image_001.jpg',
  filename: 'image_001.jpg',
  postId: '',
  mediaId: '',
  url: ''
})], [download({
  id: 10,
  filename: '/home/kit/Downloads/Gallery_Downloads/image_001.jpg',
  url: ''
})]);
assert.strictEqual(flatGeneric.existing.length, 0);

const otherRoot = found([planned({
  path: 'Patreon_Downloads/art.jpg',
  filename: 'art.jpg',
  postId: '',
  mediaId: '',
  url: ''
})], [download({
  id: 11,
  filename: '/home/kit/Downloads/Fantia_Downloads/art.jpg',
  url: ''
})]);
assert.strictEqual(otherRoot.existing.length, 0);

const contentMatch = found([planned({
  path: 'Patreon_Downloads/20261026_New folder/card.png',
  filename: 'card.png',
  postId: '',
  mediaId: '',
  url: OTHER_RENDITION
})], [download({
  id: 12,
  filename: '/home/kit/Downloads/Patreon_Downloads/somewhere-else/card.png',
  url: SECRET
})]);
assert.strictEqual(contentMatch.existing.length, 1);
assert.strictEqual(contentMatch.existing[0].reason, 'same-image');

const mediaOnly = found([planned({
  filename: 'renamed.png',
  path: 'Patreon_Downloads/20261026_Art/renamed.png',
  url: ''
})], [], [{
  path: 'Patreon_Downloads/old/card.png',
  root: 'Patreon_Downloads',
  folder: 'old',
  leaf: 'card.png',
  postId: '163709981',
  mediaId: '725534910',
  contentKey: '',
  at: 1
}]);
assert.strictEqual(mediaOnly.existing.length, 1);
assert.strictEqual(mediaOnly.existing[0].reason, 'same-media');
assert.strictEqual(mediaOnly.existing[0].filename, 'renamed.png');

const interrupted = found([planned()], [download({ state: 'interrupted', exists: false })]);
assert.strictEqual(interrupted.existing.length, 0);

const inProgress = found([planned()], [download({ state: 'in_progress', exists: false })]);
assert.strictEqual(inProgress.existing.length, 0);

const removed = found([planned()], [download({ exists: false })]);
assert.strictEqual(removed.existing.length, 1);
const removedModel = History.warningModel(removed);
assert.ok(removedModel.lines[0].note.indexOf('檔案可能已移動或刪除') !== -1);

const stillThere = found([planned()], [
  download({ id: 20, exists: false }),
  download({ id: 21, exists: true, filename: '/home/kit/Downloads/Patreon_Downloads/20261026_Art card/card.png' })
]);
const stillModel = History.warningModel(stillThere);
assert.ok(stillModel.lines[0].note.indexOf('移動') === -1);

const uniquify = found([planned({
  path: 'Patreon_Downloads/sparkle-01.jpg',
  filename: 'sparkle-01.jpg',
  postId: '',
  mediaId: '',
  url: ''
})], [download({
  id: 22,
  filename: '/home/kit/Downloads/Patreon_Downloads/sparkle-01 (1).jpg',
  url: ''
})]);
assert.strictEqual(uniquify.existing.length, 1);
assert.strictEqual(uniquify.existing[0].reason, 'same-path');

const shortened = found([planned({
  path: 'Patreon_Downloads/' + ('20261026_' + 'A'.repeat(40)) + '/photo-name.jpg',
  filename: 'photo-name.jpg',
  postId: '',
  mediaId: '',
  url: ''
})], [download({
  id: 23,
  filename: '/home/kit/Downloads/Patreon_Downloads/' + ('20261026_' + 'A'.repeat(24)) + '/photo-name.jpg',
  url: ''
})]);
assert.strictEqual(shortened.existing.length, 1);
assert.strictEqual(shortened.existing[0].reason, 'same-name');

const mixed = found([
  planned({ filename: 'keep.jpg', path: 'Patreon_Downloads/keep.jpg', postId: '', mediaId: '', url: '' }),
  planned({ filename: 'new.jpg', path: 'Patreon_Downloads/new.jpg', postId: '9', mediaId: '', url: 'https://cdn.example/new.jpg' })
], [download({
  id: 24,
  filename: '/home/kit/Downloads/Patreon_Downloads/keep.jpg',
  url: ''
})]);
assert.strictEqual(mixed.existing.length, 1);
assert.strictEqual(mixed.existing[0].filename, 'keep.jpg');
assert.strictEqual(mixed.fresh.length, 1);
assert.strictEqual(mixed.fresh[0].index, 1);

const secretName = found([planned({
  filename: 'card.png?token-hash=supersecret',
  path: 'Patreon_Downloads/card.png'
})], [download()]);
const secretModel = History.warningModel(secretName);
assert.ok(JSON.stringify(secretModel).indexOf('supersecret') === -1);
assert.ok(secretModel.lines[0].name.indexOf('token-hash=…') !== -1);

const many = [];
const manyHistory = [];
for (let i = 0; i < 10; i++) {
  many.push(planned({
    filename: 'f' + i + '.jpg',
    path: 'Patreon_Downloads/f' + i + '.jpg',
    postId: '',
    mediaId: '',
    url: ''
  }));
  manyHistory.push(download({
    id: 100 + i,
    filename: '/home/kit/Downloads/Patreon_Downloads/f' + i + '.jpg',
    url: ''
  }));
}
const manyFound = found(many, manyHistory);
const manyModel = History.warningModel(manyFound);
assert.strictEqual(manyModel.existingCount, 10);
assert.strictEqual(manyModel.freshCount, 0);
assert.strictEqual(manyModel.lines.length, History.PREVIEW_LIMIT);
assert.ok(manyModel.extraText.indexOf('以及其他 2 個檔案。') !== -1);
assert.ok(manyModel.title.indexOf('這 10 個檔案先前都已下載過') !== -1);
assert.strictEqual(manyModel.skipLabel, '略過，不重新下載');
assert.strictEqual(manyModel.overwriteLabel, '覆蓋已下載的 10 個檔案');
assert.strictEqual(manyModel.forceLabel, '仍要重新下載');
assert.strictEqual(manyModel.cancelLabel, '取消');
assert.ok(manyModel.hint.indexOf('不會自動覆蓋') !== -1);
assert.ok(JSON.stringify(manyModel).indexOf('savePath') === -1);

const partialModel = History.warningModel(mixed);
assert.ok(partialModel.title.indexOf('有 1 個檔案先前已下載過') !== -1);
assert.strictEqual(partialModel.skipLabel, '略過已下載（1），只下載新的 1 個');
assert.strictEqual(partialModel.overwriteLabel, '覆蓋已下載（1），並下載新的 1 個');
assert.ok(partialModel.lines[0].note.indexOf('路徑相同') !== -1);

const overwritePlan = History.applyOverwriteChoice([
  { path: 'Patreon_Downloads/20261026_New/card.png', filename: 'card.png', url: 'https://cdn.example/a.jpg?token-hash=supersecret' },
  { path: 'Patreon_Downloads/new.jpg', filename: 'new.jpg', url: 'https://cdn.example/b.jpg' }
], [
  { index: 0, savePath: 'Patreon_Downloads/20261118_Our_Cute_Sparkle~/card.png' },
  { index: 1, savePath: 'Patreon_Downloads/../../secret.jpg' }
]);
assert.strictEqual(overwritePlan[0].conflictAction, 'overwrite');
assert.strictEqual(overwritePlan[0].path, 'Patreon_Downloads/20261118_Our_Cute_Sparkle~/card.png');
assert.strictEqual(overwritePlan[1].conflictAction, 'uniquify');
assert.strictEqual(overwritePlan[1].path, 'Patreon_Downloads/new.jpg');
assert.ok(overwritePlan[0].path.indexOf('supersecret') === -1);
assert.ok(overwritePlan[1].path.indexOf('token') === -1);
assert.strictEqual(mixed.existing[0].savePath, 'Patreon_Downloads/keep.jpg');
assert.ok(JSON.stringify(mixed).indexOf('supersecret') === -1);

const uncertain = History.uncertainModel();
assert.strictEqual(uncertain.uncertain, true);
assert.strictEqual(uncertain.skipLabel, '');
assert.strictEqual(uncertain.overwriteLabel, '');
assert.strictEqual(uncertain.forceLabel, '仍要下載');
assert.ok(uncertain.title.indexOf('無法確認') !== -1);

assert.strictEqual(
  History.withSkipNote('所有圖片已成功下載！', 2),
  '已略過 2 個先前下載過的檔案。\n所有圖片已成功下載！'
);
assert.strictEqual(
  History.withSkipNote('下載結束，有 1 個檔案失敗。\nold.jpg：網路連線失敗（NETWORK_FAILED）', 2).indexOf('下載結束，有 1 個檔案失敗。'),
  '已略過 2 個先前下載過的檔案。\n'.length
);
assert.strictEqual(History.withSkipNote('所有圖片已成功下載！', 0), '所有圖片已成功下載！');
assert.ok(History.nothingNewText(3).indexOf('沒有新圖片需要下載') !== -1);

const queries = History.historyQueries(['a_1.jpg', 'DSC00534.jpg', 'A_1.jpg']);
assert.ok(queries.length >= 2);
queries.forEach((query) => {
  assert.strictEqual(query.state, 'complete');
  assert.ok(query.limit > 0);
  RegExp(query.filenameRegex);
});
const targeted = queries[0].filenameRegex;
const targetedRe = new RegExp(targeted);
assert.ok(targetedRe.test('C:\\Users\\Kit\\Downloads\\Patreon_Downloads\\20261026_Title\\a~1.jpg'));
assert.ok(targetedRe.test('/home/kit/Downloads/Patreon_Downloads/a_1.JPG'));
assert.ok(targetedRe.test('/home/kit/Downloads/Fantia_Downloads/folder/DSC00534.jpg'));
assert.ok(!targetedRe.test('/home/kit/Downloads/Other/a_1.jpg'));
const broad = queries[queries.length - 1].filenameRegex;
assert.ok(new RegExp(broad).test('/home/kit/Downloads/Gallery_Downloads/custom/photo.jpg'));

const leaves = [];
for (let i = 0; i < 11; i++) leaves.push('leaf-' + i + '.jpg');
const chunked = History.historyQueries(leaves);
assert.strictEqual(chunked.length, 3);

const merged = History.mergeLedger([
  { path: 'Patreon_Downloads/old/card.png', root: 'Patreon_Downloads', mediaId: '11', contentKey: 'hash:abc', at: 1 },
  { path: 'Patreon_Downloads/keep.jpg', root: 'Patreon_Downloads', at: 2 }
], [
  { path: 'Patreon_Downloads/new/card.png', root: 'Patreon_Downloads', mediaId: '11', contentKey: 'hash:abc', at: 5 }
]);
assert.strictEqual(merged.length, 2);
assert.strictEqual(merged[0].path, 'Patreon_Downloads/new/card.png');
assert.ok(merged.some((row) => row.path === 'Patreon_Downloads/keep.jpg'));

const capped = [];
for (let i = 0; i < History.LEDGER_LIMIT + 5; i++) {
  capped.push({ path: 'Patreon_Downloads/f' + i + '.jpg', root: 'Patreon_Downloads', at: i });
}
assert.strictEqual(History.mergeLedger([], capped).length, History.LEDGER_LIMIT);

const popupHtml = fs.readFileSync(path.join(root, 'popup.html'), 'utf8');
const popupJs = fs.readFileSync(path.join(root, 'popup.js'), 'utf8');
const stage = fs.readFileSync(path.join(root, 'scripts/stage-firefox.py'), 'utf8');
assert.ok(popupHtml.includes('download-history.js'));
assert.ok(popupHtml.indexOf('download-batch.js') < popupHtml.indexOf('download-history.js'));
assert.ok(popupHtml.indexOf('download-history.js') < popupHtml.indexOf('popup.js'));
assert.ok(popupHtml.includes('id="duplicate-warning"'));
assert.ok(popupHtml.includes('id="duplicate-skip-btn"'));
assert.ok(popupHtml.includes('id="duplicate-overwrite-btn"'));
assert.ok(popupHtml.includes('id="duplicate-force-btn"'));
assert.ok(popupHtml.includes('id="duplicate-cancel-btn"'));
assert.ok(popupJs.includes('history.findDuplicates(items'));
assert.ok(popupJs.includes('DownloadHistory.applyOverwriteChoice(pending.items, pending.existing)'));
assert.ok(popupJs.includes('runBatch(pending.items, 0)'));
assert.ok(popupJs.includes('batch.runDownloadBatch(items'));
assert.ok(popupJs.includes('chrome.downloads.search'));
assert.ok(popupJs.includes('downloadLedger'));
assert.ok(popupJs.includes("request.conflictAction === 'overwrite'"));
assert.ok(popupJs.includes("'uniquify'"));
assert.ok(popupJs.includes('chrome.runtime.lastError'));
assert.ok(popupJs.includes('chrome.downloads.onChanged'));
assert.ok(popupJs.includes('仍要重新下載') || popupJs.includes('forceLabel'));
assert.ok(popupJs.includes('已取消下載。'));
assert.ok(popupJs.includes('正在檢查是否已下載…'));
assert.ok(stage.includes('download-history.js'));
assert.ok(!popupJs.includes('failedCount'));

const chromeManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const firefoxManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.firefox.json'), 'utf8'));
assert.strictEqual(chromeManifest.version, '1.16');
assert.strictEqual(firefoxManifest.version, '1.16');

console.log('download history tests passed');
