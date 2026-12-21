// The parsers for one binding, variable or secret each, each failing `missing_binding` by name on a gap. Only
// `env.ts` calls them, as `sso-config.ts` does for its own; no value is ever put in the error.
import { fail } from './errors';
import { isAgeRecipient, isSetupToken } from './secrets';

export type Source = Record<string, unknown>;

export function hasMethods(value: unknown, methods: readonly string[]): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return methods.every((m) => typeof record[m] === 'function');
}

export function binding(source: Source, name: string, methods: readonly string[]): unknown {
  const value = source[name];
  if (!hasMethods(value, methods)) fail('missing_binding', name);
  return value;
}

export function text(source: Source, name: string): string {
  const value = source[name];
  if (typeof value !== 'string' || value.trim() === '') fail('missing_binding', name);
  return value;
}

export function origin(source: Source, name: string): string {
  const value = text(source, name);
  if (!URL.canParse(value) || new URL(value).origin !== value) fail('missing_binding', name);
  return value;
}

export function address(source: Source, name: string): string {
  const value = text(source, name);
  if (!/^[^\s@<>]+@[^\s@<>]+$/.test(value)) fail('missing_binding', name);
  return value;
}

export function recipient(source: Source, name: string): string {
  const value = text(source, name);
  if (!isAgeRecipient(value)) fail('missing_binding', name);
  return value;
}

export function secret(source: Source, name: string, valid: (value: string) => boolean): string {
  const value = text(source, name);
  if (!valid(value)) fail('missing_binding', name);
  return value;
}

/** A var that may be unset or empty, which reads as null; set, it must be text. */
export function optionalText(source: Source, name: string): string | null {
  const value = source[name];
  if (value === undefined) return null;
  if (typeof value !== 'string') fail('missing_binding', name);
  return value.trim() === '' ? null : value;
}

/** `SSO_PROVIDERS` as text: a wrangler var written as a JSON array reaches the Worker as an array, so it is stringified. */
export function providersText(source: Source): string | null {
  const value = source.SSO_PROVIDERS;
  return Array.isArray(value) ? JSON.stringify(value) : optionalText(source, 'SSO_PROVIDERS');
}

/** A secret that may be unset or empty, which reads as null; set, it must have the shape `valid` names. */
export function optionalSecret(
  source: Source,
  name: string,
  valid: (value: string) => boolean,
): string | null {
  const value = source[name];
  if (value === undefined || value === '') return null;
  return secret(source, name, valid);
}

/** One of `allowed`, or `unset` when the name is not set at all; any other value fails by name. */
export function choice<T extends string>(
  source: Source,
  name: string,
  allowed: readonly T[],
  unset: T,
): T {
  const value = source[name];
  if (value === undefined) return unset;
  if (!allowed.some((option) => option === value)) fail('missing_binding', name);
  return value as T;
}

/** `MAIL` is `on` (or unset) to send through the `EMAIL` binding, or `off` to send nothing and need neither. */
export function mailOf(source: Source): { EMAIL: SendEmail; MAIL_FROM: string } | null {
  if (choice(source, 'MAIL', ['on', 'off'], 'on') === 'off') return null;
  return {
    EMAIL: binding(source, 'EMAIL', ['send']) as SendEmail,
    MAIL_FROM: address(source, 'MAIL_FROM'),
  };
}

/** The one-time first-admin token, trimmed like the one the form submits, when it is base64url of at least 32 random bytes; anything else is null, which turns the claim off. */
export function setupToken(source: Source): string | null {
  const value = source['SETUP_TOKEN'];
  return typeof value === 'string' && isSetupToken(value) ? value.trim() : null;
}

export type SetupTokenState = 'unset' | 'malformed' | 'set';

/** Why `setupToken` is null: nothing was set, or what was set has the wrong form, which an operator cannot tell apart otherwise. */
export function setupTokenState(source: Source): SetupTokenState {
  if (setupToken(source) !== null) return 'set';
  const value = source['SETUP_TOKEN'];
  const blank = value === undefined || (typeof value === 'string' && value.trim() === '');
  return blank ? 'unset' : 'malformed';
}

/**
 * `MCP_CLIENTS`: the https address prefixes, comma separated, of redirect URIs a client may use besides the
 * built-in ones. Each is an https URL with a path that ends in a slash, no query and no fragment, so a prefix can
 * never be satisfied by a longer host name; anything else fails by name. Unset or empty is none.
 */
export function clientPrefixes(source: Source): readonly string[] {
  const value = optionalText(source, 'MCP_CLIENTS');
  if (value === null) return [];
  const prefixes = value.split(',').map((entry) => entry.trim());
  for (const prefix of prefixes) {
    const url = URL.canParse(prefix) ? new URL(prefix) : null;
    if (
      !url ||
      url.protocol !== 'https:' ||
      url.search !== '' ||
      url.hash !== '' ||
      url.href !== prefix ||
      !prefix.endsWith('/')
    )
      fail('missing_binding', 'MCP_CLIENTS');
  }
  return prefixes;
}

/** Hosts that mean this machine; the OAuth client fetch and the `MCP=on` origin check both read them. */
export const LOOPBACK_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];

/**
 * `MCP=on` needs an https `ORIGIN`: the OAuth client-document fetch treats an http loopback `ORIGIN` as a development
 * machine, so a deploy left on the shipped http default must not open the agent routes. `LOCAL_DEV=on` (the generated
 * `.dev.vars` and the test bindings) waives https for a loopback http `ORIGIN` only, so a stray `LOCAL_DEV` on a
 * deployed host changes nothing.
 */
export function mcpOrigin(source: Source): void {
  if (choice(source, 'MCP', ['', 'on'], '') !== 'on') return;
  const here = origin(source, 'ORIGIN');
  const local =
    choice(source, 'LOCAL_DEV', ['', 'on'], '') === 'on' &&
    here.startsWith('http://') &&
    LOOPBACK_HOSTS.includes(new URL(here).hostname);
  if (!local && !here.startsWith('https://')) fail('missing_binding', 'ORIGIN');
}
