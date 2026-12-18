// D6: suggest an employee for a POS login name.
// The UI shows the suggestion. Nothing saves until a manager confirms it.

export interface SuggestableEmployee {
  id: string;
  name: string;
  is_active: boolean;
}

const MIN_PREFIX_LENGTH = 3;

function normalize(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function matches(posName: string, employeeName: string): boolean {
  if (!employeeName) return false;
  if (posName === employeeName) return true;
  if (posName === employeeName.split(' ')[0]) return true;
  return posName.length >= MIN_PREFIX_LENGTH && employeeName.startsWith(posName);
}

/**
 * Returns the one active employee whose name matches the POS name.
 * A match is the full name, the first word, or a prefix of 3 or more characters.
 * Returns null when no employee matches or when two or more employees match.
 */
export function suggestEmployeeForLogin<T extends SuggestableEmployee>(
  posName: string,
  employees: readonly T[],
): T | null {
  const target = normalize(posName);
  if (!target) return null;

  let found: T | null = null;
  for (const employee of employees) {
    if (!employee.is_active || !matches(target, normalize(employee.name))) continue;
    if (found) return null;
    found = employee;
  }
  return found;
}
