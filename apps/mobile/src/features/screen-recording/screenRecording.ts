import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import * as Atom from "effect/reactivity/Atom";
import { requestRecordingPermissionsAsync } from "expo-audio";
import { getMessages, msg } from "gt-react-native";
import { PermissionsAndroid, Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import {
  createComposerFileAttachment,
  removePersistedComposerAttachmentFile,
  removeTemporaryCapture,
} from "../../lib/composerImages";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { whenRootNavigationReady, rootNavigationRef } from "../../lib/rootNavigation";
import {
  screenRecorder,
  type FinishedScreenRecording,
  type ScreenRecordingState,
} from "../../native/screenRecording";
import { appAtomRegistry } from "../../state/atom-registry";
import { isNewTaskDraftKey } from "../../state/new-task-draft-key";
import { loadScreenRecordingPreferences } from "../../state/preferences";
import { draftThreadKey } from "../../state/queued-edit-draft-key";
import {
  appendComposerDraftAttachments,
  composerDraftsLoadedAtom,
  ensureComposerDraftsLoaded,
} from "../../state/use-composer-drafts";

export interface ScreenRecordingStatus {
  readonly recording: boolean;
  /** The draft the finished recording is attached to. */
  readonly draftKey: string | null;
}

export const screenRecordingAtom = Atom.make<ScreenRecordingStatus>({
  recording: false,
  draftKey: null,
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:screen-recording"));

export const supportsScreenRecording = screenRecorder !== null;

function sync(state: ScreenRecordingState) {
  appAtomRegistry.set(screenRecordingAtom, {
    recording: state.recording,
    draftKey: state.token,
  });
}

export type ScreenRecordingRequest = {
  readonly draftKey: string;
  readonly maxBytes: number;
};

/** The first recording opens a sheet that says what is recorded; later ones start right away. */
export async function beginScreenRecording(input: ScreenRecordingRequest): Promise<void> {
  if (!screenRecorder) return;
  const { introSeen } = await loadScreenRecordingPreferences();
  if (introSeen) {
    await recordScreenIntoDraft(input);
    return;
  }
  whenRootNavigationReady(() => rootNavigationRef.navigate("ScreenRecordingIntro", input));
}

/**
 * Asks for the permissions the screen recording settings need, then records the screen until
 * stopped. The finished video is attached to `draftKey`, wherever the user is then.
 */
export async function recordScreenIntoDraft(input: ScreenRecordingRequest): Promise<void> {
  const native = screenRecorder;
  if (!native) return;
  const m = await getMessages();
  const settings = await loadScreenRecordingPreferences();
  if (settings.stopButton && !native.canDrawOverlays()) {
    const choice = await askForOverlay();
    if (choice === "settings") native.openOverlaySettings();
    if (choice !== "record") return;
  }
  const endHandoff = beginForegroundHandoff();
  try {
    // A denied microphone records video only; denied notifications still record.
    if (settings.microphone) await requestRecordingPermissionsAsync();
    if (Platform.OS === "android" && Number(Platform.Version) >= 33) {
      await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
    }
    sync(
      await native.start({
        token: input.draftKey,
        maxBytes: input.maxBytes,
        channelName: m(msg("Screen recording")),
        title: m(msg("Recording your screen")),
        stopLabel: m(msg("Stop recording")),
        stoppedTitle: m(msg("Screen recording stopped")),
        microphone: settings.microphone,
        stopButton: settings.stopButton,
      }),
    );
  } catch (error) {
    if (!isCancelled(error)) {
      Dialog.alert(
        m(msg("Could not record screen")),
        errorDisplayMessage(error, m) ?? m(msg("Try again.")),
      );
    }
  } finally {
    endHandoff();
  }
}

async function askForOverlay(): Promise<"settings" | "record" | "cancel"> {
  const m = await getMessages();
  return new Promise((resolve) => {
    Dialog.alert(
      m(msg("Show a Stop button over other apps?")),
      m(
        msg(
          "Allow T3 Code to display over other apps to get a floating Stop button while you record. You can always stop from the notification or the composer.",
        ),
      ),
      [
        { text: m(msg("Cancel")), style: "cancel", onPress: () => resolve("cancel") },
        { text: m(msg("Record Without It")), onPress: () => resolve("record") },
        { text: m(msg("Open Settings")), onPress: () => resolve("settings") },
      ],
      { cancelable: true, onDismiss: () => resolve("cancel") },
    );
  });
}

function isCancelled(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && "code" in error && error.code === "cancelled"
  );
}

export async function stopScreenRecording(): Promise<void> {
  await screenRecorder?.stop();
}

/**
 * Registers once at app start and picks up a recording that finished while JS was reloading.
 * `navigate` opens the recording's thread when it ended outside the app, which Android then reopens.
 */
export function installScreenRecording(navigate: (href: string) => void): () => void {
  const native = screenRecorder;
  if (!native) return () => {};
  const subscription = native.addListener("onStateChange", (state) => {
    sync(state);
    void collectFinishedRecording(navigate);
  });
  sync(native.getState());
  void collectFinishedRecording(navigate);
  return () => subscription.remove();
}

async function collectFinishedRecording(navigate: (href: string) => void) {
  const finished = screenRecorder?.takeFinishedRecording();
  if (!finished) return;
  const href = finished.background ? threadHref(finished.token) : null;
  try {
    if (href) navigate(href);
  } catch (error) {
    // The recording is already taken from native: a failed navigation must not drop it.
    console.warn("[screen-recording] could not open the recording's thread", error);
  }
  const m = await getMessages();
  if ("error" in finished) {
    Dialog.alert(
      m(msg("Could not attach screen recording")),
      m(msg("Nothing was recorded. Try again.")),
    );
    return;
  }
  try {
    await attachRecording(finished);
  } catch (error) {
    Dialog.alert(
      m(msg("Could not attach screen recording")),
      errorDisplayMessage(error, m) ?? m(msg("Try again.")),
    );
  } finally {
    await removeTemporaryCapture(finished.uri);
  }
}

async function attachRecording(finished: Extract<FinishedScreenRecording, { uri: string }>) {
  // Appending before persisted drafts merge in would replace the saved draft for this key.
  await whenComposerDraftsLoaded();
  const attachment = await createComposerFileAttachment({
    uri: finished.uri,
    name: recordingFileName(new Date(Date.now() - finished.durationMs)),
    mimeType: "video/mp4",
    sizeBytes: finished.sizeBytes,
    maxBytes: finished.maxBytes,
  });
  const rejected = appendComposerDraftAttachments(finished.token, [attachment], {
    appendReference: true,
  });
  const m = await getMessages();
  if (rejected) {
    await removePersistedComposerAttachmentFile(attachment.fileUri);
    Dialog.alert(
      m(msg("Could not attach screen recording")),
      m(
        msg`You can attach up to ${{ max: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }} attachments per message.`,
      ),
    );
  } else if (finished.reason === "limit") {
    Dialog.alert(
      m(msg("Screen recording stopped")),
      m(msg("The recording reached the attachment size limit. What was recorded is attached.")),
    );
  }
}

/** A new task draft has no thread yet; the app then reopens on whichever screen it was showing. */
function threadHref(draftKey: string): string | null {
  if (isNewTaskDraftKey(draftKey)) return null;
  const thread = parseScopedThreadKey(draftThreadKey(draftKey));
  if (!thread) return null;
  return `/threads/${encodeURIComponent(thread.environmentId)}/${encodeURIComponent(thread.threadId)}`;
}

function whenComposerDraftsLoaded(): Promise<void> {
  ensureComposerDraftsLoaded();
  if (appAtomRegistry.get(composerDraftsLoadedAtom)) return Promise.resolve();
  return new Promise((resolve) => {
    const unsubscribe = appAtomRegistry.subscribe(composerDraftsLoadedAtom, (loaded) => {
      if (!loaded) return;
      unsubscribe();
      resolve();
    });
  });
}

function recordingFileName(start: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const date = `${start.getFullYear()}${pad(start.getMonth() + 1)}${pad(start.getDate())}`;
  const time = `${pad(start.getHours())}${pad(start.getMinutes())}${pad(start.getSeconds())}`;
  return `screen-recording-${date}-${time}.mp4`;
}
