import { Room, RoomEvent, Track, setLogLevel, ConnectionError, ConnectionErrorReason, VideoPreset } from 'livekit-client';
import { publishOptions } from './quality.js';
export const ADAPTIVE_DELIVERY = typeof __ADAPTIVE_DELIVERY__ !== 'undefined' && __ADAPTIVE_DELIVERY__;
setLogLevel('silent'); // SDK URLs may contain admission tokens; exports/logs must not contain them.
export class RoomSession {
  constructor({ reconcile, status, terminal, audioBlocked }) {
    this.room = new Room({ adaptiveStream: ADAPTIVE_DELIVERY, dynacast: ADAPTIVE_DELIVERY, stopLocalTrackOnUnpublish: false });
    this.reconcile = reconcile;
    for (const event of [RoomEvent.ParticipantConnected, RoomEvent.ParticipantDisconnected, RoomEvent.ParticipantNameChanged, RoomEvent.TrackPublished, RoomEvent.TrackUnpublished, RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed, RoomEvent.Reconnected]) this.room.on(event, () => reconcile(this.room));
    this.room.on(RoomEvent.Reconnecting, () => status('Reconectando…'));
    this.room.on(RoomEvent.Reconnected, () => status('Conectado'));
    this.room.on(RoomEvent.Disconnected, () => terminal());
    this.room.on(RoomEvent.AudioPlaybackStatusChanged, () => { if (!this.room.canPlaybackAudio) audioBlocked(); });
  }
  async connect(roomId, name) {
    const response = await fetch('/api/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ roomId, name }) });
    if (!response.ok) throw new Error(response.status === 429 ? 'Muitas tentativas. Aguarde um minuto.' : 'Não foi possível entrar na sala.');
    const { url, token } = await response.json();
    try { await this.room.connect(url, token); }
    catch (error) {
      await this.room.disconnect();
      if (error instanceof ConnectionError && error.reason === ConnectionErrorReason.ServerUnreachable) throw new Error('Servidor de mídia indisponível. Tente entrar novamente.');
      throw new Error('Não foi possível entrar. A sala pode estar cheia (limite de 10 pessoas).');
    }
    this.reconcile(this.room);
  }
  async publish(raw, profile) {
    const video = raw.kind === 'video';
    let codec = 'h264';
    if (video && !RTCRtpSender.getCapabilities('video')?.codecs.some(c => c.mimeType.toLowerCase() === 'video/h264')) codec = 'vp8';
    return this.room.localParticipant.publishTrack(raw, { ...publishOptions(profile, codec, ADAPTIVE_DELIVERY), ...(ADAPTIVE_DELIVERY && video ? { screenShareSimulcastLayers: [new VideoPreset(960, 540, 600000, profile === 'text' ? 10 : 15)] } : {}), source: video ? Track.Source.ScreenShare : Track.Source.ScreenShareAudio, stream: 'screen', audioPreset: { maxBitrate: 128000 }, dtx: false });
  }
  unpublish(publication) { return this.room.localParticipant.unpublishTrack(publication.track, false); }
  async dispose() { await this.room.disconnect(false); this.room.removeAllListeners(); }
}
