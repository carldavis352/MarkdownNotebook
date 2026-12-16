import { hostname } from 'node:os';
import { join } from 'node:path';
import { DEVICE_NAME } from '../remote/hub.js';
import { notebookUrl } from '../remote/hub-client.js';
import { ReplicaSync } from '../remote/replica.js';
import { guardedFetch } from '../remote/remote-guard.js';
import type { RemoteSpec } from './registry.js';
import type { Notebook } from './runtime.js';

/**
 * A notebook that is a copy of one on another Markdown Notebook (a laptop's app holding a copy of
 * the server's notebook, say): peer sync's replica (remote/replica.ts) runs inside this app and
 * keeps the folder in step with that one, offline included. Its requests go only to the address
 * the notebook was added with, never redirected anywhere else.
 *
 * What it brings in is a change from outside the app here (the open pages hear of it, history
 * saves it); what is saved here, in the app or by another program, it sends within a few seconds.
 */

/** This computer's name as the other server shows it: `sync.device` in config.json, or the computer's own. */
export function deviceName(configured: string | null, host = hostname()): string {
  if (configured && DEVICE_NAME.test(configured)) return configured;
  const cleaned = host.replace(/[^\p{L}\p{N} ._'-]/gu, '').slice(0, 64);
  return DEVICE_NAME.test(cleaned) ? cleaned : 'Markdown Notebook';
}

export function startReplica(nb: Notebook, remote: RemoteSpec, log: (m: string) => void): { close(): Promise<void> } {
  let fromReplica = false;
  const replica = new ReplicaSync({
    root: nb.config.notesRoot!,
    remote: notebookUrl(remote.url, remote.notebook),
    stateDir: join(nb.stateDir!, 'replica'),
    device: deviceName(nb.config.sync.device),
    exclude: nb.config.sync.exclude,
    allowPluginFiles: nb.config.sync.allowPluginFiles,
    maxFileMB: nb.config.sync.maxFileMB,
    maxDeletesPerPass: nb.config.sync.maxDeletesPerPass,
    // Only where remote-guard.ts allows, checked again on every connection.
    fetch: guardedFetch(nb.config.sync.allowedRemotes),
    onLocalChange: (paths) => {
      fromReplica = true;
      try {
        nb.changedOutside(paths);
      } finally {
        fromReplica = false;
      }
    },
    log: (m) => log(`notebook "${nb.id}": ${m}`),
  });
  // A save in the app, and a change another program made here, go across within a few seconds.
  const offWrite = nb.onAppWrite((paths) => replica.nudge(paths ?? []));
  const offChange = nb.onChange((event) => {
    if (!fromReplica && event.origin === null) replica.nudge(event.paths);
  });
  nb.replica = replica;
  replica.start();
  return {
    async close() {
      offWrite();
      offChange();
      if (nb.replica === replica) nb.replica = null;
      await replica.stop();
    },
  };
}
