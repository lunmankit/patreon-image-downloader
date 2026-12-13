const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const sandbox = { URL, console, Date };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'gallery-scan.js'), 'utf8'), sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'scan-command.js'), 'utf8'), sandbox);
const Scan = sandbox.ScanCommand;

assert.strictEqual(Scan.COMMAND_NAME, 'start-scan');
assert.strictEqual(Scan.DESCRIPTION, '掃瞄目前頁面的圖片');
assert.strictEqual(Scan.pageKind('https://www.patreon.com/posts/1'), 'patreon');
assert.strictEqual(Scan.pageKind('https://fantia.jp/posts/9'), 'fantia');
assert.strictEqual(Scan.pageKind('https://www.fantia.jp/fanclubs/1/posts'), 'fantia');
assert.strictEqual(Scan.pageKind('https://gallery.example/album'), 'generic');
assert.strictEqual(Scan.pageKind(''), '');
assert.strictEqual(Scan.pageKind('chrome://extensions/shortcuts'), '');

function filesOf(kind) {
  const files = Scan.filesForKind(kind);
  return files ? Array.from(files) : null;
}
assert.deepStrictEqual(filesOf('patreon'), ['feed-autoload.js', 'patreon-media.js', 'content.js']);
assert.deepStrictEqual(filesOf('fantia'), ['fantia.js', 'content.js']);
assert.deepStrictEqual(filesOf('generic'), ['gallery-scan.js', 'gallery-content.js']);
assert.strictEqual(filesOf('other'), null);
const patreonFiles = filesOf('patreon');
patreonFiles.push('extra.js');
assert.deepStrictEqual(filesOf('patreon'), ['feed-autoload.js', 'patreon-media.js', 'content.js']);

const tab = { id: 5, url: 'https://www.patreon.com/posts/1' };
const scanning = Scan.emptyState(tab);
assert.strictEqual(scanning.status, 'scanning');
assert.strictEqual(scanning.text, '正在初始化掃瞄...');
assert.strictEqual(Scan.popupView(scanning, tab, scanning.at), 'scanning');
assert.strictEqual(Scan.popupView(scanning, { id: 5, url: 'https://www.patreon.com/posts/2' }, scanning.at), 'ignore');
assert.strictEqual(Scan.popupView(scanning, { id: 9, url: tab.url }, scanning.at), 'ignore');
assert.strictEqual(Scan.popupView(scanning, { id: 0, url: tab.url }, scanning.at), 'ignore');
assert.strictEqual(Scan.popupView(scanning, tab, scanning.at + Scan.TTL_MS + 1), 'ignore');

const updated = Scan.noteStatus(scanning, '正在掃瞄縮圖與原圖...');
assert.strictEqual(updated.status, 'scanning');
assert.strictEqual(updated.text, '正在掃瞄縮圖與原圖...');
assert.strictEqual(Scan.popupView(updated, tab, updated.at), 'scanning');

const finished = Scan.noteComplete(scanning, {
  result: [{ url: 'https://cdn.example/keep.jpg', filename: 'keep.jpg', width: 10, height: 10 }],
  notice: 'loaded ?token-hash=abc123',
  pendingUrls: ['https://cdn.example/page'],
  lockedCount: 2
});
assert.strictEqual(finished.status, 'complete');
assert.strictEqual(finished.result[0].url, 'https://cdn.example/keep.jpg');
assert.strictEqual(finished.result[0].filename, 'keep.jpg');
assert.ok(finished.notice.indexOf('abc123') === -1);
assert.ok(finished.notice.indexOf('token-hash=…') !== -1);
assert.strictEqual(finished.lockedCount, 2);
assert.deepStrictEqual(Array.from(finished.pendingUrls), ['https://cdn.example/page']);
assert.strictEqual(Scan.popupView(finished, tab, finished.at), 'complete');

