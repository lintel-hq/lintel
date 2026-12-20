// Password policy (BR-AUTH-07, NFR-SEC-001; CK ruling 2026-10-17, contract
// 1.1.0 wire-rules.md; DEF-06 #175). 12 to 128 characters with any characters,
// no composition or expiry rule, not equal to the account email, and not a
// common or predictable password (bundled SecLists top-10,000 list plus
// deterministic offline checks for repeated motifs, sequential/keyboard runs,
// and common-root + numeric/symbol/leetspeak variants).
// A breach is 400 INVALID_INPUT with the password field in details[].path and
// the policy reason in details[].message. No password value is echoed or logged.
import { readFileSync } from 'node:fs';
import { problems, type HttpProblem } from './problem.ts';

export const PASSWORD_POLICY = Object.freeze({ minLength: 12, maxLength: 128 });

const LIST_FILE = new URL('./data/seclists-10k-most-common.txt', import.meta.url);

/**
 * The bundled list, one entry per line, loaded once. Entries are stored with
 * letter case folded (ADR0020 D10: the common-password comparison folds case).
 */
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set(
  readFileSync(LIST_FILE, 'utf8')
    .split('\n')
    .map(line => line.replace(/\r$/, '').toLowerCase())
    .filter(line => line.length > 0),
);

const FORWARD_SEQUENCES = [
  '01234567890123456789',
  'abcdefghijklmnopqrstuvwxyz',
  'qwertyuiopasdfghjklzxcvbnm',
  '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p',
  'qazwsxedcrfvtgbyhnujmikolp',
  '1q2w3e4r5t6y7u8i9o0p',
];

const SEQUENCES = [
  ...FORWARD_SEQUENCES,
  ...FORWARD_SEQUENCES.map(s => [...s].reverse().join('')),
];

const COMMON_ROOTS: ReadonlySet<string> = new Set([
  'password', 'qwerty', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm',
  'admin', 'administrator', 'welcome', 'letmein', 'iloveyou',
  'sunshine', 'football', 'baseball', 'dragon', 'monkey',
  'master', 'shadow', 'superman', 'princess', 'changeme', 'trustno',
]);

const AFFIX_EDGE = /^[\d!@#$%^&*._\-+=?~]+|[\d!@#$%^&*._\-+=?~]+$/g;

function isRepeatedPattern(lower: string): boolean {
  for (let len = 1; len <= 3; len += 1) {
    if (lower.length < len * 2) continue;
    const motif = lower.slice(0, len);
    if (motif.repeat(Math.ceil(lower.length / len)).slice(0, lower.length) === lower) return true;
  }
  return false;
}

function isSequentialPattern(lower: string): boolean {
  return SEQUENCES.some(seq => seq.includes(lower));
}

function foldLeetspeak(value: string, oneAs: 'i' | 'l'): string {
  return value.replace(/[@013457$]/g, ch => {
    switch (ch) {
      case '@': case '4': return 'a';
      case '0': return 'o';
      case '1': return oneAs;
      case '3': return 'e';
      case '5': case '$': return 's';
      case '7': return 't';
      default: return ch;
    }
  });
}

/**
 * Deterministic, offline detection of common and predictable passwords (DEF-06).
 * Preserves strong multi-word passphrases and never mutates the caller's value.
 */
export function isCommonOrPredictablePassword(password: string): boolean {
  const lower = password.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return true;
  if (isRepeatedPattern(lower)) return true;
  if (isSequentialPattern(lower)) return true;

  // Single-token variant checks (multi-word passphrases with whitespace are not stripped;
  // affix/leetspeak folding targets high-risk weak roots so existing exact-list semantics
  // like TC-FR-008-APP-27 remain intact without false positives).
  if (!/\s/.test(lower)) {
    const core = lower.replace(AFFIX_EDGE, '');
    if (core.length >= 4 && core !== lower) {
      if (COMMON_ROOTS.has(core) || COMMON_ROOTS.has(foldLeetspeak(core, 'i')) || COMMON_ROOTS.has(foldLeetspeak(core, 'l'))) return true;
    }
    if (core.length >= 3 && core !== lower && isSequentialPattern(core)) return true;
  }
  return false;
}

export const POLICY_REASONS = Object.freeze({
  length: `Password must be ${PASSWORD_POLICY.minLength} to ${PASSWORD_POLICY.maxLength} characters.`,
  email: 'Password must not be the account email.',
  common: 'Password is in the list of common passwords.',
});

/**
 * Return the policy problem for a candidate password, or null when it passes.
 * The email comparison ignores case because app_user.email is citext; the list
 * and predictability comparisons fold letter case (ADR0020 D10, DEF-06).
 */
export function passwordPolicyProblem(password: string, email: string, field: string): HttpProblem | null {
  let reason: string | null = null;
  if (password.length < PASSWORD_POLICY.minLength || password.length > PASSWORD_POLICY.maxLength) reason = POLICY_REASONS.length;
  else if (password.toLowerCase() === email.toLowerCase()) reason = POLICY_REASONS.email;
  else if (isCommonOrPredictablePassword(password)) reason = POLICY_REASONS.common;
  return reason === null ? null : problems.invalidInput('The password does not meet the password policy.', [{ path: field, message: reason }]);
}

export function assertPasswordPolicy(password: string, email: string, field: string): void {
  const problem = passwordPolicyProblem(password, email, field);
  if (problem) throw problem;
}
