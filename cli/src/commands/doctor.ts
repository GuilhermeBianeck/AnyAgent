/**
 * `anyagent doctor [PATH]` — unified worker YAML + `.env` + OS sandbox + PATH/HTTP validator.
 *
 * Delegates directly to `worker/src/doctor.ts` so `anyagent doctor`,
 * `anyagent worker --doctor`, and `node worker/dist/index.js --doctor` share
 * one consistent validator supporting directories, `.yaml`/`.yml`, and `.env`.
 */

import { runDoctor as runWorkerDoctor } from '../../../worker/src/doctor.js';

export async function runDoctor(argv: string[]): Promise<number> {
  return await runWorkerDoctor({ argv });
}
