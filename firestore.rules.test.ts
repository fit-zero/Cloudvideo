import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

/**
 * Security Rules Structural & Dirty-Dozen Invariant Verification
 * Verifies that firestore.rules enforces all 8 Pillars and guards against
 * the Dirty Dozen payloads defined in security_spec.md.
 */
const rulesPath = fs.existsSync('firestore.rules') ? 'firestore.rules' : 'DRAFT_firestore.rules';
const rules = fs.readFileSync(rulesPath, 'utf8');

test('Global safety net deny-all catch-all is first rule block', () => {
  assert.match(rules, /rules_version\s*=\s*'2'/);
  assert.match(rules, /match\s*\/\{document=\*\*\}\s*\{\s*allow\s+read,\s*write:\s*if\s+false;\s*\}/);
});

test('All collections have validation blueprints and ID poisoning guards', () => {
  for (const helper of [
    'isValidId',
    'isValidUserProfile',
    'isValidVideoAsset',
    'isValidRendition',
    'isValidSharePolicy',
  ]) {
    assert.ok(rules.includes(`function ${helper}(`), `Missing helper ${helper}`);
  }
  assert.ok(rules.includes("id.matches('^[a-zA-Z0-9_\\\\-]+$')"));
});

test('Dirty Dozen #3: Video-only MIME & extension enforced in rules', () => {
  assert.ok(rules.includes("data.mimeType.matches('^video\\\\/[a-zA-Z0-9.+\\\\-]+$')"));
  assert.ok(rules.includes("data.extension.matches('^\\\\.[a-z0-9]+$')"));
});

test('Dirty Dozen #1, #5, #6, #9: Verified email, ownerId immutability, and server request.time enforced', () => {
  assert.ok(rules.includes('request.auth.token.email_verified == true'));
  assert.ok(rules.includes('incoming().ownerId == request.auth.uid'));
  assert.ok(rules.includes('incoming().ownerId == existing().ownerId'));
  assert.ok(rules.includes('incoming().createdAt == request.time'));
  assert.ok(rules.includes('incoming().updatedAt == request.time'));
});

test('Dirty Dozen #7 & #8: Master Gate get() and terminal state lock on renditions', () => {
  assert.ok(rules.includes('get(/databases/$(database)/documents/videos/$(videoId)).data.ownerId == request.auth.uid'));
  assert.ok(rules.includes("existing().status != 'completed'"));
  assert.ok(rules.includes("existing().transcodeStatus != 'completed'"));
});

test('Dirty Dozen #10, #11, #12: PII isolation, bounded allowedEmails, and scoped allow list', () => {
  assert.ok(rules.includes('allow list: if false;'));
  assert.ok(rules.includes('allow list: if isSignedIn() && existing().ownerId == request.auth.uid;'));
  assert.ok(rules.includes('data.allowedEmails.size() <= 20'));
  assert.ok(rules.includes("data.visibility == 'restricted'"));
});
