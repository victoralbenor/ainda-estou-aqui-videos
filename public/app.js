import { Track } from 'livekit-client';
import { RoomSession, ADAPTIVE_DELIVERY } from './media/room-session.js';
import { Capture } from './media/capture.js';
import { PROFILES } from './media/quality.js';
import { cleanName } from './media/names.js';
import { Diagnostics } from './media/diagnostics.js';

const $ = (id) => document.getElementById(id);
const show = (id) => { $(id).hidden = false; };

function randomId(bytes) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...buf)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function initLanding() {
  show('landing');
  $('create').onclick = () => { location.href = '/r/' + randomId(16); }; // 16 bytes -> 22 chars
}

function initRoom(roomId) {
  show('room');

  const peers = new Map();   // peerId -> peer state
  const tiles = new Map();   // peerId | 'local' -> tile
  let admitted = false;
  let local = null;
  let session;
  let diagnostics;
  const grid = $('grid');
  const canShare = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia);

  // ---------- UI state: sidebar + layouts ----------
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

  const room = $('room');
  const mobileMq = window.matchMedia('(max-width: 720px)');
  let collapsed = lsGet('sidebarCollapsed') === '1';
  let drawerOpen = false; // mobile only; always starts closed

  function applySidebar() {
    room.classList.toggle('collapsed', collapsed);
    room.classList.toggle('drawer-open', drawerOpen);
    const expanded = String(mobileMq.matches ? drawerOpen : !collapsed);
    for (const id of ['collapse', 'expand', 'menu-fab']) $(id).setAttribute('aria-expanded', expanded);
  }
  function toggleSidebar() {
    if (mobileMq.matches) drawerOpen = !drawerOpen;
    else { collapsed = !collapsed; lsSet('sidebarCollapsed', collapsed ? '1' : '0'); }
    applySidebar();
    const open = mobileMq.matches ? drawerOpen : !collapsed;
    const btn = $(open ? 'collapse' : mobileMq.matches ? 'menu-fab' : 'expand');
    if (btn && btn.offsetParent !== null) btn.focus({ preventScroll: true });
  }
  $('collapse').onclick = toggleSidebar;
  $('expand').onclick = toggleSidebar;
  $('menu-fab').onclick = toggleSidebar;
  $('backdrop').onclick = () => { drawerOpen = false; applySidebar(); };
  const onMqChange = () => { drawerOpen = false; applySidebar(); };
  if (mobileMq.addEventListener) mobileMq.addEventListener('change', onMqChange);
  else if (mobileMq.addListener) mobileMq.addListener(onMqChange);
  applySidebar();

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.key === 'Escape' && drawerOpen) { drawerOpen = false; applySidebar(); return; }
    if (e.key !== 'b' && e.key !== 'B') return;
    const a = document.activeElement;
    if (a && (/^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) || a.isContentEditable)) return;
    if ($('who').open) return;
    e.preventDefault();
    toggleSidebar();
  });

  const LAYOUTS = { grid: 'Grade', spotlight: 'Destaque', row: 'Lado a lado', focus: 'Foco' };
  let layout = Object.prototype.hasOwnProperty.call(LAYOUTS, lsGet('layout')) ? lsGet('layout') : 'grid';
  let selectedKey = null; // null = auto (most recent remote sharer, else local)
  let tileSeq = 0;
  const layoutBtns = [...document.querySelectorAll('#layouts [data-layout]')];
  layoutBtns.forEach((b) => { b.onclick = () => { layout = b.dataset.layout; lsSet('layout', layout); relayout(); }; });

  function resolveSelected() {
    if (!tiles.size) return null;
    if (selectedKey && tiles.has(selectedKey)) return selectedKey;
    selectedKey = null;
    let best = null;
    for (const t of tiles.values()) if (t.key !== 'local' && (!best || t.seq > best.seq)) best = t;
    if (best) return best.key;
    return tiles.has('local') ? 'local' : tiles.keys().next().value;
  }

  const orderedTiles = () => [...grid.children].map((el) => el._tile).filter(Boolean);

  function stepFocus(d) {
    const list = orderedTiles();
    if (list.length < 2) return;
    const i = list.findIndex((t) => t.key === resolveSelected());
    selectedKey = list[(i + d + list.length) % list.length].key;
    relayout();
  }
  $('focus-prev').onclick = () => stepFocus(-1);
  $('focus-next').onclick = () => stepFocus(1);

  // Grade: pick the columns/rows that make 16:9 tiles as large as possible in the area.
  function fitGrid() {
    const n = tiles.size;
    if (layout !== 'grid' || !n) return;
    const W = grid.clientWidth, H = grid.clientHeight;
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 8;
    let cols = n === 1 ? 1 : n <= 4 ? 2 : 3;
    if (W > 0 && H > 0) {
      let bestW = -1;
      for (let c = 1; c <= n; c++) {
        const r = Math.ceil(n / c);
        const w = Math.min((W - (c - 1) * gap) / c, ((H - (r - 1) * gap) / r) * 16 / 9);
        if (w > bestW + 0.5) { bestW = w; cols = c; }
      }
    }
    grid.style.setProperty('--cols', cols);
    grid.style.setProperty('--rows', Math.ceil(n / cols));
  }
  if (window.ResizeObserver) new ResizeObserver(fitGrid).observe(grid);

  function relayout() {
    const sel = resolveSelected();
    grid.className = 'layout-' + layout + (tiles.size > 1 ? ' has-thumbs' : '');
    for (const t of tiles.values()) t.el.classList.toggle('main', t.key === sel);
    for (const b of layoutBtns) {
      const on = b.dataset.layout === layout;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    }
    $('layout-name').textContent = LAYOUTS[layout];
    const nav = $('focusnav');
    nav.hidden = !(layout === 'focus' && tiles.size > 1);
    if (!nav.hidden) {
      const list = orderedTiles();
      const i = list.findIndex((t) => t.key === sel);
      $('focus-label').textContent = `${i + 1}/${list.length} · ${tiles.get(sel).label.textContent}`;
    }
    fitGrid();
  }

  function setShareUI(live) {
    for (const id of ['share', 'share-rail']) $(id).classList.toggle('live', live);
    const text = live ? 'Parar de compartilhar' : 'Compartilhar tela';
    $('share').querySelector('.lbl').textContent = text;
    $('share-rail').title = text;
    $('share-rail').setAttribute('aria-label', text);
  }

  // ---------- name ----------
  let myName = '';
  try { myName = localStorage.getItem('name') || ''; } catch { /* ignore */ }
  if (!myName) {
    myName = 'convidado-' + String(Math.floor(Math.random() * 10000)).padStart(4, '0');
    try { localStorage.setItem('name', myName); } catch { /* ignore */ }
  }
  $('name').value = myName;
  function setMyName(value) {
    myName = cleanName(value);
    $('name').value = myName;
    try { localStorage.setItem('name', myName); } catch { /* ignore */ }
    if (admitted) session.room.localParticipant.setName(myName).catch(() => setStatus('Não foi possível atualizar o nome.'));
    const t = tiles.get('local');
    if (t) t.label.textContent = myName + ' (você)';
    renderPeers();
    relayout();
  }
  $('name').onchange = () => setMyName($('name').value);

  // Ask for a name on join. The click also unlocks audio autoplay for remote tiles.
  function askName() {
    return new Promise((resolve) => {
      const dlg = $('who');
      const input = $('who-name');
      input.value = /^(convidado|guest)-\d{4}$/.test(myName) ? '' : myName;
      dlg.addEventListener('cancel', (e) => e.preventDefault()); // Esc can't skip it
      dlg.addEventListener('close', () => { setMyName(input.value); resolve(); }, { once: true });
      dlg.showModal();
      input.focus();
    });
  }

  async function copyLink() {
    const lbl = $('copy').querySelector('.lbl');
    try {
      await navigator.clipboard.writeText(location.href);
      lbl.textContent = 'Copiado!';
      $('copy-rail').title = 'Copiado!';
    } catch {
      prompt('Copie este link:', location.href);
    }
    setTimeout(() => { lbl.textContent = 'Copiar link'; $('copy-rail').title = 'Copiar link'; }, 1500);
  }
  $('copy').onclick = copyLink;
  $('copy-rail').onclick = copyLink;

  if (!canShare) {
    $('share').hidden = true;
    $('share-rail').hidden = true;
    $('quality-group').hidden = true;
    show('viewonly');
  }

  // Reconcile publication state independently from current subscription state.
  const attachments = new Map();
  function reconcile(sdkRoom) {
    const present = new Set();
    for (const participant of sdkRoom.remoteParticipants.values()) {
      const id = participant.identity; present.add(id);
      const name = cleanName(participant.name);
      const video = [...participant.trackPublications.values()].find(p => p.source === Track.Source.ScreenShare);
      const audio = [...participant.trackPublications.values()].find(p => p.source === Track.Source.ScreenShareAudio);
      peers.set(id, { id, name, sharing: !!video });
      let t = tiles.get(id);
      if (video && !t) { t = makeTile(id, name, false); tiles.set(id, t); grid.append(t.el); }
      if (!video && t) { removeTile(id); t = null; }
      if (t) { t.label.textContent = name; t.publicationId = video?.trackSid; }
      const previous = attachments.get(id) || {};
      if (previous.video !== video?.track || previous.tile !== t) {
        previous.video?.detach();
        if (t && video?.track) { video.track.attach(t.video); t.video.muted = true; }
      }
      let audioElement = previous.audioElement;
      if (previous.audio !== audio?.track) {
        previous.audio?.detach(); audioElement?.remove(); audioElement = null;
        if (audio?.track) { audioElement = document.createElement('audio'); audioElement.autoplay = true; audio.track.attach(audioElement); document.body.append(audioElement); }
      }
      if (t) { t.audio = audioElement; if (audioElement) { audioElement.muted = t.userMuted; audioElement.volume = t.volume; audioElement.play().catch(() => { t.enable.hidden = false; }); } }
      attachments.set(id, { video: video?.track, audio: audio?.track, audioElement, tile: t });
    }
    for (const id of peers.keys()) if (!present.has(id)) {
      const old = attachments.get(id); old?.video?.detach(); old?.audio?.detach(); old?.audioElement?.remove(); attachments.delete(id); peers.delete(id); removeTile(id);
    }
    renderPeers();
  }

  // ---------- tiles ----------
  function makeTile(key, name, isLocal) {
    const el = document.createElement('div');
    el.className = 'tile';
    const video = document.createElement('video');
    video.autoplay = true;
    video.playsInline = true;
    video.muted = isLocal;
    el.append(video);

    const info = document.createElement('div');
    info.className = 'info';
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = isLocal ? name + ' (você)' : name;
    const stats = document.createElement('span');
    stats.className = 'stats';
    info.append(label, stats);
    el.append(info);

    const t = { key, el, video, label, stats, userMuted: false, volume: 1, seq: ++tileSeq };
    el._tile = t;
    // In spotlight/focus a single click selects the tile (double-click still goes fullscreen).
    el.addEventListener('click', (e) => {
      if (e.target.closest('.bar, .enable-audio')) return;
      if ((layout === 'spotlight' || layout === 'focus') && selectedKey !== key) {
        selectedKey = key;
        relayout();
      }
    });

    const bar = document.createElement('div');
    bar.className = 'bar';
    if (!isLocal) {
      const mute = document.createElement('button');
      mute.textContent = 'Silenciar';
      mute.onclick = () => {
        t.userMuted = !t.userMuted;
        if (t.audio) t.audio.muted = t.userMuted;
        mute.textContent = t.userMuted ? 'Ativar som' : 'Silenciar';
      };
      const vol = document.createElement('input');
      vol.type = 'range';
      vol.min = 0; vol.max = 1; vol.step = 0.01; vol.value = 1;
      vol.setAttribute('aria-label', 'Volume');
      vol.oninput = () => { t.volume = Number(vol.value); if (t.audio) t.audio.volume = t.volume; };
      bar.append(mute, vol);

      const enable = document.createElement('button');
      enable.className = 'enable-audio';
      enable.textContent = 'Clique para ativar o áudio';
      enable.hidden = true;
      enable.onclick = () => {
        if (t.audio) t.audio.muted = t.userMuted;
        session.room.startAudio().then(() => { enable.hidden = true; }).catch(() => setStatus('Clique novamente para ativar o áudio.'));
      };
      el.append(enable);
      t.enable = enable;
    }
    const spacer = document.createElement('span');
    spacer.className = 'grow';
    const fs = document.createElement('button');
    fs.textContent = 'Tela cheia';
    fs.onclick = () => toggleFullscreen(el);
    bar.append(spacer, fs);
    el.append(bar);
    video.ondblclick = () => toggleFullscreen(el);

    return t;
  }

  function toggleFullscreen(el) {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => {});
  }

  function removeTile(key) {
    const p = peers.get(key);
    if (p) p.sharing = false;
    const t = tiles.get(key);
    if (t) {
      t.video.srcObject = null;
      t.el.remove();
      tiles.delete(key);
    }
    renderPeers();
  }

  function renderPeers() {
    const ul = $('people');
    ul.textContent = '';
    const add = (name, sharing, you) => {
      const li = document.createElement('li');
      const nm = document.createElement('span');
      nm.className = 'name';
      nm.textContent = name + (you ? ' (você)' : '');
      li.append(nm);
      if (sharing) {
        const tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = 'LIVE';
        li.append(tag);
      }
      ul.append(li);
    };
    add(myName, !!local, true);
    for (const p of peers.values()) add(p.name, p.sharing, false);
    $('empty').hidden = tiles.size > 0;
    relayout();
  }

  function setStatus(text) { $('status').textContent = text; }

  const profileSelect = $('profile');
  for (const [key, profile] of Object.entries(PROFILES)) {
    const option = document.createElement('option'); option.value = key; option.textContent = profile.label; profileSelect.append(option);
  }
  profileSelect.value = Object.hasOwn(PROFILES, lsGet('profile')) ? lsGet('profile') : 'balanced';
  profileSelect.onchange = () => { lsSet('profile', profileSelect.value); };
  const capture = new Capture({
    publish: (raw, profile) => session.publish(raw, profile),
    unpublish: publication => session.unpublish(publication),
    warning: text => setStatus(text),
    changed: state => {
      local = state.stream ? { stream: state.stream } : null;
      const sharing = state.state === 'sharing';
      setShareUI(sharing);
      for (const id of ['share', 'share-rail']) $(id).disabled = !admitted || !['idle', 'sharing'].includes(state.state);
      profileSelect.disabled = state.state !== 'idle';
      if (sharing && !tiles.has('local')) {
        const tile = makeTile('local', myName, true); tile.video.srcObject = state.stream; tiles.set('local', tile); grid.append(tile.el);
      }
      if (!local) removeTile('local');
      $('noaudio').hidden = !sharing || !!state.stream?.getAudioTracks().length;
      renderPeers();
    },
  });
  const shareClick = () => { if (!admitted) return; if (capture.state === 'sharing') void capture.stop(); else if (capture.state === 'idle') void capture.start(profileSelect.value); };
  $('share').onclick = shareClick; $('share-rail').onclick = shareClick;
  for (const id of ['share', 'share-rail']) $(id).disabled = true;
  session = new RoomSession({ reconcile, status: setStatus,
    terminal: () => {
      admitted = false; diagnostics?.stop(); void capture.stop();
      for (const [id, old] of attachments) { old.video?.detach(); old.audio?.detach(); old.audioElement?.remove(); removeTile(id); }
      attachments.clear(); peers.clear(); renderPeers();
      $('rejoin').hidden = false; setStatus('Desconectado. Entre novamente para continuar.');
    },
    audioBlocked: () => { for (const t of tiles.values()) if (t.enable) t.enable.hidden = false; },
  });
  const aliases = new Map();
  let joining = false;
  async function connect() {
    if (joining || admitted) return;
    joining = true; $('rejoin').hidden = true; setStatus('Entrando…');
    try {
      await capture.stop();
      await session.connect(roomId, myName); admitted = true;
      for (const id of ['share', 'share-rail']) $(id).disabled = false;
      setStatus('Conectado');
      diagnostics?.stop();
      const uiStats = new Map();
      diagnostics = new Diagnostics({
        sink: sample => {
          uiStats.set(sample.publicationId + ':' + sample.encodingId, sample);
          for (const [key, value] of uiStats) if (sample.monotonicTimestamp - value.monotonicTimestamp > 3000) uiStats.delete(key);
          for (const t of tiles.values()) {
            const rows = [...uiStats.values()].filter(r => t.key === 'local' ? r.direction === 'outbound' && r.codec?.startsWith('video/') : r.publicationId === t.publicationId);
            if (!rows.length) continue;
            const current = rows.at(-1), m = current.metrics;
            const bitrate = rows.reduce((total, r) => total + (typeof r.bitrate === 'number' ? r.bitrate : 0), 0);
            t.stats.textContent = `${m.frameWidth}×${m.frameHeight} · ${m.framesPerSecond} fps · ${(bitrate / 1e6).toFixed(2)} Mbps`;
          }
        },
        context: () => ({ profile: profileSelect.value, deliveryMode: ADAPTIVE_DELIVERY ? 'adaptive-candidate' : 'single-representation', connectionState: session.room.state, visibility: document.visibilityState }),
        publications: () => [session.room.localParticipant, ...session.room.remoteParticipants.values()].flatMap((p, i) => [...p.trackPublications.values()].map(publication => ({ publication, alias: i === 0 ? 'local' : (() => { if (!aliases.has(p.identity)) aliases.set(p.identity, `remote-${aliases.size + 1}`); return aliases.get(p.identity); })(), direction: i === 0 ? 'outbound' : 'inbound' }))),
      }); diagnostics.start();
    } catch (error) { setStatus(error.message); $('rejoin').hidden = false; }
    finally { joining = false; }
  }
  $('rejoin').onclick = connect;
  $('diagnostics').onclick = () => {
    const blob = new Blob([JSON.stringify(diagnostics?.export() || { error: 'Sem dados' }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = 'diagnostico.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  window.addEventListener('pagehide', () => { admitted = false; diagnostics?.stop(); void capture.stop(); void session.dispose(); }, { once: true });
  renderPeers();
  askName().then(connect);
}

// ---------- entry ----------
const roomMatch = location.pathname.match(/^\/r\/([A-Za-z0-9_-]{16,64})\/?$/);
if (roomMatch) initRoom(roomMatch[1]);
else initLanding();
