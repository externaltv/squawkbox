// Runs search jobs off the main thread, in a browser Worker or a Node worker thread.
import { Searcher } from './search.js';

const node = typeof self === 'undefined' ? (await import('node:worker_threads')).parentPort : null;
const send = m => node ? node.postMessage(m) : self.postMessage(m);
let searcher;

function receive({ target, job }) {
  if (target) { searcher = new Searcher(target); return; }
  if (job.guess) { send({ ideas: searcher.guess(job.guess), done: true }); return; }
  if (job.score) { send({ loss: searcher.score(job.score), done: true }); return; }
  const done = searcher.run(job, (patch, loss, evals) => send({ patch, loss, evals }));
  send({ ...done, done: true });
}
if (node) node.on('message', receive); else self.onmessage = e => receive(e.data);
send({ ready: true });
