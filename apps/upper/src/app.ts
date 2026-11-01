import { connect, type Endpoint } from '@pipeline-os/app-sdk';

/** Text → Text. Uppercases each chunk as it arrives. */
export function upper(endpoint?: Endpoint): void {
  const app = connect<string, string>(endpoint);
  // Returning the promise means a slow next step pauses this one (flow control).
  app.onInput((chunk) => app.emit(chunk.toUpperCase()));
  app.onEnd(() => app.end());
}
