import type { ReadQuery, RepositoryRead } from "@nolia/project-workspaces";

type Reader = (
  query: ReadQuery,
  signal: AbortSignal,
) => Promise<RepositoryRead>;
interface Subscriber {
  resolve: (result: RepositoryRead) => void;
  reject: (reason: unknown) => void;
  cleanup: () => void;
}
interface Job {
  key: string;
  query: ReadQuery;
  controller: AbortController;
  subscribers: Set<Subscriber>;
  started: boolean;
}
const aborted = () =>
  new DOMException("Private document selection retired", "AbortError");
/** One document's transient asset reads only. Duplicate in-flight requests share
 * the same operation. Leave capacity for user navigation and other work. */
export class DocumentAssetQueue {
  private readonly jobs = new Map<string, Job>();
  private readonly waiting: Job[] = [];
  private active = 0;
  private readonly request: Reader;
  constructor(request: Reader) {
    this.request = request;
  }
  readonly read: Reader = (query, signal) => {
    if (signal.aborted) {
      return Promise.reject(aborted());
    }
    const key = JSON.stringify(query);
    let work = this.jobs.get(key);
    if (!work) {
      work = {
        key,
        query,
        controller: new AbortController(),
        subscribers: new Set(),
        started: false,
      };
      this.jobs.set(key, work);
      this.waiting.push(work);
    }
    const job = work;
    const promise = new Promise<RepositoryRead>((resolve, reject) => {
      const retire = () => {
        subscriber.cleanup();
        job.subscribers.delete(subscriber);
        reject(aborted());
        if (!job.subscribers.size) {
          this.remove(job);
          job.controller.abort();
        }
      };
      const subscriber = {
        resolve,
        reject,
        cleanup: () => signal.removeEventListener("abort", retire),
      };
      job.subscribers.add(subscriber);
      signal.addEventListener("abort", retire, { once: true });
    });
    this.drain();
    return promise;
  };
  private remove(job: Job) {
    if (this.jobs.get(job.key) === job) {
      this.jobs.delete(job.key);
    }
    if (!job.started) {
      const index = this.waiting.indexOf(job);
      if (index !== -1) {
        this.waiting.splice(index, 1);
      }
    }
  }
  private drain() {
    while (this.active < 2 && this.waiting.length) {
      const job = this.waiting.shift();
      if (!job || !job.subscribers.size) {
        continue;
      }
      job.started = true;
      this.active++;
      void Promise.resolve()
        .then(() => this.request(job.query, job.controller.signal))
        .then(
          (result) =>
            this.finish(job, (subscriber) => subscriber.resolve(result)),
          (error) => this.finish(job, (subscriber) => subscriber.reject(error)),
        );
    }
  }
  private finish(job: Job, settle: (subscriber: Subscriber) => void) {
    this.remove(job);
    this.active--;
    const subscribers = [...job.subscribers];
    job.subscribers.clear();
    for (const subscriber of subscribers) {
      subscriber.cleanup();
      settle(subscriber);
    }
    this.drain();
  }
}
