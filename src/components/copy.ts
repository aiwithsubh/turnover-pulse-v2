export type CopyOutcome = 'copied' | 'selected';

/**
 * Copy text in every browser: try the async Clipboard API, and if it is missing or blocked,
 * select the text in the given field (and try the legacy copy command) so the user can press Ctrl/Cmd+C.
 */
export async function copyText(text: string, field?: HTMLTextAreaElement | HTMLInputElement | null): Promise<CopyOutcome> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return 'copied';
    }
  } catch {
    // fall through to selection
  }
  if (field) {
    field.focus();
    field.select();
    try {
      // Legacy path for older browsers; harmless where unsupported.
      if (document.execCommand('copy')) return 'copied';
    } catch {
      // ignore
    }
  }
  return 'selected';
}
