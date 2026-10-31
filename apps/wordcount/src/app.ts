import { connect, type Endpoint } from '@pipeline-os/app-sdk';

/**
 * Counts runs of non-whitespace. Streams: it only remembers whether the last
 * chunk ended inside a word, so a word split across chunks counts once.
 */
export function countWords(chunk: string, inWord: boolean): { count: number; inWord: boolean } {
  let count = 0;
  for (const ch of chunk) {
    const isSpace = /\s/u.test(ch);
    if (!isSpace && !inWord) count++;
    inWord = !isSpace;
  }
  return { count, inWord };
}

/** Text → Number. */
export function wordcount(endpoint?: Endpoint): void {
  const app = connect<string, number>(endpoint);
  let total = 0;
  let inWord = false;
  app.onInput((chunk) => {
    const r = countWords(chunk, inWord);
    total += r.count;
    inWord = r.inWord;
  });
  app.onEnd(() => app.end(total));
}
