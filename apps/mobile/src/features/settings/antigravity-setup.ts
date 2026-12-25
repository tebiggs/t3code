import { isManagedSettingPath, type ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import {
  providerInstanceConfigEnabledFlag,
  resolveProviderInstanceEnabled,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import type {
  ProviderInstanceConfig,
  ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";

export type AntigravityInstallAction =
  | "install"
  | "retry"
  | "update"
  | "reinstall"
  | "installManaged";

export interface AntigravitySetupView {
  /** False for a custom executable, which the shared managed install never touches. */
  readonly managesRuntime: boolean;
  readonly installActive: boolean;
  readonly installed: boolean;
  /** Install, retry, update or reinstall the managed runtime; null when none applies. */
  readonly installAction: AntigravityInstallAction | null;
  readonly canRemove: boolean;
}

function configuredBinaryPath(config: unknown): string {
  if (config === null || typeof config !== "object" || !("binaryPath" in config)) return "";
  return typeof config.binaryPath === "string" ? config.binaryPath.trim() : "";
}

/** Mirrors desktop's Antigravity setup section, which owns the same install commands. */
export function antigravitySetupView(input: {
  readonly provider: ServerProvider;
  readonly instance: ProviderInstanceConfig | undefined;
  readonly installation: ProviderInstallState | null | undefined;
}): AntigravitySetupView {
  const { provider, installation } = input;
  const usesCustomBinary = configuredBinaryPath(input.instance?.config) !== "";
  const installActive =
    !usesCustomBinary &&
    (installation?.phase === "downloading" ||
      installation?.phase === "extracting" ||
      installation?.phase === "verifying");
  const installed =
    provider.installed || (!usesCustomBinary && installation?.installedVersion != null);
  // The server refuses to install or remove the managed runtime for a custom executable.
  const installAction: AntigravityInstallAction | null =
    installActive || usesCustomBinary || !provider.setup?.canInstall || !installation
      ? null
      : installation.installedVersion
        ? installation.version && installation.version !== installation.installedVersion
          ? "update"
          : "reinstall"
        : installed
          ? "installManaged"
          : installation.phase === "failed" || installation.phase === "cancelled"
            ? "retry"
            : "install";
  return {
    managesRuntime: !usesCustomBinary,
    installActive,
    installed,
    installAction,
    canRemove: Boolean(installation?.canRemove) && !installActive && !usesCustomBinary,
  };
}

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
  // The server keeps an instance off while either flag says false, so turning on clears both.
  const config =
    !enabled && providerInstanceConfigEnabledFlag(current.config) === false
      ? { config: { ...(current.config as Record<string, unknown>), enabled: true } }
      : {};
  return {
    enabled,
    mutation: {
      operation: "upsert",
      instanceId,
      instance: { ...current, ...config, enabled: !enabled },
    },
  };
}
