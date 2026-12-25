import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { planProviderEnabledToggle } from "./provider-enabled-toggle";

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
