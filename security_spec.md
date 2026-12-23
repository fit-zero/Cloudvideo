# KlangVault Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Owner-Only Profile & PII Isolation**: `/users/{userId}` contains PII (`email`). Only the authenticated verified owner (`request.auth.uid == userId`) can read or write their profile. Listing `/users` is strictly forbidden.
2. **Video-Only Enforcement at Schema Level**: Every `/videos/{videoId}` write MUST have `mimeType` matching `^video\/[a-zA-Z0-9.+\-]+$` and `extension` matching `^\.[a-z0-9]+$`. Non-video MIME types (e.g., `image/png`, `application/pdf`) are rejected at the Firestore rule boundary.
3. **Master Gate & Parent Ownership**: Every `/videos/{videoId}/renditions/{tier}` document requires the parent `/videos/{videoId}` to exist and have `ownerId == request.auth.uid` for writes.
4. **Terminal State Locking**: Once a `VideoRendition` reaches `status == 'completed'`, it cannot be mutated by subsequent updates. On `VideoAsset`, once `transcodeStatus == 'completed'`, `transcodeStatus` and `overallProgress` are locked immutable while `title` and `visibility` remain editable by the owner.
5. **Share Policy Isolation**: `/shares/{shareId}` must reference an existing `/videos/{videoId}` owned by `request.auth.uid`. `allowedEmails` is strictly capped (`size() <= 20`) and MUST be empty unless `visibility == 'restricted'` so public/unlisted link reads never expose emails. Listing `/shares` is strictly scoped to `resource.data.ownerId == request.auth.uid`.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Identity Spoofing on Video Create**: Authenticated user `alice` attempts to create `/videos/vid_1` with `ownerId: "bob"`.
2. **Ghost Field / Shadow Write**: Owner attempts to create `/videos/vid_1` with an extra shadow field `isAdminApproved: true`.
3. **Non-Video MIME Injection**: Owner attempts to create `/videos/vid_bad` with `mimeType: "application/pdf"` and `extension: ".pdf"`.
4. **ID Poisoning**: Owner attempts to create `/videos/invalid$id_with_1500_chars...` violating `isValidId()`.
5. **Unverified Email Write**: User with `email_verified: false` attempts to create `/videos/vid_2`.
6. **Client Timestamp Tampering**: Owner attempts to create `/videos/vid_3` with a forged past `createdAt` instead of `request.time`.
7. **Orphaned Rendition Write**: Attacker attempts to write `/videos/nonexistent/renditions/360p` without an existing parent `/videos/nonexistent` owned by attacker.
8. **Terminal Rendition Mutation**: Owner attempts to downgrade a completed rendition (`status: 'completed'`) back to `status: 'processing'` or alter `bitrateKbps`.
9. **Immutable Owner Transfer**: Owner attempts to update `ownerId` or `createdAt` on an existing `/videos/vid_1`.
10. **PII Leak via Restricted Share Read**: Stranger attempts to `get` `/shares/share_restricted` when their email is not in `allowedEmails`.
11. **Unscoped List Scraping**: User attempts to `list` `/videos` or `/shares` without `where('ownerId', '==', uid)`.
12. **Unbounded Array / Email Leak on Public Share**: Owner attempts to create a `public` share in `/shares/share_pub` with `allowedEmails: ["secret@example.com"]` or `> 20` entries.
