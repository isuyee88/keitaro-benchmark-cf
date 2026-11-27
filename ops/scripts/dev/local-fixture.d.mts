export interface FixtureIdentity {
  schemaSha256: string;
  fixtureSha256: string;
  toolingSha256: string;
  schemaVersion: string;
}
export function fixtureInputs(root: string): FixtureIdentity & {
  migrations: Array<{ name: string; path: string; sha256: string }>;
  fixturePath: string;
};
export function fixtureLocation(root: string, inputs: FixtureIdentity): string;
export function prepareLocalFixture(root: string): Promise<{
  configPath: string;
  state: string;
  identity: FixtureIdentity;
  reused: boolean;
}>;
