import { registerDecoder, type InputAudioTrack } from 'mediabunny';
import { AacDecoder } from './decoder.ts';

export { AacDecoder };

let registered = false;

/**
 * Makes `track` decodable if the browser can't decode it only because it's
 * AAC: registers the WebAssembly AAC decoder with Mediabunny, which then uses
 * it for every AAC track in this worker. Browsers that decode AAC themselves
 * keep using their own (hardware-backed) decoder. Returns whether the track
 * can be decoded now.
 */
export async function ensureDecodable(track: InputAudioTrack): Promise<boolean> {
  if (await track.canDecode()) return true;
  if (track.codec !== 'aac' || registered) return false;
  registerDecoder(AacDecoder);
  registered = true;
  return track.canDecode();
}
