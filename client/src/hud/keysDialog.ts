// The Keys panel: the shortcut list that used to be always on screen. Opened with ? or the last button of the row;
// written the same way as navigationDialog.ts. The list itself is in index.html.

import { isTyping } from './settingsDialog.ts';

export interface KeysDialogOptions {
  onOpenChange(open: boolean): void;
}

export interface KeysDialog {
  readonly isOpen: boolean;
}

export function createKeysDialog({ onOpenChange }: KeysDialogOptions): KeysDialog {
  const dialog = document.getElementById('keys-dialog') as HTMLDialogElement;
  const button = document.getElementById('keys-button') as HTMLButtonElement;

  function open(): void {
    if (dialog.open) return;
    onOpenChange(true);
    dialog.showModal();
  }

  dialog.addEventListener('close', () => {
    onOpenChange(false);
    button.focus();
  });
  button.addEventListener('click', open);
  document.getElementById('keys-close')!.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); });

  addEventListener('keydown', e => {
    // By key position, like the other shortcuts, so it also works while the Hebrew layout is on.
    if (e.code !== 'Slash' || !e.shiftKey || e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
    if (!dialog.open && document.querySelector('dialog[open]')) return; // another panel is open
    e.preventDefault();
    if (dialog.open) dialog.close(); else open();
  });

  return {
    get isOpen() { return dialog.open; },
  };
}
