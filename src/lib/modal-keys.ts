/** Returns true when a modal dialog should dismiss in response to a keydown event. */
export function shouldCloseModalOnKey(key: string, busy: boolean): boolean {
  return key === 'Escape' && !busy
}
