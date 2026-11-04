import ObjectList from "../components/ObjectList";
import type { EntityName } from "../lib/entities";

export default function EntityList({ name }: { name: EntityName }) {
  return <ObjectList name={name} />;
}
