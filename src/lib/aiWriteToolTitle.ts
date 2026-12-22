/** Gives a sentence-case title for a tool name, for example "Delete time punch". */
export function writeToolTitle(name: string): string {
  const text = name.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}
