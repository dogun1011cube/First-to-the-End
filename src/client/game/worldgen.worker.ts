/**
 * Worldgen Web Worker: generates chunks off the main thread (see sim/world/genhost.ts).
 * Loads the same content the client uses (core plus the mod packs sent with each world's init
 * message); the main thread checks the tile palette on init and verifies the first chunks against
 * its own generator before trusting the results.
 */
import { loadGameContent } from '../../sim/content/coreMod';
import { contentCache, genHostHandler, type FromWorker, type ToWorker } from '../../sim/world/genhost';

interface WorkerScope {
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  postMessage(msg: FromWorker, transfer: ArrayBuffer[]): void;
}

const scope = self as unknown as WorkerScope;
const handle = genHostHandler(contentCache((mods) => loadGameContent(mods).db), (msg, transfer) => scope.postMessage(msg, transfer));
scope.onmessage = (e) => handle(e.data);
