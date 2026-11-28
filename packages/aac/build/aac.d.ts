// Types for the Emscripten module in aac.js (built by scripts/build.sh).
export interface AacModule {
  HEAPU8: Uint8Array;
  cwrap(name: string, ret: 'number' | null, args: 'number'[]): (...args: number[]) => number;
  _malloc(size: number): number;
  _free(ptr: number): void;
}
declare const createModule: (overrides?: object) => Promise<AacModule>;
export default createModule;
