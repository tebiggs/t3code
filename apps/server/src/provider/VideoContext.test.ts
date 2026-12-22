import { describe, expect, it } from "@effect/vitest";

import { attachmentStoragePaths, videoContextPath } from "../attachmentPaths.ts";
import { videoInfoFromProbe, videoSamplingPlan, videoSheetLayout } from "./VideoContext.ts";

describe("VideoContext", () => {
  it("lays out sheets by displayed orientation, after rotation", () => {
    const stream = { codec_type: "video", width: 1844, height: 720 };
    const rotated = videoInfoFromProbe({
      streams: [{ ...stream, side_data_list: [{ rotation: -90 }] }, { codec_type: "audio" }],
      format: { duration: "43.2" },
    });
    expect(rotated).toEqual({ duration: 43.2, width: 720, height: 1844, hasAudio: true });
    expect(videoSheetLayout(rotated!.width, rotated!.height)).toEqual({
      columns: 5,
      rows: 1,
      cellWidth: 432,
    });
    const flipped = videoInfoFromProbe({
      streams: [{ ...stream, tags: { rotate: "180" } }],
      format: { duration: "10" },
    });
    expect(flipped).toMatchObject({ width: 1844, height: 720, hasAudio: false });
    expect(videoSheetLayout(flipped!.width, flipped!.height)).toEqual({
      columns: 2,
      rows: 2,
      cellWidth: 960,
    });
    expect(
      videoInfoFromProbe({ streams: [{ codec_type: "audio" }], format: { duration: "10" } }),
    ).toBeUndefined();
  });

  it("still samples a recording whose header carries no duration", () => {
    const info = videoInfoFromProbe({
      streams: [{ codec_type: "video", width: 1280, height: 720 }],
    });
    expect(info).toMatchObject({ duration: undefined, width: 1280, height: 720 });
    expect(videoSamplingPlan(info!.duration)).toEqual({ interval: 2, frames: 30 });
  });

  it("removes a video's context files with the attachment", () => {
    const paths = attachmentStoragePaths("/a/t-1-mp4.MP4");
    expect(paths).toContain(videoContextPath("/a/t-1-mp4.MP4"));
    expect(paths).toContain("/a/t-1-mp4.MP4.frame-01.jpg");
    expect(paths).toContain("/a/t-1-mp4.MP4.frame-30.jpg");
    expect(paths).toContain("/a/t-1-mp4.MP4.sheet-8.jpg");
    expect(attachmentStoragePaths("/a/t-1-pdf.pdf").some((path) => path.endsWith(".jpg"))).toBe(
      false,
    );
  });
});
