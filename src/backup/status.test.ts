import { describe, expect, it } from 'vitest';
import { SETUP_TOKEN_FORM } from '../lib/secrets';
import { setupTokenLine } from './status';

describe('the setup token line on the settings page', () => {
  it('tells an unset, a set and a malformed SETUP_TOKEN apart, and gives the form a malformed one needs', () => {
    expect(setupTokenLine('unset')).toBe('SETUP_TOKEN is not set.');
    expect(setupTokenLine('set')).toContain('SETUP_TOKEN is set. Delete it');
    const line = setupTokenLine('malformed');
    expect(line).toContain('set but malformed');
    expect(line).toContain(SETUP_TOKEN_FORM);
  });
});
