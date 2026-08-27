// Worker entry point for scripts/report.ts's parallel N=1000 generation
// pass (plan §4 M1-T7: "worker_threads로 os.cpus().length - 1 워커 병렬").
// Receives one WorkItem via workerData, runs it to completion, and posts
// back a single WorkResult.

import { parentPort, workerData } from 'node:worker_threads';
import { runWorkItem, type WorkItem } from './report-shared';

const result = runWorkItem(workerData as WorkItem);
parentPort?.postMessage(result);
