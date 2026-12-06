import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from 'age-encryption';
import { describe, expect, it } from 'vitest';
import { isAgeRecipient } from './secrets';

describe('isAgeRecipient', () => {
  it('accepts the post-quantum recipient age-keygen 1.4 makes, and one the library really encrypts to', async () => {
    const identity = await generateHybridIdentity();
    const recipient = await identityToRecipient(identity);
    expect(recipient).toMatch(/^age1pq1/);
    expect(isAgeRecipient(recipient)).toBe(true);
    const encrypter = new Encrypter();
    encrypter.addRecipient(recipient);
    const sealed = await encrypter.encrypt('hello');
    const decrypter = new Decrypter();
    decrypter.addIdentity(identity);
    expect(await decrypter.decrypt(sealed, 'text')).toBe('hello');
  });

  it('refuses a cut-off or padded post-quantum recipient, an identity and junk', async () => {
    const recipient = await identityToRecipient(await generateHybridIdentity());
    for (const bad of [
      recipient.slice(0, -1),
      `${recipient}q`,
      'age1pq1',
      'AGE-SECRET-KEY-1',
      '',
    ]) {
      expect(isAgeRecipient(bad)).toBe(false);
    }
  });
});
