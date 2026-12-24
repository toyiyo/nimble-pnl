/** Gives a sentence-case text for a snake_case name, for example "Delete time punch". */
function snakeToSentence(name: string): string {
  const text = name.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Gives a sentence-case title for a tool name, for example "Delete time punch". */
export function writeToolTitle(name: string): string {
  return snakeToSentence(name);
}

/** Gives a sentence-case label for an argument or fact name, for example "Punch id". */
export function fieldLabel(name: string): string {
  return snakeToSentence(name);
}
