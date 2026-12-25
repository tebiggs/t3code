// oxlint-disable effecttsgo/node-builtin-import -- host ffmpeg and ffprobe are external processes, run without a shell.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS } from "@t3tools/contracts/speech";
import { isVideoAttachmentFileName } from "@t3tools/contracts/chatAttachment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  VIDEO_CONTEXT_MAX_FRAMES,
  videoContextImagePaths,
  videoContextPath,
  videoFramePath,
  videoSheetPath,
} from "../attachmentPaths.ts";
import * as SpeechService from "../speech/SpeechService.ts";

const PROBE_TIMEOUT_MS = 30_000;
const FFMPEG_TIMEOUT_MS = 60_000;
// Turn start waits on the videos of one message for at most this long, lock wait included.
export const VIDEO_PREPARE_BUDGET = Duration.seconds(120);
// Less than the budget above, so one slow transcript still leaves time to write the sidecar.
const TRANSCRIPT_BUDGET_MS = 100_000;
const MAX_AUDIO_SECONDS = 20 * 60;
const MAX_FRAME_EDGE = 1920;

class VideoContextError extends Schema.TaggedError<VideoContextError>()("VideoContextError", {
  operation: Schema.Literals(["probe", "frames", "audio"]),
  path: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `Video ${this.operation} failed.`;
  }
}

const ProbeOutput = Schema.fromJsonString(
  Schema.Struct({
    streams: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          codec_type: Schema.optionalKey(Schema.String),
          width: Schema.optionalKey(Schema.Number),
          height: Schema.optionalKey(Schema.Number),
          duration: Schema.optionalKey(Schema.String),
          disposition: Schema.optionalKey(
            Schema.Struct({ attached_pic: Schema.optionalKey(Schema.Number) }),
          ),
          tags: Schema.optionalKey(Schema.Struct({ rotate: Schema.optionalKey(Schema.String) })),
          side_data_list: Schema.optionalKey(
            Schema.Array(Schema.Struct({ rotation: Schema.optionalKey(Schema.Number) })),
          ),
        }),
      ),
    ),
    format: Schema.optionalKey(Schema.Struct({ duration: Schema.optionalKey(Schema.String) })),
  }),
);
const decodeProbe = Schema.decodeUnknownEffect(ProbeOutput);

export function videoInfoFromProbe(probe: typeof ProbeOutput.Type) {
  const streams = probe.streams ?? [];
  const video = streams.find(
    (stream) =>
      stream.codec_type === "video" &&
      stream.disposition?.attached_pic !== 1 &&
      stream.width !== undefined &&
      stream.height !== undefined,
  );
  if (!video?.width || !video.height) return;
  const duration = Number(probe.format?.duration ?? video.duration);
  const rotation =
    video.side_data_list?.find((data) => data.rotation !== undefined)?.rotation ??
    Number(video.tags?.rotate ?? 0);
  const quarterTurn = Math.abs(Math.round(rotation / 90)) % 2 === 1;
  return {
    // A WebM written by a browser recorder has no duration in its header.
    duration: Number.isFinite(duration) && duration > 0 ? duration : undefined,
    width: quarterTurn ? video.height : video.width,
    height: quarterTurn ? video.width : video.height,
    hasAudio: streams.some((stream) => stream.codec_type === "audio"),
  };
}

export function videoSamplingPlan(duration: number | undefined) {
  if (duration === undefined) return { interval: 2, frames: VIDEO_CONTEXT_MAX_FRAMES };
  const interval = Math.max(2, duration / VIDEO_CONTEXT_MAX_FRAMES);
  return {
    interval,
    frames: Math.min(VIDEO_CONTEXT_MAX_FRAMES, Math.max(1, Math.ceil(duration / interval))),
  };
}

// ffmpeg picks a demuxer from the content, so a playlist named .mp4 could pull in other files.
function inputFormat(path: string) {
  return /\.(?:webm|mkv)$/i.test(path) ? "matroska" : "mov";
}

export function videoSheetLayout(width: number, height: number) {
  return height > width
    ? { columns: 5, rows: 1, cellWidth: 432 }
    : { columns: 2, rows: 2, cellWidth: 960 };
}

