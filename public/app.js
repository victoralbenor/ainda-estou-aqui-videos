'use strict';

// Preferred video codec order (H264 usually gets hardware encoding on Windows).
// rtx/red/ulpfec entries always go last.
const CODEC_ORDER = ['video/H264', 'video/VP9', 'video/AV1', 'video/VP8'];

const RESOLUTIONS = {
  auto: { max: true, width: 1920, height: 1080 }, // source resolution, capped at 1080p
  '720p60': { width: 1280, height: 720 },
  '1080p60': { width: 1920, height: 1080 },
  '1440p60': { width: 2560, height: 1440 },
  source: null,
};

// What to keep when bandwidth or the encoder can't sustain the selected quality.
const PRIORITIES = { fps: 'maintain-framerate', balanced: 'balanced', res: 'maintain-resolution' };

const $ = (id) => document.getElementById(id);
// Reasons a stream can be below the selected quality ('starting' = bitrate still ramping up).
const LIMITS = ['bandwidth', 'bitrate', 'cpu', 'other', 'starting'];
const RAMP_UP_MS = 15000;
// What a sharer tells each peer about its stream: free to watch, being sent, blocked,
// needs permission, or permission asked for.
const LIVE_STATES = ['open', 'watching', 'blocked', 'locked', 'requested'];
const RESUME_MS = 120000;
const show = (id) => { $(id).hidden = false; };

