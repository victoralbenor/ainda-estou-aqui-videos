import { captureConstraints, PROFILES } from './quality.js';
export class Capture {
  constructor({ acquire = options => navigator.mediaDevices.getDisplayMedia(options), publish, unpublish, changed = () => {}, warning = () => {} }) {
    Object.assign(this, { acquire, publish, unpublish, changed, warning });
    this.state = 'idle'; this.generation = 0; this.stream = null; this.publications = []; this.pending = null;
  }
  setState(state) { this.state = state; this.changed(this); }
  start(profile) {
    if (this.state !== 'idle') return this.pending;
    const generation = ++this.generation;
    this.profile = profile;
    this.setState('acquiring');
    // Invoked synchronously from the click handler, before any network await.
    let acquired;
    try { acquired = this.acquire({ video: captureConstraints(profile), audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, restrictOwnAudio: true }, systemAudio: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'include' }); }
    catch (error) { acquired = Promise.reject(error); }
    this.pending = this.finishStart(acquired, generation);
    return this.pending;
  }
  async finishStart(acquired, generation) {
    try {
      const stream = await acquired;
      if (generation !== this.generation) { stream.getTracks().forEach(t => t.stop()); return; }
      this.stream = stream;
      const video = stream.getVideoTracks()[0];
      if (!video) throw new Error('A captura não forneceu vídeo.');
      video.contentHint = PROFILES[this.profile].hint;
      this.ended = () => { void this.stop(); };
      video.addEventListener('ended', this.ended);
      this.setState('publishing');
      this.publications.push(await this.publish(video, this.profile));
      if (generation !== this.generation) return;
      const audio = stream.getAudioTracks()[0];
      if (audio) {
        try { this.publications.push(await this.publish(audio, this.profile)); }
        catch { audio.stop(); stream.removeTrack(audio); this.warning('Não foi possível publicar o áudio. O vídeo continua ativo.'); }
      }
      if (generation === this.generation) this.setState('sharing');
    } catch (error) {
      if (generation === this.generation && error.name !== 'NotAllowedError' && error.name !== 'AbortError') this.warning(error.message || 'Não foi possível compartilhar.');
    } finally {
      if (this.state !== 'sharing' || generation !== this.generation) await this.release();
    }
  }
  async release() {
    for (const publication of this.publications.splice(0)) { try { await this.unpublish(publication); } catch { /* disconnected */ } }
    if (this.stream) {
      const video = this.stream.getVideoTracks()[0];
      video?.removeEventListener('ended', this.ended);
      this.stream.getTracks().forEach(t => { if (t.readyState !== 'ended') t.stop(); });
    }
    this.stream = null;
    this.setState('idle');
  }
  stop() {
    if (this.state === 'idle') return Promise.resolve();
    if (this.stopping) return this.stopping;
    ++this.generation;
    this.setState('stopping');
    this.stopping = (async () => { await this.pending; if (this.stream || this.publications.length) await this.release(); })().finally(() => { this.stopping = null; });
    return this.stopping;
  }
}