function formatTime(seconds: number) {
  const total = Math.floor(seconds);
  const s = String(total % 60).padStart(2, "0");
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

function renderVideoContext(input: {
  readonly path: string;
  readonly duration: number | undefined;
  readonly width: number;
  readonly height: number;
  readonly hasAudio: boolean;
  readonly transcript: string;
  readonly interval: number;
  readonly frames: number;
  readonly sheets: number;
  readonly framesPerSheet: number;
}) {
  const time = (frame: number) => formatTime((frame - 1) * input.interval);
  const sheets = Array.from({ length: input.sheets }, (_, index) => {
    const first = index * input.framesPerSheet + 1;
    const last = Math.min(input.frames, first + input.framesPerSheet - 1);
    const times = Array.from({ length: last - first + 1 }, (_, offset) => time(first + offset));
    return `- ${videoSheetPath(input.path, index + 1)}: ${times.join(", ")}`;
  });
  const every = `${input.interval.toFixed(1)} seconds`;
  const length =
    input.duration === undefined ? "length unknown" : `${formatTime(input.duration)} long`;
  const cut = (input.duration ?? 0) > MAX_AUDIO_SECONDS ? ", first 20 minutes only" : "";
  return [
    `Video: ${length}, ${input.width}x${input.height}, ${input.hasAudio ? "with audio" : "without audio"}.`,
    "",
    `Transcript of the audio (automatic, may contain errors${cut}):`,
    input.transcript,
    "",
    ...(input.frames === 0
      ? ["No frames could be extracted from the video."]
      : [
          `Frames were sampled every ${every}.${sheets.length > 0 ? " Each sheet shows its frames left to right, top to bottom:" : ""}`,
          ...sheets,
          input.frames === 1
            ? `The frame at full size: ${videoFramePath(input.path, 1)}`
            : `The same frames at full size: ${videoFramePath(input.path, 1)} to ${NodePath.basename(videoFramePath(input.path, input.frames))}. Frame 01 is at 0:00 and each next one is ${every} later.`,
        ]),
    "For another moment, extract it from the video with ffmpeg if it is available.",
    "",
  ].join("\n");
}

function isMissingExecutable(cause: unknown) {
  return cause instanceof Error && "code" in cause && cause.code === "ENOENT";
}

function transcriptFailure(error: SpeechService.SpeechError) {
  switch (error._tag) {
    case "SpeechModelNotFoundError":
      return "No transcript: no speech model is installed on the machine running T3 Code. One can be downloaded in Settings → Voice.";
    case "SpeechUnsupportedPlatformError":
      return "No transcript: speech transcription is not supported on the machine running T3 Code.";
    case "SpeechBusyError":
      return "No transcript: the speech model was busy with another recording.";
    default:
      return "No transcript: transcription failed.";
  }
}

export class VideoContext extends Context.Service<
  VideoContext,
  {
    readonly ensure: (path: string) => Effect.Effect<string | undefined>;
  }
>()("t3/provider/VideoContext") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const environment = yield* HostProcess.Environment;
  const clock = yield* Clock.Clock;
  // Only the local model: never send a user's attached audio to a cloud provider unasked.
  const speech = yield* Effect.serviceOption(SpeechService.SpeechService);
  const lock = yield* Semaphore.make(1);
  let attempt = 0;
  let reportedMissingTools = false;

  const run = (
    operation: VideoContextError["operation"],
    path: string,
    file: "ffmpeg" | "ffprobe",
    args: ReadonlyArray<string>,
    limits: { readonly timeout: number; readonly maxBuffer: number },
  ) =>
    Effect.tryPromise({
      try: (signal) =>
        new Promise<Buffer>((resolve, reject) => {
          NodeChildProcess.execFile(
            file,
            args,
            {
              signal,
              timeout: limits.timeout,
              maxBuffer: limits.maxBuffer,
              encoding: "buffer",
              windowsHide: true,
              env: environment,
            },
            (error, stdout) => (error ? reject(error) : resolve(stdout)),
          );
        }),
      catch: (cause) => new VideoContextError({ operation, path, cause }),
    });

  const transcribe = Effect.fn("VideoContext.transcribe")(function* (path: string) {
    const none = (text: string) => ({ spoken: false, text });
    if (Option.isNone(speech))
      return none(
        "No transcript: speech transcription is not available on the machine running T3 Code.",
      );
    const audio = yield* run(
      "audio",
      path,
      "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-f",
        inputFormat(path),
        "-i",
        path,
        "-t",
        String(MAX_AUDIO_SECONDS),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "s16le",
        "-",
      ],
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: MAX_AUDIO_SECONDS * 16_000 * 2 + 65_536 },
    );
    const pcm = audio.subarray(0, audio.byteLength - (audio.byteLength % 2));
    if (pcm.byteLength === 0) return none("The audio track is empty.");
    return yield* speech.value.transcribe(pcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, "pcm16").pipe(
      Effect.retry({
        times: 2,
        schedule: Schedule.spaced("2 seconds"),
        while: (error) => error._tag === "SpeechBusyError",
      }),
      Effect.map((text) =>
        text.trim()
          ? { spoken: true, text: text.trim() }
          : none("No speech was detected in the audio."),
      ),
      Effect.catch((error) => Effect.succeed(none(transcriptFailure(error)))),
    );
  });

  const extract = Effect.fn("VideoContext.extract")(function* (path: string) {
    const sidecar = videoContextPath(path);
    if (yield* fs.exists(sidecar)) return sidecar;
    const started = clock.currentTimeMillisUnsafe();
    const probe = yield* run(
      "probe",
      path,
      "ffprobe",
      [
        "-v",
        "error",
        "-f",
        inputFormat(path),
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        path,
      ],
      { timeout: PROBE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
    ).pipe(
      Effect.flatMap((stdout) => decodeProbe(stdout.toString("utf8"))),
      Effect.map(videoInfoFromProbe),
    );
    if (!probe) return;
    const plan = videoSamplingPlan(probe.duration);
    const layout = videoSheetLayout(probe.width, probe.height);
    const framesPerSheet = layout.columns * layout.rows;
    // ffmpeg reads % in an output name as a sequence pattern.
    const pattern = path.replaceAll("%", "%%");
    const intervalMs = Math.max(1, Math.round(plan.interval * 1000));
    const frames = run(
      "frames",
      path,
      "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-y",
        "-f",
        inputFormat(path),
        "-i",
        path,
        "-filter_complex",
        [
          `[0:V:0]fps=1000/${intervalMs},trim=end_frame=${VIDEO_CONTEXT_MAX_FRAMES},split=2[full][cells]`,
          `[full]scale=w='trunc(min(iw,${MAX_FRAME_EDGE}*iw/max(iw,ih))/2)*2':h=-2[frames]`,
          `[cells]scale=${layout.cellWidth}:-2,tile=${layout.columns}x${layout.rows}[sheets]`,
        ].join(";"),
        "-map",
        "[frames]",
        "-q:v",
        "4",
        "-start_number",
        "1",
        `${pattern}.frame-%02d.jpg`,
        "-map",
        "[sheets]",
        "-q:v",
        "4",
        "-start_number",
        "1",
        `${pattern}.sheet-%d.jpg`,
      ],
      { timeout: FFMPEG_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
    );
    const remaining = Math.max(
      0,
      TRANSCRIPT_BUDGET_MS - (clock.currentTimeMillisUnsafe() - started),
    );
    const none = (text: string) => ({ spoken: false, text });
    const transcript = probe.hasAudio
      ? transcribe(path).pipe(
          Effect.timeoutOption(Duration.millis(remaining)),
          Effect.map(Option.getOrElse(() => none("No transcript: transcription took too long."))),
          Effect.orElseSucceed(() => none("No transcript: the audio could not be read.")),
        )
      : Effect.succeed(none("The video has no audio track."));
    const removeImages = Effect.forEach(
      videoContextImagePaths(path),
      (image) => fs.remove(image, { force: true }).pipe(Effect.ignore),
      { discard: true },
    );
    // A failed frame pass must not drop the transcript: the request may be spoken.
    const [, speechResult] = yield* Effect.all(
      [
        frames.pipe(
          Effect.onError(() => removeImages),
          Effect.catch((error) =>
            Effect.logWarning("Video frame extraction failed.", { error: error.message }),
          ),
        ),
        transcript,
      ],
      { concurrency: "unbounded" },
    ).pipe(Effect.onInterrupt(() => removeImages));
    let written = 0;
    while (written < plan.frames && (yield* fs.exists(videoFramePath(path, written + 1)))) {
      written += 1;
    }
    if (written === 0 && !speechResult.spoken) {
      yield* removeImages;
      return;
    }
    let sheets = 0;
    while (
      sheets < Math.ceil(written / framesPerSheet) &&
      (yield* fs.exists(videoSheetPath(path, sheets + 1)))
    ) {
      sheets += 1;
    }
    const pending = `${sidecar}.${attempt++}.part`;
    yield* fs
      .writeFileString(
        pending,
        renderVideoContext({
          path,
          ...probe,
          transcript: speechResult.text,
          interval: plan.interval,
          frames: written,
          sheets,
          framesPerSheet,
        }),
      )
      .pipe(
        Effect.andThen(fs.rename(pending, sidecar)),
        Effect.ensuring(fs.remove(pending, { force: true }).pipe(Effect.ignore)),
        Effect.uninterruptible,
      );
    // Deleting the attachment while this ran removed nothing of ours, so remove it now.
    if (!(yield* fs.exists(path))) {
      yield* fs.remove(sidecar, { force: true }).pipe(Effect.ignore);
      yield* removeImages;
      return;
    }
    return sidecar;
  }, lock.withPermits(1));

  const extracting = yield* Cache.make({ capacity: Infinity, timeToLive: 0, lookup: extract });
  const ensure = Effect.fn("VideoContext.ensure")(
    function* (path: string) {
      if (!isVideoAttachmentFileName(path)) return;
      const sidecar = videoContextPath(path);
      if (yield* fs.exists(sidecar)) return sidecar;
      return yield* Cache.get(extracting, path);
    },
    Effect.catch((error) => {
      if (error._tag === "VideoContextError" && isMissingExecutable(error.cause)) {
        if (reportedMissingTools) return Effect.undefined;
        reportedMissingTools = true;
        return Effect.logWarning(
          "Video context needs ffmpeg and ffprobe on PATH; agents get only the video file.",
        ).pipe(Effect.as(undefined));
      }
      return Effect.logWarning("Video context preparation failed.", { error: error.message }).pipe(
        Effect.as(undefined),
      );
    }),
  );
  return VideoContext.of({ ensure });
});

export const layer = Layer.effect(VideoContext, make);