function randomId(bytes) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...buf)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Accepts a full room link or just the room code.
function roomIdFrom(text) {
  const m = text.trim().match(/(?:^|\/r\/)([A-Za-z0-9_-]{16,64})\/?(?:[?#].*)?$/);
  return m ? m[1] : null;
}

function initLanding() {
  show('landing');
  $('create').onclick = () => { location.href = '/r/' + randomId(16); }; // 16 bytes -> 22 chars
  if (!window.aeaDesktop) return;
  show('join');
  $('join-link').oninput = () => { $('join-error').hidden = true; };
  $('join').onsubmit = (e) => {
    e.preventDefault();
    const id = roomIdFrom($('join-link').value);
    if (id) location.href = '/r/' + id;
    else { show('join-error'); $('join-link').focus(); }
  };
}

function initRoom(roomId) {
  show('room');

  const peers = new Map();   // peerId -> peer state
  const tiles = new Map();   // peerId | 'local' -> tile
  let ws = null;
  let myId = null;
  let retry = 0;
  let iceServers = [{ urls: 'stun:stun.l.google.com:19302' }];
  let local = null;          // { stream, video, audio } while sharing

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
    // Streams being watched come before ones that only show the "Assistir" button.
    const rank = (t) => (peers.get(t.key)?.live === 'watching' ? 1e9 : 0) + t.seq;
    for (const t of tiles.values()) if (t.key !== 'local' && (!best || rank(t) > rank(best))) best = t;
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
    myName = String(value).trim().slice(0, 24) || myName;
    $('name').value = myName;
    try { localStorage.setItem('name', myName); } catch { /* ignore */ }
    sendWs({ type: 'name', name: myName });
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
    $('access-group').hidden = true;
    show('viewonly');
  }

  // ---------- signaling ----------
  function sendWs(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
  const sendSignal = (to, data) => sendWs({ type: 'signal', to, data });

  async function connect() {
    setStatus('Conectando…');
    try {
      const cfg = await (await fetch('/config')).json();
      if (cfg.iceServers && cfg.iceServers.length) iceServers = cfg.iceServers;
    } catch { /* keep default STUN */ }

    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const sock = new WebSocket(`${proto}://${location.host}/ws?room=${roomId}&name=${encodeURIComponent(myName)}`);
    ws = sock;
    sock.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      onMessage(msg);
    };
    sock.onclose = (ev) => {
      if (ws !== sock) return;
      teardown();
      if (ev.code === 4000 || ev.code === 4001) {
        setStatus(ev.code === 4001 ? 'A sala está cheia.' : 'Link de sala inválido.');
        return;
      }
      const delay = Math.min(500 * 2 ** retry++, 8000);
      setStatus('Desconectado, tentando novamente…');
      setTimeout(connect, delay);
    };
  }

  function onMessage(msg) {
    switch (msg.type) {
      case 'welcome':
        myId = msg.id;
        retry = 0;
        setStatus('');
        for (const p of msg.peers) createPeer(p.id, p.name);
        renderPeers();
        break;
      case 'peer-joined':
        createPeer(msg.id, msg.name);
        renderPeers();
        break;
      case 'peer-left':
        closePeer(msg.id);
        break;
      case 'name': {
        const p = peers.get(msg.id);
        if (p) {
          p.name = msg.name;
          const t = tiles.get(p.id);
          if (t) { t.label.textContent = p.name; renderGate(p); }
          refreshAccess(); // permissions are by name
        }
        break;
      }
      case 'signal':
        handleSignal(msg.from, msg.data);
        break;
    }
  }

  // Close all connections (ws dropped); local share survives and is re-added on rejoin.
  function teardown() {
    for (const id of [...peers.keys()]) closePeer(id);
    myId = null;
    renderPeers();
  }

  // ---------- peer connections (perfect negotiation) ----------
  function createPeer(id, name) {
    if (peers.has(id)) closePeer(id);
    const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' });
    const p = {
      id, name, pc,
      polite: myId < id,
      makingOffer: false,
      ignoreOffer: false,
      settingRemoteAnswer: false,
      queue: Promise.resolve(),
      senders: [],
      live: null,         // their stream to us: one of LIVE_STATES, or null when not sharing
      kicked: false,      // they kicked us from it
      viewing: false,     // our stream to them: being sent
      requested: false,   // they asked for permission to watch it
      sentLive: null,     // last state sent, to only send changes
      videoMid: null,     // current video m-lines, so stats skip stale ones
      outMid: () => null,
      prev: {},
      stats: {},
      limit: null,        // why our stream to this peer is degraded (debounced)
      sentQuality: '',    // last 'quality' signal sent, to only send changes
      remoteQuality: null, // the same info, reported by the peer about its stream to us
    };
    peers.set(id, p);

    pc.onicecandidate = ({ candidate }) => {
      if (candidate) sendSignal(id, { candidate });
    };
    pc.onnegotiationneeded = async () => {
      try {
        p.makingOffer = true;
        await pc.setLocalDescription();
        sendSignal(id, { description: pc.localDescription });
      } catch (e) {
        console.warn('negotiation failed', e);
      } finally {
        p.makingOffer = false;
      }
    };
    pc.onsignalingstatechange = () => {
      if (pc.signalingState === 'stable') p.senders.forEach(tuneSender);
    };
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') pc.restartIce();
    };
    pc.ontrack = (e) => onRemoteTrack(p, e);

    if (local) sendLive(p);
    return p;
  }

  function closePeer(id) {
    const p = peers.get(id);
    if (!p) return;
    peers.delete(id);
    // A dropped connection comes back with a new id: pick up where we left off, without a new click.
    if (p.live === 'watching') resume.set(nameKey(p.name), Date.now() + RESUME_MS);
    p.pc.onicecandidate = p.pc.onnegotiationneeded = p.pc.ontrack = p.pc.onsignalingstatechange = null;
    p.pc.close();
    removeTile(id);
    renderPeers();
  }

  function handleSignal(from, data) {
    const p = peers.get(from);
    if (!p || !data) return;
    // Serialize per-peer so SDP/ICE handling can't interleave.
    p.queue = p.queue.then(() => processSignal(p, data)).catch((e) => console.warn('signal error', e));
  }

  async function processSignal(p, data) {
    const pc = p.pc;
    if (data.kind === 'live') return onLive(p, data);
    if (data.kind === 'watch') return onWatch(p);
    if (data.kind === 'unwatch') return onUnwatch(p);
    if (data.kind === 'share-stopped') {
      p.remoteQuality = null;
      removeTile(p.id);
      return;
    }
    if (data.kind === 'quality') {
      const dim = (n) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);
      p.remoteQuality = { limit: LIMITS.includes(data.limit) ? data.limit : null, w: dim(data.w), h: dim(data.h) };
      return;
    }
    if (data.description) {
      const desc = data.description;
      const readyForOffer = !p.makingOffer && (pc.signalingState === 'stable' || p.settingRemoteAnswer);
      const collision = desc.type === 'offer' && !readyForOffer;
      p.ignoreOffer = !p.polite && collision;
      if (p.ignoreOffer) return;
      p.settingRemoteAnswer = desc.type === 'answer';
      await pc.setRemoteDescription(desc); // implicit rollback for the polite peer
      p.settingRemoteAnswer = false;
      if (desc.type === 'offer') {
        await pc.setLocalDescription();
        sendSignal(p.id, { description: pc.localDescription });
      }
    } else if (data.candidate) {
      try {
        await pc.addIceCandidate(data.candidate);
      } catch (e) {
        if (!p.ignoreOffer) throw e;
      }
    }
  }

  // ---------- receiving ----------
  const resume = new Map(); // name key -> deadline to resume watching after a reconnect

  function onLive(p, data) {
    if (!LIVE_STATES.includes(data.state)) return;
    p.live = data.state;
    p.kicked = data.kicked === true;
    if (!tiles.has(p.id)) {
      const t = makeTile(p.id, p.name, false);
      tiles.set(p.id, t);
      grid.append(t.el);
      t.gateBtn.onclick = () => (['watching', 'requested'].includes(p.live) ? unwatch(p) : sendSignal(p.id, { kind: 'watch' }));
      t.stop.onclick = () => unwatch(p);
    }
    if (p.live !== 'watching') detachVideo(p);
    renderGate(p);
    renderPeers();

    const key = nameKey(p.name);
    if (p.live === 'open' && !p.kicked && resume.get(key) > Date.now()) sendSignal(p.id, { kind: 'watch' });
    resume.delete(key);
  }

  function unwatch(p) {
    sendSignal(p.id, { kind: 'unwatch' });
    p.live = p.live === 'requested' ? 'locked' : 'open'; // the sharer confirms the real state
    detachVideo(p);
    renderGate(p);
    renderPeers();
  }

  function detachVideo(p) {
    const t = tiles.get(p.id);
    if (!t) return;
    t.video.srcObject = null;
    t.enable.hidden = true;
    t.stats.textContent = '';
    setNotice(t, '');
    p.remoteQuality = null;
  }

  // What covers a remote tile while there is no video to show.
  function renderGate(p) {
    const t = tiles.get(p.id);
    if (!t || !p.live) return;
    const [text, button] = {
      open: [p.kicked ? `${p.name} tirou você da transmissão.` : `${p.name} está compartilhando a tela.`, 'Assistir'],
      watching: ['Conectando…', 'Cancelar'],
      blocked: [`${p.name} bloqueou você nesta transmissão.`, ''],
      locked: [`Você precisa da permissão de ${p.name} para assistir.`, 'Pedir para assistir'],
      requested: [`Aguardando ${p.name} permitir…`, 'Cancelar'],
    }[p.live];
    t.gateText.textContent = text;
    t.gateBtn.textContent = button;
    t.gateBtn.hidden = !button;
    t.gateBtn.classList.toggle('primary', button !== 'Cancelar');
    const playing = p.live === 'watching' && !!t.video.srcObject;
    t.gate.hidden = playing;
    t.el.classList.toggle('idle', !playing);
  }

  function onRemoteTrack(p, { track, receiver, transceiver, streams }) {
    // Lowest-latency playout.
    try {
      if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = 0;
      else if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = 0;
    } catch { /* unsupported value */ }

    const t = tiles.get(p.id);
    if (!t || p.live !== 'watching') return; // stopped watching while the tracks were on their way
    if (track.kind === 'video') p.videoMid = transceiver.mid;
    const stream = streams[0] || new MediaStream([track]);
    if (t.video.srcObject !== stream) {
      t.video.srcObject = stream;
      tryPlay(t);
    }
    renderGate(p);
  }

  async function tryPlay(t) {
    t.video.muted = t.userMuted;
    try {
      await t.video.play();
    } catch (e) {
      if (e.name !== 'NotAllowedError') return; // e.g. stopped watching before it started
      // Autoplay policy blocked audio: play muted and ask for a click.
      t.video.muted = true;
      t.video.play().catch(() => {});
      t.enable.hidden = false;
    }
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
    const notice = document.createElement('span');
    notice.className = 'notice';
    notice.hidden = true;
    const viewers = document.createElement('span');
    viewers.className = 'viewers';
    viewers.hidden = true;
    info.append(label, stats, viewers, notice);
    el.append(info);

    const t = { key, el, video, label, stats, viewers, notice, userMuted: false, seq: ++tileSeq };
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
        video.muted = t.userMuted;
        mute.textContent = t.userMuted ? 'Ativar som' : 'Silenciar';
      };
      const vol = document.createElement('input');
      vol.type = 'range';
      vol.min = 0; vol.max = 1; vol.step = 0.01; vol.value = 1;
      vol.setAttribute('aria-label', 'Volume');
      vol.oninput = () => { video.volume = Number(vol.value); };
      t.stop = document.createElement('button');
      t.stop.textContent = 'Parar de assistir';
      bar.append(mute, vol, t.stop);

      t.gate = document.createElement('div');
      t.gate.className = 'gate';
      t.gateText = document.createElement('p');
      t.gateBtn = document.createElement('button');
      t.gateBtn.type = 'button';
      t.gate.append(t.gateText, t.gateBtn);
      el.append(t.gate);

      const enable = document.createElement('button');
      enable.className = 'enable-audio';
      enable.textContent = 'Clique para ativar o áudio';
      enable.hidden = true;
      enable.onclick = () => {
        video.muted = t.userMuted;
        video.play().catch(() => {});
        enable.hidden = true;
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
    if (p) p.live = null;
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
    for (const p of peers.values()) add(p.name, !!p.live, false);
    renderViewers();
    $('empty').hidden = tiles.size > 0;
    relayout();
  }

  // ---------- who can watch our stream ----------
  // There are no accounts, so people are identified by name only.
  // 'block': everyone but the blocked list. 'allow': only the allowed list.
  const nameKey = (name) => name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const access = { mode: 'block', block: new Map(), allow: new Map() }; // lists: name key -> name as shown
  try {
    const saved = JSON.parse(lsGet('access')) || {};
    if (saved.mode === 'allow') access.mode = 'allow';
    for (const list of ['block', 'allow']) for (const n of saved[list] || []) access[list].set(nameKey(n), n);
  } catch { /* start clean */ }
  $('access-mode').value = access.mode;

  const viewers = () => [...peers.values()].filter((p) => p.viewing);
  const canWatch = (p) => (access.mode === 'allow') === access[access.mode].has(nameKey(p.name));

  function liveState(p) {
    if (p.viewing) return 'watching';
    if (canWatch(p)) return 'open';
    if (access.mode === 'block') return 'blocked';
    return p.requested ? 'requested' : 'locked';
  }

  function sendLive(p, kicked = false) {
    p.sentLive = liveState(p);
    sendSignal(p.id, { kind: 'live', state: p.sentLive, kicked });
  }

  function startView(p) {
    p.requested = false;
    p.viewing = true;
    sendLive(p); // before the tracks, so the viewer is expecting them
    addShareTo(p);
  }

  function endView(p) {
    p.viewing = false;
    for (const s of p.senders) {
      try { p.pc.removeTrack(s); } catch { /* connection closed */ }
    }
    p.senders = [];
  }

  function onWatch(p) {
    if (!local || p.viewing) return;
    if (canWatch(p)) startView(p);
    else {
      p.requested = access.mode === 'allow';
      sendLive(p);
    }
    renderPeers();
  }

  function onUnwatch(p) {
    p.requested = false;
    endView(p);
    if (local) sendLive(p);
    renderPeers();
  }

  function kick(p) {
    endView(p);
    sendLive(p, true);
    renderPeers();
  }

  // Apply the current permissions to everyone, after they or somebody's name changed.
  function refreshAccess() {
    for (const p of peers.values()) {
      if (access.mode === 'block' && !canWatch(p)) p.requested = false;
      if (!local) continue;
      if (p.viewing && !canWatch(p)) endView(p);
      if (p.requested && canWatch(p)) startView(p);
      else if (p.sentLive !== liveState(p)) sendLive(p);
    }
    renderPeers();
  }

  function saveAccess() {
    lsSet('access', JSON.stringify({ mode: access.mode, block: [...access.block.values()], allow: [...access.allow.values()] }));
    refreshAccess();
  }
  $('access-mode').onchange = () => { access.mode = $('access-mode').value; saveAccess(); };

  // Add or remove a name from the current mode's list. Being on one list takes it off the other.
  function setListed(name, on) {
    const key = nameKey(name);
    if (on) {
      access[access.mode].set(key, name);
      access[access.mode === 'block' ? 'allow' : 'block'].delete(key);
    } else access[access.mode].delete(key);
    saveAccess();
  }

  function renderViewers() {
    const watching = viewers();
    const asking = [...peers.values()].filter((p) => p.requested);
    const names = (list) => list.map((p) => p.name).join(', ');
    $('viewer-count').textContent = local ? `${watching.length} assistindo` : '';

    const ul = $('viewers');
    ul.textContent = '';
    const list = access[access.mode];
    const row = (name, p) => {
      const li = document.createElement('li');
      const nm = document.createElement('span');
      nm.className = 'name';
      nm.textContent = nm.title = name;
      li.append(nm);
      const button = (text, onclick) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = text;
        b.setAttribute('aria-label', `${text}: ${name}`);
        b.onclick = onclick;
        li.append(b);
      };
      if (p && (p.viewing || p.requested)) {
        const tag = document.createElement('span');
        tag.className = 'tag ' + (p.viewing ? 'watching' : 'requested');
        tag.textContent = p.viewing ? 'VENDO' : 'PEDIU';
        li.append(tag);
      }
      if (!p) nm.classList.add('muted');
      if (p && p.viewing) button('Expulsar', () => kick(p));
      const listed = list.has(nameKey(name));
      const text = access.mode === 'block' ? (listed ? 'Desbloquear' : 'Bloquear') : (listed ? 'Revogar' : 'Permitir');
      button(text, () => setListed(name, !listed));
      ul.append(li);
    };
    for (const p of peers.values()) row(p.name, p);
    // Listed people who aren't in the room, so a block can always be lifted.
    const present = new Set([...peers.values()].map((p) => nameKey(p.name)));
    for (const [key, name] of list) if (!present.has(key)) row(name, null);

    const t = tiles.get('local');
    if (!t) return;
    t.viewers.textContent = (watching.length ? `👁 ${watching.length} assistindo: ${names(watching)}` : '👁 Ninguém assistindo')
      + (asking.length ? ` · Pedindo para assistir: ${names(asking)}` : '');
    t.viewers.hidden = false;
  }

  function setStatus(text) { $('status').textContent = text; }

  // ---------- sharing ----------
  const qualityRes = () => RESOLUTIONS[$('res').value];
  function qualityBps() {
    const v = $('bitrate').value;
    if (v !== 'auto') return Number(v) * 1e6;
    // Generous ceiling scaled by the actual sending resolution; congestion control adapts below it.
    const s = local && local.video.getSettings ? local.video.getSettings() : null;
    if (!s || !s.width || !s.height) return 16e6;
    const mbps = Math.round((s.width * s.height) / (1920 * 1080) * 16);
    return Math.min(40, Math.max(6, mbps)) * 1e6;
  }

  function videoConstraints() {
    const c = { frameRate: { ideal: 60, max: 60 } };
    const res = qualityRes();
    if (res && res.max) { c.width = { max: res.width }; c.height = { max: res.height }; }
    else if (res) { c.width = { ideal: res.width }; c.height = { ideal: res.height }; }
    return c;
  }

  // Desktop client: own picker -> video via getDisplayMedia (main-process handler) ->
  // audio from system loopback, one specific process (PCM bridge), or none.
  async function acquireDesktop() {
    await desktopReady;
    const ui = window.aeaDesktopUI;
    if (!ui) return null;
    const choice = await ui.pick();
    if (!choice) return null;
    const ok = await window.aeaDesktop.select({
      sourceId: choice.sourceId,
      audio: choice.audio === 'loopback' ? 'loopback' : 'none',
    });
    if (!ok) return null;
    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: videoConstraints(), audio: choice.audio === 'loopback' });
    } catch (e) {
      if (e.name === 'NotAllowedError' || e.name === 'AbortError') return null;
      try {
        await window.aeaDesktop.select({ sourceId: choice.sourceId, audio: 'none' });
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      } catch { return null; }
    }
    let procAudio = null;
    let audioNote = null;
    if (choice.audio === 'process') {
      try {
        procAudio = await ui.createProcessAudio(choice.pid, () => {
          if (local && local.procAudio === procAudio) {
            setNoAudio('O áudio do aplicativo parou (ele foi fechado?). Pare e compartilhe de novo.');
          }
        });
        stream.addTrack(procAudio.track);
      } catch (e) {
        procAudio = null;
        audioNote = 'Não foi possível capturar o áudio do aplicativo' + (e && e.message ? ' (' + e.message + ')' : '') + '. Pare e compartilhe de novo.';
      }
    }
    return { stream, procAudio, audioNote };
  }

  const NOAUDIO_DEFAULT = $('noaudio').innerHTML;
  const NOAUDIO_DESKTOP = 'Sem áudio! Pare e compartilhe de novo escolhendo <b>Áudio do sistema inteiro</b> ou <b>Áudio de um aplicativo</b> no seletor.';
  function setNoAudio(text, html) {
    const el = $('noaudio');
    if (html) el.innerHTML = html;
    else if (text) el.textContent = text;
    else el.innerHTML = NOAUDIO_DEFAULT;
    el.hidden = false;
  }

  async function startShare() {
    let stream;
    let procAudio = null;
    let audioNote = null;
    if (window.aeaDesktop) {
      const r = await acquireDesktop();
      if (!r) return;
      ({ stream, procAudio, audioNote } = r);
    } else try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: videoConstraints(),
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          suppressLocalAudioPlayback: false,
          restrictOwnAudio: true, // keep other people's streams (played by this page) out of the capture
        },
        systemAudio: 'include',
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
      });
    } catch (e) {
      if (e.name === 'NotAllowedError' || e.name === 'AbortError') return; // user cancelled
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      } catch { return; }
    }
    const video = stream.getVideoTracks()[0];
    const audio = stream.getAudioTracks()[0] || null;
    if (!video) {
      stream.getTracks().forEach((t) => t.stop());
      if (procAudio) procAudio.stop();
      return;
    }
    video.contentHint = 'motion';
    if (audio) audio.contentHint = 'music';
    video.addEventListener('ended', stopShare);
    if (audio) $('noaudio').hidden = true;
    else if (window.aeaDesktop) audioNote ? setNoAudio(audioNote) : setNoAudio(null, NOAUDIO_DESKTOP);
    else setNoAudio();

    local = { stream, video, audio, procAudio };
    const t = makeTile('local', myName, true);
    t.video.srcObject = stream;
    tiles.set('local', t);
    grid.prepend(t.el);

    for (const p of peers.values()) sendLive(p);
    setShareUI(true);
    renderPeers();
  }

  function stopShare() {
    if (!local) return;
    const { stream, procAudio } = local;
    local = null;
    stream.getTracks().forEach((t) => t.stop());
    if (procAudio) procAudio.stop(); // also stops the native helper
    for (const p of peers.values()) {
      endView(p);
      p.requested = false;
      p.sentLive = null;
      sendSignal(p.id, { kind: 'share-stopped' });
    }
    removeTile('local');
    $('noaudio').hidden = true;
    setShareUI(false);
  }

  $('share').onclick = () => (local ? stopShare() : startShare());
  $('share-rail').onclick = () => (local ? stopShare() : startShare());

  function addShareTo(p) {
    p.limit = null;
    p.limitRaw = null;
    p.sentQuality = '';
    p.shareStart = performance.now();
    p.prev = {};
    for (const track of local.stream.getTracks()) {
      const tr = p.pc.addTransceiver(track, { direction: 'sendonly', streams: [local.stream] });
      if (track.kind === 'video') { preferCodecs(tr); p.outMid = () => tr.mid; }
      p.senders.push(tr.sender);
    }
  }

  function preferCodecs(transceiver) {
    try {
      if (!transceiver.setCodecPreferences || !RTCRtpSender.getCapabilities) return;
      const codecs = RTCRtpSender.getCapabilities('video').codecs;
      const rank = (c) => {
        const mime = c.mimeType;
        const i = CODEC_ORDER.findIndex((m) => m.toLowerCase() === mime.toLowerCase());
        if (i >= 0) {
          const pm1 = /packetization-mode=1/.test(c.sdpFmtpLine || '');
          return i + (mime.toLowerCase() === 'video/h264' && !pm1 ? 0.5 : 0);
        }
        if (/rtx|red|ulpfec|flexfec/i.test(mime)) return 100;
        return 50;
      };
      transceiver.setCodecPreferences([...codecs].sort((a, b) => rank(a) - rank(b)));
    } catch (e) {
      console.warn('setCodecPreferences failed', e);
    }
  }

  async function tuneSender(sender) {
    if (!sender.track || sender.track.kind !== 'video') return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || !params.encodings.length) params.encodings = [{}];
      const enc = params.encodings[0];
      enc.maxBitrate = qualityBps();
      enc.maxFramerate = 60;
      enc.priority = 'high';
      enc.networkPriority = 'high';
      params.degradationPreference = PRIORITIES[$('prio').value];
      await sender.setParameters(params);
    } catch (e) {
      // Retry with the essentials only, in case a field is unsupported.
      try {
        const params = sender.getParameters();
        if (params.encodings && params.encodings.length) {
          params.encodings[0].maxBitrate = qualityBps();
          params.degradationPreference = PRIORITIES[$('prio').value];
          await sender.setParameters(params);
        }
      } catch (e2) {
        console.warn('setParameters failed', e2);
      }
    }
  }

  async function applyQuality() {
    if (!local) return;
    try { await local.video.applyConstraints(videoConstraints()); } catch (e) { console.warn('applyConstraints', e); }
    for (const p of peers.values()) p.senders.forEach(tuneSender);
  }
  $('res').onchange = applyQuality;
  $('bitrate').onchange = applyQuality;
  $('prio').onchange = () => { for (const p of peers.values()) p.senders.forEach(tuneSender); };

  // ---------- stats ----------
  async function collect(p) {
    const report = await p.pc.getStats();
    const byId = {};
    let inb = null, outb = null, pair = null;
    report.forEach((r) => { byId[r.id] = r; });
    // Each watch/stop cycle leaves old RTP entries behind; pick the ones for the current tracks.
    report.forEach((r) => {
      const kind = r.kind || r.mediaType;
      if (kind !== 'video') return;
      if (r.type === 'inbound-rtp' && (!inb || r.mid === p.videoMid)) inb = r;
      else if (r.type === 'outbound-rtp' && (!outb || r.mid === p.outMid())) outb = r;
    });
    report.forEach((r) => {
      if (r.type === 'transport' && r.selectedCandidatePairId) pair = byId[r.selectedCandidatePairId];
    });
    if (!pair) {
      report.forEach((r) => {
        if (r.type === 'candidate-pair' && r.state === 'succeeded' && (r.selected || r.nominated)) pair = r;
      });
    }

    const s = { in: null, out: null, rtt: null, path: null };
    const rate = (bytes, ts, prevBytes, prevTs) =>
      prevTs && ts > prevTs ? Math.max(0, ((bytes - prevBytes) * 8) / ((ts - prevTs) / 1000)) : 0;
    if (inb) {
      s.in = {
        fps: inb.framesPerSecond || 0,
        w: inb.frameWidth, h: inb.frameHeight,
        bps: rate(inb.bytesReceived, inb.timestamp, p.prev.inBytes, p.prev.inTs),
      };
      const lost = (inb.packetsLost || 0) - (p.prev.inLost || 0);
      const got = (inb.packetsReceived || 0) - (p.prev.inPackets || 0);
      if (p.prev.inTs && got >= 0 && lost + got > 0) s.in.loss = Math.max(0, lost) / (Math.max(0, lost) + got);
      s.in.freezes = inb.freezeCount;
      p.prev.inLost = inb.packetsLost; p.prev.inPackets = inb.packetsReceived;
      p.prev.inBytes = inb.bytesReceived; p.prev.inTs = inb.timestamp;
    } else { p.prev.inTs = 0; }
    if (outb) {
      s.out = {
        fps: outb.framesPerSecond || 0,
        w: outb.frameWidth, h: outb.frameHeight,
        bps: rate(outb.bytesSent, outb.timestamp, p.prev.outBytes, p.prev.outTs),
      };
      const src = byId[outb.mediaSourceId] || {};
      const remote = byId[outb.remoteId];
      const codec = byId[outb.codecId];
      Object.assign(s.out, {
        srcW: src.width, srcH: src.height, srcFps: src.framesPerSecond,
        reason: outb.qualityLimitationReason, // none | cpu | bandwidth | other (absent in some browsers)
        durations: outb.qualityLimitationDurations,
        encoder: outb.encoderImplementation,
        hw: outb.powerEfficientEncoder,
        codec: codec && codec.mimeType ? codec.mimeType.replace('video/', '') : null,
        loss: remote ? remote.fractionLost : undefined,
      });
      p.prev.outBytes = outb.bytesSent; p.prev.outTs = outb.timestamp;
    } else { p.prev.outTs = 0; }
    if (pair) {
      if (typeof pair.currentRoundTripTime === 'number') s.rtt = pair.currentRoundTripTime * 1000;
      if (s.out) s.out.available = pair.availableOutgoingBitrate;
      const l = byId[pair.localCandidateId], r = byId[pair.remoteCandidateId];
      if (l || r) s.path = (l && l.candidateType === 'relay') || (r && r.candidateType === 'relay') ? 'relay' : 'direto';
    }
    if (p.live !== 'watching') s.in = null;
    if (!p.viewing) s.out = null;
    p.stats = s;
  }

  const fmtRes = (o) => (o.w ? `${o.w}×${o.h}` : '–');
  const fmtMbps = (bps) => (bps / 1e6).toFixed(1) + ' Mbps';
  const fmtTail = (s) => `RTT ${s.rtt == null ? '–' : Math.round(s.rtt) + ' ms'} · ${s.path || '…'}`;

  // ---------- diagnostics ----------
  const pixels = (w, h) => (w || 0) * (h || 0);
  const isScaled = (o) => pixels(o.w, o.h) > 0 && pixels(o.w, o.h) < pixels(o.srcW, o.srcH) * 0.9;
  const activeOut = () => (local ? viewers().filter((p) => p.stats.out) : []);

  // Turns the raw stats of our stream to one peer into one of LIMITS, or null when healthy.
  function rawLimit(p) {
    const o = p.stats.out;
    if (!o) return null;
    const limited = o.reason && o.reason !== 'none';
    if (!limited && !isScaled(o)) return null;
    // The bitrate estimate starts low and climbs, so a soft image at first is normal.
    if (o.reason !== 'cpu' && performance.now() - p.shareStart < RAMP_UP_MS) return 'starting';
    // WebRTC also says 'bandwidth' when our own bitrate cap, not the connection, is the bottleneck.
    if (o.reason === 'bandwidth' && o.available >= qualityBps() * 1.1) return 'bitrate';
    return limited && LIMITS.includes(o.reason) ? o.reason : 'other';
  }

  // Only report a change after it holds for a few polls, so the notice doesn't flicker.
  function updateLimit(p) {
    const raw = rawLimit(p);
    p.limitCount = raw === p.limitRaw ? p.limitCount + 1 : 1;
    p.limitRaw = raw;
    if (p.limitCount >= 3) p.limit = raw;

    const o = p.stats.out;
    if (!o || !o.srcW) return;
    const msg = { kind: 'quality', limit: p.limit, w: o.srcW, h: o.srcH };
    const key = JSON.stringify(msg);
    if (key !== p.sentQuality) { p.sentQuality = key; sendSignal(p.id, msg); }
  }

  function senderNotice(active) {
    const by = (limit) => active.filter((p) => p.limit === limit);
    const names = (list) => list.map((p) => p.name).join(', ');
    const cpu = by('cpu');
    if (cpu.length) {
      return cpu.some((p) => p.stats.out.hw === false)
        ? 'Seu PC não está dando conta: o vídeo está sendo codificado pelo processador. Reduza a resolução.'
        : 'Seu PC não está dando conta de codificar o vídeo. Limite o fps do jogo ou reduza a resolução.';
    }
    const bw = by('bandwidth');
    if (bw.length > 1 && bw.length === active.length) {
      return `Conexão insuficiente para os ${bw.length} espectadores: provavelmente o seu upload. Reduza a resolução.`;
    }
    if (bw.length && active.length > 1) return `Conexão insuficiente para ${names(bw)}. Os outros estão bem.`;
    if (bw.length) return `Conexão insuficiente para ${names(bw)}: pode ser o seu upload ou a internet de lá.`;
    if (by('bitrate').length) {
      return `${fmtMbps(qualityBps())} por espectador é pouco para esta imagem. Aumente a taxa de bits ou reduza a resolução.`;
    }
    if (by('other').length) return `Qualidade reduzida para ${names(by('other'))}.`;
    if (by('starting').length) return 'Ajustando a qualidade…';
    // Capture smaller than the preset: nothing is wrong, but the preset can't be reached.
    const want = qualityRes();
    const o = active[0] && active[0].stats.out;
    if (o && o.srcW && want && !want.max && o.srcW < want.width * 0.9 && o.srcH < want.height * 0.9) {
      return `A tela ou janela compartilhada só tem ${o.srcW}×${o.srcH}.`;
    }
    return '';
  }

  function viewerNotice(p) {
    const q = p.remoteQuality;
    const i = p.stats.in;
    if (q && q.limit === 'starting') return 'Ajustando a qualidade…';
    if (q && q.limit === 'cpu') return `O PC de ${p.name} não está dando conta de codificar o vídeo.`;
    if (q && q.limit === 'bandwidth') return `Qualidade reduzida: conexão insuficiente entre você e ${p.name}.`;
    if (q && q.limit === 'bitrate') return `Qualidade reduzida: taxa de bits escolhida por ${p.name} é baixa para esta imagem.`;
    if (q && q.limit === 'other') return 'Qualidade reduzida.';
    if (i && i.loss > 0.05) return `Perda de pacotes na conexão (${fmtPct(i.loss)}).`;
    return '';
  }

  function setNotice(t, text) {
    if (t.notice.textContent !== text) t.notice.textContent = text;
    t.notice.hidden = !text;
  }

  const LIMIT_TEXT = {
    bandwidth: 'conexão', bitrate: 'taxa de bits selecionada', cpu: 'codificação (PC)', other: 'outro', starting: 'ajustando no início',
  };
  const fmtPct = (x) => (x * 100).toFixed(1) + '%';
  const fmtSize = (w, h) => (w && h ? `${w}×${h}` : '–');
  const isNum = (x) => typeof x === 'number';

  function outRows(p) {
    const o = p.stats.out;
    const d = o.durations;
    const enc = [o.codec, o.hw === true ? 'placa de vídeo' : o.hw === false ? 'processador' : null, o.encoder];
    return [
      ['Limitado por', p.limit ? LIMIT_TEXT[p.limit] : 'nada'],
      ['Captura', fmtSize(o.srcW, o.srcH) + (isNum(o.srcFps) ? ` · ${Math.round(o.srcFps)} fps` : '')],
      ['Enviado', `${fmtSize(o.w, o.h)} · ${Math.round(o.fps)} fps · ${fmtMbps(o.bps)}`],
      isNum(o.available) && ['Banda estimada', fmtMbps(o.available)],
      isNum(o.loss) && ['Perda', fmtPct(o.loss)],
      enc.some(Boolean) && ['Codificador', enc.filter(Boolean).join(' · ')],
      d && ['Tempo limitado', `conexão ${Math.round(d.bandwidth || 0)} s · PC ${Math.round(d.cpu || 0)} s`],
      ['Rota', fmtTail(p.stats)],
    ].filter(Boolean);
  }

  function inRows(p) {
    const i = p.stats.in;
    const q = p.remoteQuality;
    return [
      q && ['Limitado por', q.limit ? LIMIT_TEXT[q.limit] : 'nada'],
      q && q.w && ['Captura', fmtSize(q.w, q.h)],
      ['Recebido', `${fmtSize(i.w, i.h)} · ${Math.round(i.fps)} fps · ${fmtMbps(i.bps)}`],
      isNum(i.loss) && ['Perda', fmtPct(i.loss)],
      isNum(i.freezes) && ['Travadas', String(i.freezes)],
      ['Rota', fmtTail(p.stats)],
    ].filter(Boolean);
  }

  // One entry per live stream, in either direction.
  function diagSections() {
    const out = activeOut().map((p) => ({ p, dir: 'out', rows: outRows(p) }));
    const inn = [...peers.values()].filter((p) => p.live === 'watching' && p.stats.in).map((p) => ({ p, dir: 'in', rows: inRows(p) }));
    return [...out, ...inn];
  }

  function renderDiag(sections) {
    if (!$('diag').open) return;
    const body = $('diag-body');
    body.textContent = '';
    for (const { p, dir, rows } of sections) {
      const h = document.createElement('h3');
      h.textContent = (dir === 'out' ? 'Enviando para ' : 'Recebendo de ') + p.name;
      const dl = document.createElement('dl');
      for (const [k, v] of rows) {
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = k;
        dd.textContent = v;
        dl.append(dt, dd);
      }
      body.append(h, dl);
    }
    if (!sections.length) body.textContent = 'Nenhuma transmissão ativa.';
  }
  $('diag').ontoggle = () => renderDiag(diagSections());

  // Recent samples for the copied report. Kept in memory only; nothing is uploaded.
  const history = [];
  let polls = 0;
  let peerNo = 0;
  function record(sections) {
    if (polls++ % 5 || !sections.length) return;
    const time = new Date().toISOString().slice(11, 19);
    for (const { p, dir, rows } of sections) {
      p.no = p.no || ++peerNo; // numbered, so the report has no names
      history.push(`${time} ${dir === 'out' ? 'envio para' : 'recebendo de'} #${p.no} | ${rows.map(([k, v]) => `${k}: ${v}`).join(' | ')}`);
    }
    if (history.length > 400) history.splice(0, history.length - 400);
  }

  $('diag-copy').onclick = async () => {
    const pick = (id) => $(id).selectedOptions[0].textContent;
    const text = [
      'Diagnóstico - Ainda Estou Aqui Videos',
      `Data: ${new Date().toISOString()} (horários em UTC)`,
      `Navegador: ${navigator.userAgent}`,
      `Seleção: ${pick('res')} | ${pick('bitrate')} | Priorizar: ${pick('prio')}`,
      '',
      ...(history.length ? history : ['Nenhuma transmissão registrada.']),
    ].join('\n');
    const btn = $('diag-copy');
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = 'Copiado!';
    } catch {
      btn.textContent = 'Não foi possível copiar';
    }
    setTimeout(() => { btn.textContent = 'Copiar diagnóstico'; }, 1500);
  };

  async function pollStats() {
    await Promise.all([...peers.values()].map((p) => collect(p).catch(() => {})));
    if (local) for (const p of peers.values()) updateLimit(p);
    const sections = diagSections();
    record(sections);
    renderDiag(sections);
    for (const p of peers.values()) {
      const t = tiles.get(p.id);
      if (!t || p.live !== 'watching') continue;
      const s = p.stats;
      const src = t.video.srcObject;
      const audio = !src || !src.getAudioTracks().length ? 'sem áudio' : t.video.muted ? 'áudio mudo' : 'áudio';
      t.stats.textContent = s.in
        ? `${Math.round(s.in.fps)} fps · ${fmtRes(s.in)} · ${fmtMbps(s.in.bps)} · ${fmtTail(s)} · ${audio}`
        : 'conectando…';
      setNotice(t, s.in ? viewerNotice(p) : '');
    }
    const lt = tiles.get('local');
    if (lt) {
      const active = activeOut();
      setNotice(lt, senderNotice(active));
      if (!active.length) {
        lt.stats.textContent = viewers().length ? 'enviando…' : 'aguardando espectadores';
      } else {
        // Each viewer gets its own encode, so show the worst one.
        const size = (p) => pixels(p.stats.out.w, p.stats.out.h);
        const worst = active.reduce((a, b) => (size(b) < size(a) ? b : a));
        const differs = active.some((p) => size(p) !== size(worst));
        const first = worst.stats;
        const total = active.reduce((sum, p) => sum + p.stats.out.bps, 0);
        lt.stats.textContent =
          `${Math.round(first.out.fps)} fps · ${fmtRes(first.out)}${differs ? ` (pior: ${worst.name})` : ''} · ${fmtMbps(total)} envio · ${local && local.audio ? 'com áudio' : 'sem áudio'}`;
      }
    }
  }
  setInterval(pollStats, 1000);

  renderPeers();
  askName().then(connect);
}

// ---------- desktop client ----------
// window.aeaDesktop is only injected by the Electron preload; browsers are unaffected.
let desktopReady = null;
if (window.aeaDesktop) {
  document.querySelectorAll('#download-windows, .download-windows-link').forEach((a) => { a.hidden = true; });
  document.querySelector('#landing .note').hidden = true; // describes the download link
  show('leave');
  desktopReady = new Promise((resolve) => {
    const sc = document.createElement('script');
    sc.src = '/desktop.js';
    sc.onload = resolve;
    sc.onerror = resolve; // startShare simply does nothing if the picker is missing
    document.head.append(sc);
  });
}

// ---------- entry ----------
const roomMatch = location.pathname.match(/^\/r\/([A-Za-z0-9_-]{16,64})\/?$/);
if (roomMatch) initRoom(roomMatch[1]);
else initLanding();
