// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- it only starts and stops host processes, like the script it imports.
// Starts the sample T3 servers that upstream's store screenshots use, then writes what check.sh
// needs to pair the app with them. Runs until it is stopped. Nothing here reaches a real server.
import type * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  buildShowcasePairingUrl,
  encodeAndroidPairingUrls,
  issuePairingCredential,
  type ShowcaseEnvironment,
  startShowcaseEnvironments,
  stopProcess,
} from "../scripts/mobile-showcase.ts";

const outputPath = process.argv[2];
if (!outputPath) throw new Error("Usage: node emu/sample-servers.ts <output file>");

const servers: NodeChildProcess.ChildProcess[] = [];
const rootDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-emu-"));

async function stop(exitCode: number): Promise<never> {
  await Promise.all(servers.map((server) => stopProcess(server)));
  NodeFS.rmSync(rootDir, { recursive: true, force: true });
  process.exit(exitCode);
}
process.on("SIGTERM", () => void stop(0));

// A new sandbox loads each file from the network on first use, so the first start can pass the
// 60 seconds that startShowcaseEnvironments allows. What it loaded is there for the next attempt.
async function startEnvironments(attemptsLeft = 3): Promise<ShowcaseEnvironment[]> {
  const attemptDir = NodePath.join(rootDir, String(attemptsLeft));
  try {
    return await startShowcaseEnvironments(attemptDir, (server) => servers.push(server));
  } catch (error) {
    if (attemptsLeft === 1) throw error;
    console.error(error);
    await Promise.all(servers.splice(0).map((server) => stopProcess(server)));
    return startEnvironments(attemptsLeft - 1);
  }
}

try {
  const environments = await startEnvironments();
  // 10.0.2.2 is the emulator's address for the machine it runs on.
  const pairingUrls = await Promise.all(
    environments.map(async ({ baseDir, port }) =>
      buildShowcasePairingUrl("10.0.2.2", port, await issuePairingCredential(baseDir)),
    ),
  );
  // The first environment holds the sample thread that the thread, review and terminal scenes open.
  const lines = [encodeAndroidPairingUrls(pairingUrls), environments[0]?.environmentId ?? ""];
  NodeFS.writeFileSync(`${outputPath}.tmp`, `${lines.join("\n")}\n`, { mode: 0o600 });
  NodeFS.renameSync(`${outputPath}.tmp`, outputPath);
} catch (error) {
  console.error(error);
  await stop(1);
}
