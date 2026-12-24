# Handoff
Updated: 2026-12-24

## State
Auth middleware refactored in `src/auth/session.ts`; `refreshToken()` now rotates
the refresh token. Login flow works; logout still uses the old cookie helper.
No tests yet for token rotation.

## Next steps
1. Update `logout()` in `src/auth/session.ts` to clear the rotated cookie.
2. Add `src/auth/session.test.ts` covering rotation and logout.
3. Run `npm test && npm run build`.

## Open questions
- Should a reused refresh token revoke the whole session family? Recommendation:
  yes, revoke and log a warning.

## Last verified
- `npm test` → 41 passed, 0 failed.
- `npm run build` → clean.

## Do not
- Do not change the cookie name `sid`; production sessions depend on it.
- Do not commit `.env`; secrets are injected by the deploy platform.
