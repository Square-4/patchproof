import type { DiffHunkFile } from './types.js';

const SKIP_EXT = /\.(lock|png|jpg|jpeg|gif|webp|ico|woff2?|ttf|wasm|pdf|zip|map)$/i;
const SKIP_NAME = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$/i;
const UI_EXT = /\.(tsx|jsx|css|scss|html|vue|svelte)$/i;
const DOC_EXT = /\.(md|mdx|txt|rst|html|tsx|jsx)$/i;

export function parseUnifiedDiff(raw: string): DiffHunkFile[] {
  const files: DiffHunkFile[] = [];
  const lines = raw.split(/\r?\n/);
  let current: DiffHunkFile | null = null;
  let newLineNo = 0;
  let oldLineNo = 0;

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      current = null;
      continue;
    }
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim().replace(/^b\//, '');
      if (target === '/dev/null' || SKIP_EXT.test(target) || SKIP_NAME.test(target)) {
        current = null;
        continue;
      }
      current = {
        path: target,
        added: [],
        removed: [],
        isUiFile: UI_EXT.test(target),
        isDocFile: DOC_EXT.test(target),
      };
      files.push(current);
      continue;
    }
    if (!current) continue;

    if (line.startsWith('@@ ')) {
      const m = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) {
        oldLineNo = Number(m[1]);
        newLineNo = Number(m[2]);
      }
      continue;
    }
    if (line.startsWith('--- ')) continue;

    if (line.startsWith('+')) {
      current.added.push({ line: newLineNo, text: line.slice(1) });
      newLineNo += 1;
    } else if (line.startsWith('-')) {
      current.removed.push({ line: oldLineNo, text: line.slice(1) });
      oldLineNo += 1;
    } else if (line.startsWith(' ')) {
      oldLineNo += 1;
      newLineNo += 1;
    }
  }

  return files;
}
