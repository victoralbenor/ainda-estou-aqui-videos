const FIELDS = ['type', 'kind', 'rid', 'ssrc', 'frameWidth', 'frameHeight', 'framesPerSecond', 'framesEncoded', 'framesDecoded', 'framesDropped', 'framesReceived', 'freezeCount', 'totalFreezesDuration', 'pauseCount', 'bytesSent', 'bytesReceived', 'retransmittedBytesSent', 'packetsLost', 'packetsReceived', 'packetsSent', 'jitter', 'roundTripTime', 'currentRoundTripTime', 'qualityLimitationReason', 'totalEncodeTime', 'totalDecodeTime', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'concealedSamples', 'totalSamplesReceived', 'encoderImplementation', 'decoderImplementation'];
export class Diagnostics {
  constructor({ publications, context = () => ({}), sink = () => {}, limit = 6000, intervalMs = 1000 }) {
    Object.assign(this, { publications, context, sink, limit, intervalMs });
    this.samples = []; this.previous = new Map(); this.running = false; this.stopped = true;
  }
  async poll() {
    if (this.running) return;
    this.running = true;
    try {
      const active = new Set();
      for (const { publication, alias, direction } of this.publications()) {
        if (!publication.track || publication.track.mediaStreamTrack.readyState === 'ended') continue;
        let report;
        try { report = await publication.track.getRTCStatsReport(); } catch { /* unavailable */ }
        const element = publication.track.attachedElements?.find(el => el.tagName === 'VIDEO');
        const renderedFrameCounter = element?.getVideoPlaybackQuality?.().totalVideoFrames;
        const capture = direction === 'outbound' ? publication.track.mediaStreamTrack.getSettings() : undefined;
        const values = report ? [...report.values()] : [];
        const rows = values.filter(r => r.type === `${direction}-rtp` && !r.isRemote && r.active !== false);
        for (const row of rows.length ? rows : [{ id: 'unavailable' }]) {
          const key = `${publication.trackSid}:${row.id}`; active.add(key);
          const previous = this.previous.get(key);
          const bytes = row.bytesSent ?? row.bytesReceived;
          const intervalMs = previous ? row.timestamp - previous.timestamp : undefined;
          const delta = previous && intervalMs > 0 && bytes >= previous.bytes ? bytes - previous.bytes : undefined;
          this.previous.set(key, { timestamp: row.timestamp, bytes });
          const transport = values.find(r => r.type === 'transport');
          const pair = values.find(r => r.id === transport?.selectedCandidatePairId);
          const candidate = values.find(r => r.id === pair?.localCandidateId);
          const codec = values.find(r => r.id === row.codecId);
          const metrics = Object.fromEntries(FIELDS.map(k => [k, row[k] ?? 'unavailable']));
          const sample = { ...this.context(), renderedFrameCounter: renderedFrameCounter ?? 'unavailable', requestedLayer: this.context().deliveryMode === 'adaptive-candidate' ? 'SDK-element-visibility' : 'highest-single-representation', videoVisible: element ? !!(element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden') : 'unavailable', streamState: publication.track.streamState ?? 'unavailable', utcTimestamp: new Date().toISOString(), monotonicTimestamp: performance.now(), publicationId: publication.trackSid,
            participantAlias: alias, direction, encodingId: row.rid ?? row.ssrc ?? 'unavailable', intervalMs: intervalMs ?? 'unavailable', mediaBytesDelta: delta ?? 'unavailable',
            bitrate: delta === undefined ? 'unavailable' : delta * 8000 / intervalMs, capture: capture ? { width: capture.width, height: capture.height, frameRate: capture.frameRate, displaySurface: capture.displaySurface } : 'unavailable',
            codec: codec?.mimeType ?? 'unavailable', protocol: candidate?.protocol ?? 'unavailable', candidateType: candidate?.candidateType ?? 'unavailable', relayProtocol: candidate?.relayProtocol ?? 'unavailable', networkRttToSFU: pair?.currentRoundTripTime ?? 'unavailable', metrics };
          this.samples.push(sample);
          if (this.samples.length > this.limit) this.samples.shift();
          this.sink(sample);
        }
      }
      for (const key of this.previous.keys()) if (!active.has(key)) this.previous.delete(key);
    } finally { this.running = false; }
  }
  start() {
    this.stopped = false;
    const tick = async () => {
      if (this.stopped) return;
      const began = performance.now();
      try { await this.poll(); } catch { /* unsupported browser metrics must not interrupt media */ }
      finally { if (!this.stopped) this.timer = setTimeout(tick, Math.max(0, this.intervalMs - (performance.now() - began))); }
    };
    void tick();
  }
  stop() { this.stopped = true; clearTimeout(this.timer); this.previous.clear(); }
  export() { return { schemaVersion: 1, browser: navigator.userAgent, scope: 'browser-to-SFU; RTT is not screen-to-screen latency', samples: this.samples }; }
}
