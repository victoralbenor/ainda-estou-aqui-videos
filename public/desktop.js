'use strict';

// Loaded by app.js only inside the Windows desktop client (window.aeaDesktop is set by the Electron preload).
// Provides window.aeaDesktopUI = { pick(), createProcessAudio(pid, onEnded) }.
(() => {
  const D = window.aeaDesktop;
  if (!D) return;

  // ---------- styles ----------
  const css = `
  .aea-pick-back { position: fixed; inset: 0; z-index: 1000; background: #000b; display: grid; place-items: center; padding: 16px; }
  .aea-pick { background: var(--panel, #17191e); color: var(--text, #e6e8eb); border: 1px solid var(--line, #262a31); border-radius: 10px;
    width: min(920px, 100%); max-height: 100%; display: flex; flex-direction: column; overflow: hidden; }
  .aea-pick header { padding: 14px 18px 0; }
  .aea-pick h3 { margin: 0 0 8px; font-size: 18px; }
  .aea-pick .tabs { display: flex; gap: 6px; }
  .aea-pick .tabs button.on { background: var(--accent, #4f8cff); border-color: var(--accent, #4f8cff); color: #fff; }
  .aea-pick .body { padding: 12px 18px; overflow: auto; flex: 1; min-height: 120px; }
  .aea-pick .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 10px; }
  .aea-pick .card { display: flex; flex-direction: column; gap: 6px; padding: 6px; text-align: left; background: var(--bg, #0e0f12); border-radius: 8px; }
  .aea-pick .card.sel { border-color: var(--accent, #4f8cff); outline: 2px solid var(--accent, #4f8cff); }
  .aea-pick .card .thumb { aspect-ratio: 16 / 9; width: 100%; object-fit: contain; background: #000; border-radius: 4px; }
  .aea-pick .card .nm { display: flex; gap: 6px; align-items: center; font-size: 12px; min-width: 0; }
  .aea-pick .card .nm img { width: 16px; height: 16px; flex: none; }
  .aea-pick .card .nm span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .aea-pick .audio { border-top: 1px solid var(--line, #262a31); padding: 12px 18px; display: flex; flex-direction: column; gap: 6px; max-height: 40%; overflow: auto; }
  .aea-pick .audio h4 { margin: 0; font-size: 12px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted, #8a919c); }
  .aea-pick label.opt { display: flex; gap: 8px; align-items: center; cursor: pointer; }
  .aea-pick .apps { margin-left: 24px; display: flex; flex-direction: column; gap: 4px; }
  .aea-pick .app { display: flex; gap: 8px; align-items: center; text-align: left; padding: 4px 8px; }
  .aea-pick .app.sel { border-color: var(--accent, #4f8cff); outline: 2px solid var(--accent, #4f8cff); }
  .aea-pick .app img { width: 20px; height: 20px; flex: none; }
  .aea-pick .app .pid { color: var(--muted, #8a919c); font-size: 12px; }
  .aea-pick .app .live { margin-left: auto; font-size: 11px; color: #3fb950; }
  .aea-pick footer { display: flex; gap: 8px; justify-content: flex-end; padding: 12px 18px; border-top: 1px solid var(--line, #262a31); }
  .aea-pick .hint { color: var(--muted, #8a919c); font-size: 12px; margin: 0; }
  .aea-update { position: fixed; right: 16px; bottom: 16px; z-index: 900; width: min(340px, calc(100% - 32px)); padding: 12px 14px;
    background: var(--panel, #17191e); color: var(--text, #e6e8eb); border: 1px solid var(--line, #262a31); border-radius: 10px; }
  .aea-update p { margin: 0 0 4px; }
  .aea-update .hint { color: var(--muted, #8a919c); font-size: 12px; }
  .aea-update .row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 10px; }
  `;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.append(style);

  const el = (tag, props, ...kids) => {
    const n = document.createElement(tag);
    if (props) for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k in n) n[k] = v;
      else n.setAttribute(k, v);
    }
    n.append(...kids.filter(Boolean));
    return n;
  };

  // ---------- picker ----------
  let picking = null;

  function pick() {
    if (picking) return picking;
    picking = new Promise((resolve) => {
      let sources = [];
      let apps = [];
      let appsMsg = '';
      let tab = 'screen';
      let sourceId = null;
      let audio = 'none'; // none | loopback | process
      let pid = null;
      let userTouchedAudio = false;

      const back = el('div', { class: 'aea-pick-back' });
      const dlg = el('div', { class: 'aea-pick', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Escolha o que compartilhar' });
      const tabs = el('div', { class: 'tabs' });
      const body = el('div', { class: 'body' });
      const audioBox = el('div', { class: 'audio' });
      const ok = el('button', { class: 'primary', type: 'button', text: 'Compartilhar', disabled: true });
      const cancel = el('button', { type: 'button', text: 'Cancelar' });
      dlg.append(
        el('header', null, el('h3', { text: 'Escolha o que compartilhar' }), tabs),
        body, audioBox,
        el('footer', null, cancel, ok),
      );
      back.append(dlg);

      const sel = () => sources.find((s) => s.id === sourceId);

      function finish(result) {
        clearInterval(timer);
        document.removeEventListener('keydown', onKey, true);
        back.remove();
        picking = null;
        resolve(result);
      }
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(null); } };
      document.addEventListener('keydown', onKey, true);
      cancel.onclick = () => finish(null);
      back.addEventListener('mousedown', (e) => { if (e.target === back) finish(null); });
      ok.onclick = () => {
        if (!sourceId) return;
        if (audio === 'process' && !pid) return;
        finish({ sourceId, audio, pid: audio === 'process' ? pid : null });
      };

      // Audio session that belongs to a window: same PID, else same executable (Chromium/Electron apps use child processes).
      const ownerApp = (s) => apps.find((a) => a.pid === s.pid) ||
        apps.filter((a) => s.exe && a.exe && a.exe.toLowerCase() === s.exe.toLowerCase()).sort((x, y) => Number(y.active) - Number(x.active))[0] || null;

      // Pre-select the audio app that owns the chosen window (matching PID), unless the user already chose.
      function autoAudio() {
        if (userTouchedAudio) return;
        const s = sel();
        const m = s && s.type === 'window' ? ownerApp(s) : null;
        if (m) { audio = 'process'; pid = m.pid; }
        else if (s && s.type === 'screen') { audio = 'loopback'; pid = null; }
        else { audio = 'none'; pid = null; }
      }

      function renderTabs() {
        tabs.textContent = '';
        for (const [key, label] of [['screen', 'Telas'], ['window', 'Janelas']]) {
          tabs.append(el('button', {
            type: 'button', class: tab === key ? 'on' : '', text: label,
            onclick: () => { tab = key; renderTabs(); renderSources(); },
          }));
        }
      }

      function renderSources() {
        body.textContent = '';
        const list = sources.filter((s) => s.type === tab);
        if (!list.length) { body.append(el('p', { class: 'hint', text: sources.length ? 'Nada disponível aqui.' : 'Carregando…' })); return; }
        const grid = el('div', { class: 'grid' });
        for (const s of list) {
          const card = el('button', {
            type: 'button', class: 'card' + (s.id === sourceId ? ' sel' : ''), title: s.name,
            onclick: () => { sourceId = s.id; autoAudio(); renderSources(); renderAudio(); updateOk(); },
          },
          s.thumbnail ? el('img', { class: 'thumb', src: s.thumbnail, alt: '' }) : el('div', { class: 'thumb' }),
          el('div', { class: 'nm' }, s.appIcon ? el('img', { src: s.appIcon, alt: '' }) : null, el('span', { text: s.name })));
          grid.append(card);
        }
        body.append(grid);
      }

      function setAudio(mode) {
        userTouchedAudio = true;
        audio = mode;
        if (mode !== 'process') pid = null;
        else if (!pid && apps.length) pid = apps[0].pid;
        renderAudio();
        updateOk();
      }

      function renderAudio() {
        audioBox.textContent = '';
        audioBox.append(el('h4', { text: 'Áudio' }));
        const radio = (value, text) => {
          const input = el('input', { type: 'radio', name: 'aea-audio', checked: audio === value, onchange: () => setAudio(value) });
          return el('label', { class: 'opt' }, input, el('span', { text }));
        };
        audioBox.append(radio('none', 'Sem áudio'));
        audioBox.append(radio('loopback', 'Áudio do sistema inteiro'));
        audioBox.append(radio('process', 'Áudio de um aplicativo'));
        if (audio === 'process') {
          const wrap = el('div', { class: 'apps' });
          if (!apps.length) {
            wrap.append(el('p', { class: 'hint', text: appsMsg || 'Nenhum aplicativo com áudio no momento. Inicie o som no jogo e clique em Atualizar.' }));
          }
          for (const a of apps) {
            wrap.append(el('button', {
              type: 'button', class: 'app' + (a.pid === pid ? ' sel' : ''),
              onclick: () => { userTouchedAudio = true; pid = a.pid; renderAudio(); updateOk(); },
            },
            a.icon ? el('img', { src: a.icon, alt: '' }) : null,
            el('span', { text: a.title ? `${a.name} — ${a.title}`.slice(0, 70) : a.name }),
            el('span', { class: 'pid', text: 'PID ' + a.pid }),
            a.active ? el('span', { class: 'live', text: 'tocando' }) : null));
          }
          wrap.append(el('button', { type: 'button', text: 'Atualizar lista', onclick: refreshApps }));
          wrap.append(el('p', { class: 'hint', text: 'Só o som desse aplicativo é enviado (sem chamadas do Discord, notificações ou outros sons).' }));
          audioBox.append(wrap);
        }
      }

      function updateOk() {
        ok.disabled = !sourceId || (audio === 'process' && !pid);
      }

      let lastApps = '';
      async function refreshApps() {
        try {
          const r = await D.listAudioApps();
          appsMsg = r.ok ? '' : 'Não foi possível listar os aplicativos' + (r.message ? ': ' + r.message : '') + '.';
          const next = r.apps || [];
          const key = JSON.stringify(next.map((a) => [a.pid, a.active, a.title]));
          if (key === lastApps && r.ok) return;
          lastApps = key;
          apps = next;
          if (pid && !apps.some((a) => a.pid === pid)) pid = null;
          autoAudio();
          renderAudio();
          updateOk();
        } catch { /* ignore */ }
      }

      renderTabs();
      renderSources();
      renderAudio();
      document.body.append(back);
      ok.focus();

      const timer = setInterval(refreshApps, 4000);
      Promise.all([D.listSources(), refreshApps()]).then(([list]) => {
        sources = list || [];
        if (!sources.some((s) => s.type === 'screen')) tab = 'window';
        const firstScreen = sources.find((s) => s.type === 'screen');
        if (firstScreen) sourceId = firstScreen.id;
        renderTabs();
        autoAudio();
        renderSources();
        renderAudio();
        updateOk();
      }).catch(() => { body.textContent = 'Erro ao listar as fontes.'; });
    });
    return picking;
  }

  // ---------- per-process audio track ----------
  const WORKLET = `
  class AeaPcm extends AudioWorkletProcessor {
    constructor() {
      super();
      this.cap = 48000 * 2;            // 1 s of interleaved stereo samples
      this.buf = new Float32Array(this.cap);
      this.r = 0; this.n = 0;          // read index, buffered samples
      this.carry = new Uint8Array(0);  // bytes of an incomplete trailing float
      this.primed = false;
      this.target = 48000 * 2 * 0.08;  // start playing at ~80 ms buffered
      this.max = 48000 * 2 * 0.2;      // beyond ~200 ms: drop oldest back to target
      this.port.onmessage = (e) => this.push(e.data);
    }
    push(ab) {
      let u8 = new Uint8Array(ab);
      if (this.carry.length) {
        const m = new Uint8Array(this.carry.length + u8.length);
        m.set(this.carry); m.set(u8, this.carry.length);
        u8 = m;
      }
      const whole = u8.length & ~3;
      this.carry = u8.slice(whole);
      const f = new Float32Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + whole));
      for (let i = 0; i < f.length; i++) {
        if (this.n >= this.cap) { this.r = (this.r + 2) % this.cap; this.n -= 2; }
        this.buf[(this.r + this.n) % this.cap] = f[i];
        this.n++;
      }
      if (this.n > this.max) {
        const drop = (this.n - this.target) & ~1;
        this.r = (this.r + drop) % this.cap;
        this.n -= drop;
      }
    }
    process(inputs, outputs) {
      const out = outputs[0];
      const L = out[0], R = out[1] || out[0];
      const frames = L.length;
      if (!this.primed && this.n >= this.target) this.primed = true;
      if (!this.primed || this.n < frames * 2) {
        this.primed = false; // underrun: rebuffer
        L.fill(0); R.fill(0);
        return true;
      }
      for (let i = 0; i < frames; i++) {
        L[i] = this.buf[this.r];
        R[i] = this.buf[this.r + 1];
        this.r = (this.r + 2) % this.cap;
      }
      this.n -= frames * 2;
      return true;
    }
  }
  registerProcessor('aea-pcm', AeaPcm);
  `;

  async function createProcessAudio(pid, onEnded) {
    const ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
    let off = () => {};
    let offEnded = () => {};
    let stopped = false;
    const cleanup = () => {
      off(); offEnded();
      URL.revokeObjectURL(url);
      ctx.close().catch(() => {});
    };
    try {
      await ctx.audioWorklet.addModule(url);
      const node = new AudioWorkletNode(ctx, 'aea-pcm', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2] });
      const dest = ctx.createMediaStreamDestination(); // not connected to the speakers: the game keeps playing locally as usual
      dest.channelCount = 2;
      node.connect(dest);
      if (ctx.state !== 'running') await ctx.resume();
      off = D.onPcm((buf) => node.port.postMessage(buf, [buf]));
      offEnded = D.onAudioEnded(() => { if (!stopped && onEnded) onEnded(); });
      const r = await D.startProcessAudio(pid);
      if (!r || !r.ok) throw new Error((r && r.message) || 'falha ao iniciar a captura');
      const track = dest.stream.getAudioTracks()[0];
      track.contentHint = 'music';
      return {
        track,
        stop() {
          if (stopped) return;
          stopped = true;
          D.stopProcessAudio();
          cleanup();
        },
      };
    } catch (e) {
      stopped = true;
      D.stopProcessAudio();
      cleanup();
      throw e;
    }
  }

  // ---------- update notice ----------
  let notifiedVersion = null;
  function showUpdate(version) {
    if (version === notifiedVersion) return;
    notifiedVersion = version;
    document.querySelector('.aea-update')?.remove();
    const restart = el('button', { type: 'button', class: 'primary', text: 'Reiniciar agora' });
    const later = el('button', { type: 'button', text: 'Depois' });
    const box = el('div', { class: 'aea-update', role: 'status' },
      el('p', { text: `Atualização ${version} pronta` }),
      el('p', { class: 'hint', text: 'Reiniciar sai da sala e encerra sua transmissão. Se preferir, ela é instalada quando você fechar o app.' }),
      el('div', { class: 'row' }, later, restart));
    later.onclick = () => box.remove();
    restart.onclick = () => { restart.disabled = true; D.installUpdate(); };
    document.body.append(box);
  }
  if (D.onUpdateReady) D.onUpdateReady(showUpdate); // missing in clients older than 1.1.0

  window.aeaDesktopUI = { pick, createProcessAudio };
})();
