// A POS login is unique by POS system and POS employee id (design D7).
// The same id can exist on Focus and on Toast, so a bare id is not a key.

export type PosSystem = 'focus' | 'toast';

export interface PosLoginIdentity {
  pos_system: PosSystem;
  pos_employee_id: string;
}

/** The key of a POS login, for maps, sets and React keys. Example: 'toast:abc'. */
export function loginKey(l: PosLoginIdentity): string {
  return `${l.pos_system}:${l.pos_employee_id}`;
}

/** The short tag of a login. Focus: 'Focus #17'. Toast: 'Toast server 1a2b3c4d'. */
export function posLoginTag(l: PosLoginIdentity): string {
  return l.pos_system === 'toast' ? `Toast server ${l.pos_employee_id.slice(0, 8)}` : `Focus #${l.pos_employee_id}`;
}

/** True when the logins come from both POS systems. Then the rows show a POS badge. */
export function hasBothPos(logins: readonly { pos_system: PosSystem }[]): boolean {
  return logins.some((l) => l.pos_system === 'focus') && logins.some((l) => l.pos_system === 'toast');
}
