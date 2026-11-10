import { DurableObject } from "cloudflare:workers";

/** Dormant compatibility namespace. Business capture is enabled in a later release. */
export class ClickContextShard extends DurableObject {
  async alarm(): Promise<void> {
    // Keep existing records intact if a later feature release is rolled back here.
  }
}
