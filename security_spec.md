# AppNest Firestore Security Specification

## 1. Data Invariants
1. **User Profiles (`/users/{userId}`)**: A profile document can only be created or updated by its verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`), and `uid` and `createdAt` are immutable after creation. Profiles cannot be deleted by clients.
2. **Admin Roles (`/admins/{userId}`)**: Admin role documents are read-only for the owning user and cannot be written from client SDKs.
3. **Published Apps (`/apps/{appId}`)**:
   - Every app document must have a valid `ownerId` matching `request.auth.uid` on creation, initial `downloads == 0`, and server timestamps `createdAt == request.time` and `updatedAt == request.time`.
   - Public list queries are enforced at rule level (`resource.data.status == 'public'`, or `ownerId == request.auth.uid`, or `isAdmin()`). Hidden apps are never leaked to anonymous or third-party users.
   - Only the app owner or an admin can edit app fields, toggle `status` (`public` / `hidden`), or delete an app.
   - Download counter updates can only increment `downloads` by `+1` on public apps without modifying any other app field.
4. **App Screenshots (`/apps/{appId}/screenshots/{shotId}`)**:
   - Screenshots belong to an existing parent `/apps/{appId}` document (enforced via `exists()` / `get()`).
   - Only the parent app's owner or an admin can create or delete screenshots.
5. **App Reviews (`/apps/{appId}/reviews/{reviewId}`)**:
   - Reviews belong to an existing `public` parent `/apps/{appId}` document.
   - A verified signed-in user can only create a review with their own `userId == request.auth.uid`, `rating` between `1` and `5`, and `createdAt == request.time`.
   - Only the review author or an admin can delete a review.
6. **Settings (`/settings/{settingId}`)**:
   - Accessible exclusively to verified admins (`isAdmin()`).

## 2. The "Dirty Dozen" Adversarial Payloads
All 12 payloads below MUST return `PERMISSION_DENIED`:
1. **Shadow Field Injection on App Create**: Creating `/apps/app1` with extra field `isFeatured: true` or `verified: true`.
2. **Inflated Initial Downloads**: Creating `/apps/app1` with `downloads: 99999`.
3. **Owner Spoofing on App Create**: Creating `/apps/app1` with `ownerId: "victim-uid"` while authenticated as `"attacker-uid"`.
4. **Unverified Email Write**: Creating `/apps/app1` with `request.auth.token.email_verified == false`.
5. **Poisoned ID Path**: Accessing `/apps/bad..id/../../users` or a 500-char document ID (`!isValidId(appId)`).
6. **Oversized Payload DoW**: Creating `/apps/app1` with a 50 KB `description` or invalid `rating: 99`.
7. **Unauthorized App Edit**: Updating `/apps/app1` `name` or `status` by a signed-in user who is neither `ownerId` nor `isAdmin()`.
8. **Immutable Field Tampering**: Updating `/apps/app1` attempting to change `ownerId` or `createdAt`.
9. **Hidden App Scraping**: Querying `list` on `/apps` without filtering `status == 'public'` as a non-admin.
10. **Download Counter Manipulation**: Updating `/apps/app1` setting `downloads: existing.downloads + 100` or `downloads: 0`.
11. **Orphaned / Hidden App Review**: Creating `/apps/hiddenApp/reviews/rev1` when parent app is `hidden` or non-existent.
12. **Unauthorized Settings Access**: Reading or writing `/settings/github` as a regular non-admin signed-in user.