const failed = Scan.noteError(scanning, 'bad ?token-hash=abc123');
assert.strictEqual(failed.status, 'error');
assert.ok(failed.text.indexOf('掃瞄失敗：') === 0);
assert.ok(failed.text.indexOf('abc123') === -1);
assert.strictEqual(Scan.popupView(failed, tab, failed.at), 'error');

const permission = Scan.noteNeedsPermission(scanning);
assert.strictEqual(permission.status, 'needs-permission');
assert.ok(permission.text.indexOf('允許並掃瞄') !== -1);
assert.strictEqual(Scan.popupView(permission, tab, permission.at), 'needs-permission');

const chromeManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const firefoxManifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.firefox.json'), 'utf8'));
assert.strictEqual(chromeManifest.version, '1.20');
assert.strictEqual(firefoxManifest.version, '1.20');
assert.deepStrictEqual(chromeManifest.commands, firefoxManifest.commands);
assert.strictEqual(chromeManifest.commands['start-scan'].description, Scan.DESCRIPTION);
assert.strictEqual(chromeManifest.commands['start-scan'].suggested_key.default, 'Ctrl+Shift+Y');
assert.strictEqual(chromeManifest.commands['start-scan'].suggested_key.mac, 'Command+Shift+Y');
assert.ok(!chromeManifest.commands._execute_action);
assert.deepStrictEqual(firefoxManifest.background.scripts, ['gallery-scan.js', 'scan-command.js', 'background.js']);
assert.deepStrictEqual(chromeManifest.background, { service_worker: 'background.js' });

const background = fs.readFileSync(path.join(root, 'background.js'), 'utf8');
const popupJs = fs.readFileSync(path.join(root, 'popup.js'), 'utf8');
const popupHtml = fs.readFileSync(path.join(root, 'popup.html'), 'utf8');
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
const stage = fs.readFileSync(path.join(root, 'scripts/stage-firefox.py'), 'utf8');

assert.ok(background.includes("importScripts('scan-command.js')"));
assert.ok(background.includes('chrome.commands.onCommand.addListener(onShortcutCommand)'));
assert.ok(background.includes('function openActionPopup'));
assert.ok(background.includes('openPopup'));
assert.ok(background.includes('shortcutScan'));
assert.ok(background.includes('filesForKind'));
assert.ok(background.includes('permission.html'));
assert.ok(!background.includes('commands.update'));
assert.ok(!background.includes('console.log'));
assert.ok(!background.includes('console.debug'));
const commandAt = background.indexOf('function onShortcutCommand');
const openAt = background.indexOf('openActionPopup();', commandAt);
const beginAt = background.indexOf('return beginShortcutScan(tab);', commandAt);
assert.ok(commandAt !== -1 && openAt > commandAt && beginAt > openAt);

['patreon', 'fantia', 'generic'].forEach((kind) => {
  const files = filesOf(kind);
  assert.ok(popupJs.includes("'" + files.join("', '") + "'"));
});
assert.ok(popupJs.includes('shortcutScan'));
assert.ok(popupJs.includes('function showShortcutScan'));
assert.ok(popupJs.includes('function restoreShortcutScan'));
assert.ok(popupJs.includes('applyScanComplete'));
assert.ok(popupHtml.includes('scan-command.js'));
assert.ok(popupHtml.includes('掃瞄快捷鍵可在瀏覽器的擴充功能快捷鍵設定中更改'));
assert.ok(popupJs.includes(permission.text));
assert.ok(stage.includes('scan-command.js'));
assert.ok(stage.includes('"gallery-scan.js", "scan-command.js", "background.js"'));
assert.ok(readme.includes('v1.20'));
assert.ok(readme.includes('chrome://extensions/shortcuts'));
assert.ok(readme.includes('about:addons'));
assert.ok(readme.includes('Ctrl+Shift+Y'));
assert.ok(readme.includes('中止下載'));
assert.ok(readme.includes('已中止下載。已完成 3 個檔案，未下載 5 個。'));
assert.ok(!readme.includes('v1.19'));

console.log('scan-command.test.js ok');
