import type { Browser } from "@playwright/test";
import type { StageJournal } from "./shared-flow-stage.mjs";
export function runSharedFlowJourney(options: {
  base: string;
  runId: string;
  username: string;
  password: string;
  postbackKey: string;
  browser: Browser;
  journal: StageJournal;
  localFixture?: boolean;
}): Promise<Array<{ name: string; status: number; [key: string]: unknown }>>;
