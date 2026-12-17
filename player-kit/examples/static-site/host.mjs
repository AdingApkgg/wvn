import {createPlayer, createStaticCatalog} from './player/src/index.mjs';
import {catalogOptions, editions} from './config.mjs';

const el = id => document.getElementById(id);
const status = text => { el('status').textContent = text; };
const warn = text => {
  el('error').hidden = !text;
  el('error').textContent = text;
};
const errorText = error => error.code || error.message || String(error);
let catalog, player;

const selectedVersion = () => el('edition').querySelector('input:checked').value;

function selectEdition() {
  const row = catalog.find({versionId: selectedVersion()});
  el('title').textContent = row.title;
  el('meta').textContent = [row.engine, row.externalIds?.vndb, '目录签名已验证'].filter(Boolean).join('  ·  ');
  status('已选定版本，准备时才会读取游戏资源。');
}

async function init() {
  el('reload').hidden = true;
  warn('');
  try {
    if (!window.isSecureContext) throw Error('请使用 HTTPS 或本机回环地址');
    catalog = await createStaticCatalog({...catalogOptions, signal: AbortSignal.timeout(20000)});
    // 只展示宿主选择的版本。同一 VNDB 编号可能对应多份翻译或引擎版本。
    const rows = editions.flatMap(({vndb, versionId}) =>
      catalog.findAll({vndb}).filter(item => item.versionId === versionId));
    if (!rows.length) throw Error('示例版本已变更，请检查 config.mjs 中的版本映射');
    el('choices').replaceChildren(...rows.map((row, index) => {
      const label = document.createElement('label');
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'version';
      radio.value = row.versionId;
      radio.checked = index === 0;
      label.append(radio, [row.editionLabel || row.title, row.engine].filter(Boolean).join(' · '));
      return label;
    }));
    selectEdition();
    el('edition').disabled = el('prepare').disabled = false;
  } catch (error) {
    el('meta').textContent = '目录不可用';
    warn(errorText(error));
    status('未加载游戏。请检查网络、公钥和允许的资源域名。');
    el('reload').hidden = false;
  }
}

async function leave() {
  const active = player;
  if (!active) return;
  el('exit').disabled = el('cancel').disabled = el('menu').disabled = el('start').disabled = true;
  const playing = ['playing', 'ended'].includes(active.state);
  try {
    if (playing) status('正在保存…');
    const result = await active.close();
    if (!result.closed) throw Error('保存未完成，请保留页面并重试。');
    player = undefined;
    el('reader').hidden = el('ask').hidden = el('start').hidden = el('cancel').hidden = true;
    el('shelf').hidden = el('prepare').hidden = false;
    el('edition').disabled = el('prepare').disabled = false;
    el('name').value = '';
    warn('');
    status(playing ? '已退出。再次进入同一版本后，可从游戏菜单读档。' : '已取消。');
    el('prepare').focus();
  } catch (error) {
    warn(errorText(error));
    status('未退出');
  } finally {
    el('exit').disabled = el('cancel').disabled = el('start').disabled = false;
    el('menu').disabled = player?.state !== 'playing';
  }
}

async function prepare() {
  if (player) return;
  warn('');
  el('prepare').disabled = el('edition').disabled = true;
  status('读取已签名目录对应的清单…');
  let active;
  try {
    active = player = createPlayer(el('game'), catalog.source);
    el('cancel').hidden = false;
    active.onEvent(event => {
      if (player !== active) return;
      if (event.type === 'progress' && ['preparing','starting'].includes(active.state)) {
        status('已读取 ' + (event.bytes / 1048576).toFixed(1) + ' MiB');
      }
      if (event.type === 'ended') void leave();
      if (event.type === 'error') warn(event.scope === 'background' ? '后台预载已暂停 · ' + event.code : event.code);
      if (event.type === 'saved') status('已保存到本机');
      if (event.type === 'started') {
        el('menu').disabled = false;
        el('exit').textContent = '保存并退出';
        status('本机存档');
      }
    });
    const info = await active.prepare({versionId: selectedVersion()});
    if (player !== active) return;
    el('ask').hidden = !info.needsPlayerName;
    el('prepare').hidden = true;
    el('start').hidden = false;
    status('准备完成，点击开始阅读。');
    el(info.needsPlayerName ? 'name' : 'start').focus();
  } catch (error) {
    if (player !== active || active?.state === 'closed') return;
    if (player) await leave();
    el('prepare').disabled = el('edition').disabled = false;
    warn('资源准备失败 · ' + errorText(error));
  }
}

async function start() {
  const active = player;
  if (active?.state !== 'prepared') return;
  warn('');
  el('shelf').hidden = true;
  el('reader').hidden = false;
  el('exit').textContent = '取消启动';
  status('正在启动…');
  try {
    // 从真实的用户点击直接启动，便于浏览器允许音视频播放。
    await active.start({playerName: el('name').value});
  } catch (error) {
    if (player !== active || active.state === 'closed') return;
    if (active.state === 'prepared' && error.message !== 'LAUNCH_EXPIRED') {
      el('shelf').hidden = false;
      el('reader').hidden = true;
      status('请检查输入后再试。');
    } else await leave();
    warn('启动失败 · ' + errorText(error));
  }
}

el('edition').onchange = selectEdition;
el('prepare').onclick = prepare;
el('start').onclick = start;
el('menu').onclick = () => player?.menu();
el('exit').onclick = el('cancel').onclick = leave;
el('reload').onclick = init;
init();
