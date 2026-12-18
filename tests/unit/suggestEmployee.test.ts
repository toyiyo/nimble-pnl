import { describe, it, expect } from 'vitest';

import {
  suggestEmployeeForLogin,
  type SuggestableEmployee,
} from '@/lib/commissions/suggestEmployee';

const emp = (id: string, name: string, is_active = true): SuggestableEmployee => ({
  id,
  name,
  is_active,
});

describe('suggestEmployeeForLogin (D6)', () => {
  const staff = [
    emp('e1', 'Ana Ruiz'),
    emp('e2', 'Benjamin Cole'),
    emp('e3', 'Carla Diaz'),
  ];

  it('matches the exact full name', () => {
    expect(suggestEmployeeForLogin('Ana Ruiz', staff)?.id).toBe('e1');
  });

  it('matches the first word of the name', () => {
    expect(suggestEmployeeForLogin('Carla', staff)?.id).toBe('e3');
  });

  it('matches a prefix of 3 or more characters', () => {
    expect(suggestEmployeeForLogin('Ben', staff)?.id).toBe('e2');
    expect(suggestEmployeeForLogin('Benjamin C', staff)?.id).toBe('e2');
  });

  it('does not match a prefix of fewer than 3 characters', () => {
    expect(suggestEmployeeForLogin('Be', staff)).toBeNull();
  });

  it('does not match a name in the middle of the full name', () => {
    expect(suggestEmployeeForLogin('Ruiz', staff)).toBeNull();
  });

  it('returns NULL on a tie between two employees', () => {
    const tied = [emp('a', 'Ana Ruiz'), emp('b', 'Ana Lopez')];
    expect(suggestEmployeeForLogin('Ana', tied)).toBeNull();
  });

  it('returns NULL when an exact match ties with a prefix match', () => {
    const tied = [emp('a', 'Sam'), emp('b', 'Samuel Ortiz')];
    expect(suggestEmployeeForLogin('Sam', tied)).toBeNull();
  });

  it('skips inactive employees', () => {
    const list = [emp('a', 'Ana Ruiz', false), emp('b', 'Ana Lopez')];
    expect(suggestEmployeeForLogin('Ana', list)?.id).toBe('b');
    expect(suggestEmployeeForLogin('Ana Ruiz', list)).toBeNull();
  });

  it('ignores case, outer spaces, and repeated inner spaces', () => {
    expect(suggestEmployeeForLogin('  aNA   rUIZ ', staff)?.id).toBe('e1');
    const spaced = [emp('x', '  Ana    Ruiz  ')];
    expect(suggestEmployeeForLogin('ana ruiz', spaced)?.id).toBe('x');
    expect(suggestEmployeeForLogin('ANA', spaced)?.id).toBe('x');
  });

  it('returns NULL for an empty or blank POS name', () => {
    expect(suggestEmployeeForLogin('', staff)).toBeNull();
    expect(suggestEmployeeForLogin('   ', staff)).toBeNull();
  });

  it('returns NULL when no employee matches', () => {
    expect(suggestEmployeeForLogin('Zed', staff)).toBeNull();
    expect(suggestEmployeeForLogin('Ana', [])).toBeNull();
  });
});
