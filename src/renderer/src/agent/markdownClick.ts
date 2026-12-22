/** Clicks in the Markdown of an assistant message: the copy buttons of its code blocks and its links. */
import type { MouseEvent } from 'react';
import { copyMarkdownCode, externalMarkdownUrl, projectLinkPath } from '../components/MarkdownPreview';
import { openLocalFile } from '../files';
import { confirmTerminalLink } from '../terminalLinks';

/** `relative` under `cwd`, with the slashes of the system. */
export function pathIn(cwd: string, relative: string): string {
  const path = `${cwd.replace(/[\\/]+$/, '')}/${relative}`;
  return window.mc.platform === 'win32' ? path.replace(/\//g, '\\') : path;
}

/** The file under `cwd` a relative link points at (a line number after the name is left out); null for one that leaves it. */
function linkedFile(href: string, cwd: string): string | null {
  const relative = projectLinkPath(href.replace(/:\d+(?::\d+)?$/, ''), '');
  return relative && cwd ? pathIn(cwd, relative) : null;
}

/** For `onClick` and `onAuxClick` (the middle button follows links too) of the element around the Markdown. */
export function handleMarkdownClick(e: MouseEvent, cwd: string): void {
  if (e.button !== 0 && e.button !== 1) return;
  const target = e.target as Element;
  const copy = target.closest('.md-code-copy');
  if (copy) {
    if (e.button === 0) copyMarkdownCode(copy);
    return;
  }
  const anchor = target.closest('a');
  if (!anchor) return;
  // The app itself must never navigate.
  e.preventDefault();
  const href = anchor.getAttribute('href') ?? '';
  const external = externalMarkdownUrl(href);
  if (external) {
    void confirmTerminalLink(external);
    return;
  }
  const file = linkedFile(href, cwd);
  if (file) void openLocalFile(file);
}
