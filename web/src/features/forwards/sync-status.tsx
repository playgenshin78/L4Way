import { ResourceStateBadges } from "@/components/shared/resource-state";
import type { Forward, L4WayNode } from "@/lib/api/types";

/** @deprecated New pages render ResourceStateBadges directly. */
export function SyncStatus({ forward }: { forward: Forward; node?: L4WayNode }) {
  return <ResourceStateBadges state={forward} />;
}
