// Builds a release APK in two Gradle runs so it fits in 16 GB: when Metro's bundle task
// overlaps the native compile, the build peaks above 16 GB and the bundler is OOM-killed.
// APP_VARIANT defaults to preview, ANDROID_ABIS to arm64-v8a and GRADLE_MAX_WORKERS to 4,
// which peaked at 13.9 GB on an 8-core, 16 GB machine; the default of 8 reached 15.5 GB.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const mobileDir = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const androidDir = NodePath.join(mobileDir, "android");
const env = {
  ...process.env,
  APP_VARIANT: process.env.APP_VARIANT ?? "preview",
  EXPO_NO_GIT_STATUS: "1",
};
const gradleArgs = [
  "--console=plain",
  `-PreactNativeArchitectures=${process.env.ANDROID_ABIS ?? "arm64-v8a"}`,
  `--max-workers=${process.env.GRADLE_MAX_WORKERS ?? "4"}`,
];

function run(command, args, cwd) {
  const result = NodeChildProcess.spawnSync(command, args, { cwd, env, stdio: "inherit" });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run("expo", ["prebuild", "--clean", "--platform", "android"], mobileDir);
run("./gradlew", ["createBundleReleaseJsAndAssets", ...gradleArgs], androidDir);
run("./gradlew", ["assembleRelease", ...gradleArgs], androidDir);
console.log(`Release APK: ${NodePath.join(androidDir, "app/build/outputs/apk/release")}`);
