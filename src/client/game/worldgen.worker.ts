/**
 * Worldgen Web Worker: generates chunks off the main thread (see sim/world/genhost.ts).
 * Loads the same core content the client uses; the main thread checks the tile palette on init
 * and verifies the first chunks against its own generator before trusting the results.
 */
import { loadGameContent } from '../../sim/content/coreMod';
import { genHostHandler, type FromWorker, type ToWorker } from '../../sim/world/genhost';

interface WorkerScope {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(msg: FromWorker, transfer: ArrayBuffer[]): void;
}

const scope = self as unknown as WorkerScope;
const handle = genHostHandler(() => loadGameContent().db, (msg, transfer) => scope.postMessage(msg, transfer));
scope.onmessage = (e) => handle(e.data);
