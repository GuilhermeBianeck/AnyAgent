// Strip ANSI escape sequences from TTY output for clean terminal/Telegram/MCP rendering.
// Matches CSI sequences, OSC sequences, DCS/APC/PM sequences, and other common control codes.
const ANSI_RE =
  /\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)|\x1B[PX^_][^\x1B]*\x1B\\|\x1B\[[0-?]*[ -/]*[@-~]|\x1B[@-Z\\-_]|\x1B[()][AB012]/g;

const CONTROL_AND_BIDI_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;

export const MAX_RESULT_BYTES = 64 * 1024;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

/**
 * Strip ANSI escape sequences, C0/C1 control codes, and bidi overrides before
 * printing untrusted worker data to an operator's terminal (SEC-09).
 */
export function stripTerminalControl(text: string): string {
  return stripAnsi(text).replace(CONTROL_AND_BIDI_RE, '');
}

/**
 * Fold carriage-return spinner overwrites (\r without \n), strip ANSI/control
 * sequences, and cap to MAX_RESULT_BYTES using head+tail truncation so stock
 * PTY workers return clean results to MCP and A2A callers (V13, UX-13).
 */
export function cleanTerminalOutput(raw: string, maxChars: number = MAX_RESULT_BYTES): string {
  const normalized = stripAnsi(raw).replace(/\r\n/g, '\n');
  const lines = normalized.split('\n').map(line => {
    if (!line.includes('\r')) return line;
    const parts = line.split('\r');
    // Keep the final non-empty overwrite frame on the line (handles spinners).
    for (let i = parts.length - 1; i >= 0; i--) {
      if (parts[i].length > 0) return parts[i];
    }
    return '';
  });
  let cleaned = lines.join('\n').replace(CONTROL_AND_BIDI_RE, '').trim();
  if (cleaned.length > maxChars) {
    const marker = '\n\n...[truncated]...\n\n';
    const half = Math.max(0, Math.floor((maxChars - marker.length) / 2));
    cleaned = cleaned.slice(0, half) + marker + cleaned.slice(cleaned.length - half);
  }
  return cleaned;
}
