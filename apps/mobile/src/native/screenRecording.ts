import { requireOptionalNativeModule, type NativeModule } from "expo";
import { Platform } from "react-native";

export type ScreenRecordingState = {
  readonly recording: boolean;
  /** The composer draft key passed to `start`. */
  readonly token: string | null;
  readonly startedAt: number | null;
};

/** `background` says the app was not on screen when the recording ended. */
export type FinishedScreenRecording =
  | {
      readonly token: string;
      readonly uri: string;
      readonly sizeBytes: number;
      readonly durationMs: number;
      readonly maxBytes: number;
      readonly reason: "stopped" | "limit" | "system";
      readonly background: boolean;
    }
  | { readonly token: string; readonly error: string; readonly background: boolean };

export type ScreenRecordingStartOptions = {
  readonly token: string;
  readonly maxBytes: number;
  readonly channelName: string;
  readonly title: string;
  readonly stopLabel: string;
  /** Title and channel name of the notification shown when a recording ends outside the app. */
  readonly stoppedTitle: string;
  /** Records the microphone too, when its permission is granted. */
  readonly microphone: boolean;
  /** Shows the floating Stop button, when the app may display over other apps. */
  readonly stopButton: boolean;
};

type ScreenRecordingEvents = {
  onStateChange(state: ScreenRecordingState): void;
};

declare class T3ScreenRecordingModule extends NativeModule<ScreenRecordingEvents> {
  canDrawOverlays(): boolean;
  openOverlaySettings(): void;
  getState(): ScreenRecordingState;
  /** Resolves once recording has started; rejects with code `cancelled` when consent is declined. */
  start(options: ScreenRecordingStartOptions): Promise<ScreenRecordingState>;
  stop(): Promise<void>;
  takeFinishedRecording(): FinishedScreenRecording | null;
}

export const screenRecorder =
  Platform.OS === "android"
    ? requireOptionalNativeModule<T3ScreenRecordingModule>("T3ScreenRecording")
    : null;
