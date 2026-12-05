import {
  isManagedSettingPath,
  type ManagedPolicySummary,
  type ProviderInstallState,
  type ProviderInstanceConfig,
  type ProviderInstanceMutation,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";

export type AntigravityInstallAction = "install" | "retry" | "update" | "reinstall";

export interface AntigravitySetupView {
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
  const installActive =
    installation?.phase === "downloading" ||
    installation?.phase === "extracting" ||
    installation?.phase === "verifying";
  const usesCustomBinary = configuredBinaryPath(input.instance?.config) !== "";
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
          ? null
          : installation.phase === "failed" || installation.phase === "cancelled"
            ? "retry"
            : "install";
  return {
    installActive,
    installed,
    installAction,
    canRemove: Boolean(installation?.canRemove) && !installActive && !usesCustomBinary,
  };
}

/** Null when a managed policy pins the instance, so the phone cannot turn it on or off. */
export function planProviderEnabledChange(input: {
  readonly provider: ServerProvider;
  readonly providerInstances: ServerSettings["providerInstances"];
  readonly policy: ManagedPolicySummary | undefined;
  readonly enabled: boolean;
}): ProviderInstanceMutation | null {
  const { instanceId, driver } = input.provider;
  if (input.policy && isManagedSettingPath(input.policy, `providerInstances.${instanceId}`)) {
    return null;
  }
  const current: ProviderInstanceConfig = Object.hasOwn(input.providerInstances, instanceId)
    ? input.providerInstances[instanceId]!
    : { driver };
  return {
    operation: "upsert",
    instanceId,
    instance: { ...current, enabled: input.enabled },
  };
}
