# InstaDesk — web-ext lint baseline (Dec 2, 2026)

Tool: `web-ext` 10.8.0 (Mozilla, MPL-2.0), installed LOCALLY in this project (`npm install` — `node_modules/.bin/web-ext`, listed in `package.json` devDependencies). Local install is deliberate: a global `npm install -g web-ext` was wiped by a Dec 2, 2026 service restart that reverted everything outside `/home`; the local install lives in `/home` and survives restarts. If `web-ext` is ever missing, run `npm install` here — do not reinstall globally.
Run: `npm run lint` (or `web-ext lint --source-dir extension`) from `~/workspace/inssist-like-app/`.
Package: `npm run build` writes a zip to `dist/` (verified Dec 2, 2026).

## Baseline on v0.5.0 (Dec 2, 2026): 2 errors, 0 notices, 7 warnings — exit 1

### The 2 errors are Firefox-only, NOT Chrome MV3 problems — accepted, do not "fix" by changing the manifest for Firefox
1. `BACKGROUND_SERVICE_WORKER_NOFALLBACK` — Firefox wants `background.scripts` as a fallback next to `service_worker`. Chrome MV3 uses `service_worker` alone; this is correct for a Chrome-first extension.
2. `ADDON_ID_REQUIRED` — Firefox MV3 requires an add-on ID in the manifest. Chrome does not use one.

### The 7 warnings — 1 Firefox-only + 6 real code findings for the InstaDesk team to triage
- `MISSING_DATA_COLLECTION_PERMISSIONS` — Firefox-only key, ignore for Chrome.
- `UNSAFE_VAR_ASSIGNMENT` (x6) — dynamic values assigned to `innerHTML` in popup.js. Real code-quality finding (XSS/perf risk if the values ever come from untrusted input). Triage: confirm the values are Jay's own data only; consider `textContent`/sanitised templates. Not a ship-blocker for a Chrome extension, but do not add more innerHTML assignments.

### What the lint PROVED (the MV3-violation check that matters)
- No `eval`, no remote code, no forbidden MV3 patterns found. Manifest is valid MV3 (`manifest_version: 3`, `service_worker` background).
- Rule for the gate: a lint run fails the build ONLY on new Chrome-relevant errors (eval, remote code, bad manifest, bad permissions). The 2 Firefox-only errors above are the accepted baseline — if the error count rises above 2, or a new error code appears, that is a real regression.
