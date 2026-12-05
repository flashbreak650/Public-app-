# Security Specification (AppNest Firestore Rules)

## 1. Data Invariants
- Every user profile document at `/users/{userId}` MUST belong to `request.auth.uid == userId` with `request.auth.token.email_verified == true`.
- User email PII inside `/users/{userId}` MUST only be readable (`get`) by the owning user (`isOwner(userId)`) or an admin (`isAdmin()`). No `list` scraping of `/users` is permitted for non-admins.
- `uid` and `createdAt` are immutable after creation; `createdAt` and `updatedAt` MUST match `request.time`.
- `/admins/{userId}` is read-only for clients (`allow write: if false`).

## 2. Adversarial "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. Unauthenticated read of `/users/u1`
2. Authenticated user `u2` reading `/users/u1` (cross-user PII leak)
3. Authenticated user `u2` creating `/users/u1` (identity spoofing)
4. Authenticated user `u1` with `email_verified: false` creating `/users/u1`
5. Creating `/users/u1` with `uid: "u2"` (mismatching path/auth UID)
6. Creating `/users/u1` with an extra ghost field `{ isAdmin: true }`
7. Creating `/users/u1` with client-forged `createdAt` timestamp instead of `request.time`
8. Updating `/users/u1` to change `uid` or `createdAt`
9. Updating `/users/u1` with a 5000-char `name` string (resource exhaustion)
10. Listing `/users` as a regular authenticated user
11. Creating or deleting `/admins/u1` as a regular authenticated user
12. Accessing an undeclared path `/arbitrary/doc1`
