import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { antigravitySetupView, planProviderEnabledToggle } from "./antigravity-setup";

const driver = ProviderDriverKind.make("antigravity");
const instanceId = ProviderInstanceId.make("antigravity");

const provider = (overrides: Partial<ServerProvider> = {}): ServerProvider => ({
  instanceId,
  driver,
  enabled: true,
  installed: false,
  version: null,
  status: "warning",
  auth: { status: "unknown" },
  checkedAt: "2026-12-05T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
  setup: { canAuthenticate: true, canInstall: true },
  ...overrides,
});

const installation = (overrides: Partial<ProviderInstallState> = {}): ProviderInstallState => ({
  driver,
  operationId: null,
  phase: "idle",
  downloadedBytes: 0,
  totalBytes: 120_000_000,
  version: "1.5.0",
  installedVersion: null,
  canRemove: false,
  message: null,
  ...overrides,
});

describe("antigravitySetupView", () => {
  it("offers install, then retry after a failed download", () => {
    const view = (state: ProviderInstallState) =>
      antigravitySetupView({ provider: provider(), instance: undefined, installation: state });
    expect(view(installation())).toEqual({
      managesRuntime: true,
      installActive: false,
      installed: false,
      installAction: "install",
      canRemove: false,
    });
    expect(view(installation({ phase: "failed" })).installAction).toBe("retry");
  });

  it("hides install actions while a download runs and before the state arrives", () => {
    const downloading = antigravitySetupView({
      provider: provider(),
      instance: undefined,
      installation: installation({ phase: "downloading", operationId: "op-1", canRemove: true }),
    });
    expect(downloading).toMatchObject({
      installActive: true,
      installAction: null,
      canRemove: false,
    });
    expect(
      antigravitySetupView({ provider: provider(), instance: undefined, installation: null })
        .installAction,
    ).toBeNull();
  });

  it("offers update or reinstall for a managed runtime and lets it be removed", () => {
    const view = (version: string) =>
      antigravitySetupView({
        provider: provider({ installed: true }),
        instance: undefined,
        installation: installation({ version, installedVersion: "1.5.0", canRemove: true }),
      });
    expect(view("1.6.0")).toEqual({
      managesRuntime: true,
      installActive: false,
      installed: true,
      installAction: "update",
      canRemove: true,
    });
    expect(view("1.5.0").installAction).toBe("reinstall");
  });

  it("offers the managed runtime when Antigravity runs from PATH", () => {
    expect(
      antigravitySetupView({
        provider: provider({ installed: true }),
        instance: undefined,
        installation: installation(),
      }),
    ).toEqual({
      managesRuntime: true,
      installActive: false,
      installed: true,
      installAction: "installManaged",
      canRemove: false,
    });
  });

  it("ignores another instance's managed download when a custom binary path is set", () => {
    expect(
      antigravitySetupView({
        provider: provider({ installed: true }),
        instance: { driver, config: { binaryPath: "/opt/agy" } },
        installation: installation({ phase: "downloading", operationId: "op-1" }),
      }),
    ).toMatchObject({ managesRuntime: false, installActive: false, installAction: null });
  });

  it("does not count or manage a downloaded runtime when a custom binary path is set", () => {
    const state = installation({ installedVersion: "1.5.0", canRemove: true });
    expect(
      antigravitySetupView({ provider: provider(), instance: undefined, installation: state })
        .installed,
    ).toBe(true);
    expect(
      antigravitySetupView({
        provider: provider(),
        instance: { driver, config: { binaryPath: "/opt/agy" } },
        installation: state,
      }),
    ).toEqual({
      managesRuntime: false,
      installActive: false,
      installed: false,
      installAction: null,
      canRemove: false,
    });
  });

  it("offers nothing to install when the server cannot install this provider", () => {
    expect(
      antigravitySetupView({
        provider: provider({ setup: { canAuthenticate: true, canInstall: false } }),
        instance: undefined,
        installation: installation(),
      }).installAction,
    ).toBeNull();
  });
});

describe("planProviderEnabledToggle", () => {
  it("flips the device setting and keeps the instance's other settings", () => {
    expect(
      planProviderEnabledToggle({
        provider: provider({ enabled: false }),
        providerInstances: {
          [instanceId]: { driver, enabled: false, config: { authMethod: "oauth-personal" } },
        },
        policy: undefined,
      }),
    ).toEqual({
      enabled: false,
      mutation: {
        operation: "upsert",
        instanceId,
        instance: { driver, enabled: true, config: { authMethod: "oauth-personal" } },
      },
    });
    expect(
      planProviderEnabledToggle({
        provider: provider(),
        providerInstances: { [instanceId]: { driver, enabled: true } },
        policy: undefined,
      }),
    ).toEqual({
      enabled: true,
      mutation: { operation: "upsert", instanceId, instance: { driver, enabled: false } },
    });
    // Antigravity is off until a device turns it on.
    expect(
      planProviderEnabledToggle({ provider: provider(), providerInstances: {}, policy: undefined }),
    ).toEqual({
      enabled: false,
      mutation: { operation: "upsert", instanceId, instance: { driver, enabled: true } },
    });
  });

  it("reads the device setting, not a project override, and clears a saved config disable", () => {
    expect(
      planProviderEnabledToggle({
        // A project that turns Antigravity on makes the snapshot read enabled.
        provider: provider({ enabled: true }),
        providerInstances: { [instanceId]: { driver, config: { enabled: false } } },
        policy: undefined,
      }),
    ).toEqual({
      enabled: false,
      mutation: {
        operation: "upsert",
        instanceId,
        instance: { driver, enabled: true, config: { enabled: true } },
      },
    });
  });

  it("leaves an instance a managed policy pins alone", () => {
    expect(
      planProviderEnabledToggle({
        provider: provider(),
        providerInstances: {},
        policy: { organization: "Example Corp", lockedSettings: ["providerInstances.antigravity"] },
      }),
    ).toEqual({ enabled: false, mutation: null });
  });
});
