import { withProviderEnabled } from "@t3tools/client-runtime/provider-instance-settings";
import { isManagedSettingPath, type ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type {
  ProviderInstanceConfig,
  ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProviderInstanceEnabled, type ServerSettings } from "@t3tools/contracts/settings";

/**
 * The device-wide setting desktop's switch shows. The provider snapshot can read enabled because
 * a project turned it on, which this toggle must not write back as the device setting.
 */
export function planProviderEnabledToggle(input: {
  readonly provider: ServerProvider;
  readonly providerInstances: ServerSettings["providerInstances"];
  readonly policy: ManagedPolicySummary | undefined;
}): { readonly enabled: boolean; readonly mutation: ProviderInstanceMutation | null } {
  const { instanceId, driver } = input.provider;
  const current: ProviderInstanceConfig = Object.hasOwn(input.providerInstances, instanceId)
    ? input.providerInstances[instanceId]!
    : { driver };
  const enabled = resolveProviderInstanceEnabled(current);
  if (input.policy && isManagedSettingPath(input.policy, `providerInstances.${instanceId}`)) {
    return { enabled, mutation: null };
  }
  return {
    enabled,
    mutation: { operation: "upsert", instanceId, instance: withProviderEnabled(current, !enabled) },
  };
}
