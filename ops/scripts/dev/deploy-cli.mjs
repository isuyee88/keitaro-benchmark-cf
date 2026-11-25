const ALLOWED = new Set(["--yes", "--bypass"]);

export function parseDeployFlags(flags) {
  if (!Array.isArray(flags)) throw new Error("deploy flags must be an array");
  for (const flag of flags) {
    if (!ALLOWED.has(flag)) throw new Error(`deploy does not support ${flag}; use --yes and/or --bypass`);
  }
  if (flags.filter((flag) => flag === "--yes").length > 1 || flags.filter((flag) => flag === "--bypass").length > 1)
    throw new Error("deploy flags may be supplied once");
  return { yes: flags.includes("--yes"), bypass: flags.includes("--bypass") };
}
