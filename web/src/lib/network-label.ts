// #678: Offers list shows the affiliate network name instead of the raw network_id.
// Pure helper so the list cell and the CSV export share one rule and it can be unit tested.
export function networkCellText(
  networkId: unknown,
  names: ReadonlyMap<string, string>,
  catalogLoaded: boolean,
): string {
  if (networkId == null || networkId === "") return "—";
  const id = String(networkId);
  const label = names.get(id);
  if (label) return label;
  // Catalog loaded but id missing => archived or deleted network: keep the id and say so.
  return catalogLoaded ? `${id} (archived)` : id;
}
