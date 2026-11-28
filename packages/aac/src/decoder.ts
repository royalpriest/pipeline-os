import { AudioSample, CustomAudioDecoder, type AudioCodec, type EncodedPacket } from 'mediabunny';
import type { AacModule } from '../build/aac.js';

/** The C functions of src/bridge.c, bound once the WASM module has loaded. */
interface Bridge {
  heap: () => Uint8Array;
  malloc: (size: number) => number;
  free: (ptr: number) => void;
  open: (extradata: number, size: number, sampleRate: number, channels: number) => number;
  packetBuffer: (d: number, size: number) => number;
  send: (d: number) => number;
  sendFlush: (d: number) => number;
  receive: (d: number) => number;
  format: (d: number) => number;
  channels: (d: number) => number;
  sampleRate: (d: number) => number;
  frames: (d: number) => number;
  plane: (d: number, plane: number) => number;
  close: (d: number) => void;
}

let bridge: Promise<Bridge> | undefined;

/** Loads the WASM decoder on first use (a separate chunk, so runs that don't need it never load it). */
function loadBridge(): Promise<Bridge> {
  bridge ??= import('../build/aac.js').then(async ({ default: create }) => {
    const m: AacModule = await create();
    const fn = (name: string, args: number) => m.cwrap(name, 'number', Array<'number'>(args).fill('number'));
    return {
      heap: () => m.HEAPU8,
      malloc: (size) => m._malloc(size),
      free: (ptr) => m._free(ptr),
      open: fn('aac_open', 4),
      packetBuffer: fn('aac_packet_buffer', 2),
      send: fn('aac_send', 1),
      sendFlush: fn('aac_send_flush', 1),
      receive: fn('aac_receive', 1),
      format: fn('aac_format', 1),
      channels: fn('aac_channels', 1),
      sampleRate: fn('aac_sample_rate', 1),
      frames: fn('aac_frames', 1),
      plane: fn('aac_plane', 2),
      close: fn('aac_close', 1),
    };
  });
  return bridge;
}

const AV_SAMPLE_FMT_FLTP = 8;

/**
 * AAC decoding for browsers whose WebCodecs can't do it (Brave, Chromium
 * builds without proprietary codecs, Firefox on some platforms). It runs
 * FFmpeg's AAC decoder compiled to WebAssembly, in the app's own worker: the
 * sandbox allows no nested workers, and decoding audio is cheap next to
 * transcribing or encoding it.
 */
export class AacDecoder extends CustomAudioDecoder {
  private b?: Bridge;
  private d = 0;
  private next?: number;

  static override supports(codec: AudioCodec): boolean {
    return codec === 'aac';
  }

  async init(): Promise<void> {
    const b = (this.b = await loadBridge());
    const desc = this.config.description;
    let ptr = 0;
    let size = 0;
    if (desc) {
      const bytes = ArrayBuffer.isView(desc)
        ? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength)
        : new Uint8Array(desc);
      size = bytes.length;
      ptr = b.malloc(size);
      b.heap().set(bytes, ptr);
    }
    this.d = b.open(ptr, size, this.config.sampleRate, this.config.numberOfChannels);
    if (ptr) b.free(ptr);
    if (!this.d) throw new Error('could not start the AAC decoder');
  }

  decode(packet: EncodedPacket): void {
    const b = this.bridge();
    this.next ??= packet.timestamp;
    const ptr = b.packetBuffer(this.d, packet.data.length);
    if (!ptr) throw new Error('the AAC decoder ran out of memory');
    b.heap().set(packet.data, ptr);
    const ret = b.send(this.d);
    if (ret < 0) throw new Error(`the AAC decoder failed (${ret})`);
    this.drain();
  }

  flush(): void {
    const b = this.bridge();
    b.sendFlush(this.d);
    this.drain();
  }

  close(): void {
    if (this.b && this.d) this.b.close(this.d);
    this.d = 0;
  }

  private bridge(): Bridge {
    if (!this.b || !this.d) throw new Error('the AAC decoder is not open');
    return this.b;
  }

  /** Hands every frame the decoder has ready to Mediabunny, as f32-planar samples. */
  private drain(): void {
    const b = this.bridge();
    for (;;) {
      const ret = b.receive(this.d);
      if (ret === 0) return;
      if (ret < 0) throw new Error(`the AAC decoder failed (${ret})`);
      if (b.format(this.d) !== AV_SAMPLE_FMT_FLTP) throw new Error('the AAC decoder returned an unexpected sample format');
      const channels = b.channels(this.d);
      const frames = b.frames(this.d);
      const sampleRate = b.sampleRate(this.d);
      const data = new Float32Array(channels * frames);
      for (let ch = 0; ch < channels; ch++) {
        const p = b.plane(this.d, ch);
        // Copy out of the WASM heap: it can move when it grows.
        data.set(new Float32Array(b.heap().buffer, p, frames), ch * frames);
      }
      const timestamp = this.next ?? 0;
      const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: channels, sampleRate, timestamp });
      this.next = timestamp + frames / sampleRate;
      this.onSample(sample);
    }
  }
}
