/** Keep edit keys separate to preserve original drafts. */
const QUEUED_EDIT_DRAFT_MARKER = "~queued-edit~";

export function queuedEditDraftKey(threadKey: string, runId: string): string {
  return `${threadKey}${QUEUED_EDIT_DRAFT_MARKER}${runId}`;
}

export function isQueuedEditDraftKey(draftKey: string): boolean {
  return draftKey.includes(QUEUED_EDIT_DRAFT_MARKER);
}

/** The key of the thread a thread draft or one of its queued edits belongs to. */
export function draftThreadKey(draftKey: string): string {
  return draftKey.split(QUEUED_EDIT_DRAFT_MARKER)[0] ?? draftKey;
}
