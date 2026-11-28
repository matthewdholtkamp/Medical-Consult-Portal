# MedCon Portal

MedCon is an educational simulator for fictional consults and public medical literature. Use synthetic cases and images. Keep patient data, Army CUI, and sensitive information out of this portal.

## Local staging

Use Node.js 24 or later. Supply an active Gemini API key in an owner-readable environment file outside the checkout. Store the key as `GEMINI_API_KEY`. Local staging listens on the loopback address only.

```sh
node --env-file=/path/to/medcon-gemini.env backend/stage.mjs
node --test backend/test/staging.test.mjs
```

Open `http://127.0.0.1:4178/`. `MEDCON_PORT` overrides the port. The tests use synthetic model responses and test records. Live tests should use fictional consult cases and public research topics.

| Task | Primary | Fallback |
| --- | --- | --- |
| Dashboard chat and intake | Gemini 3.5 Flash-Lite | |
| Consult drafts and Thinking Mode | Gemini 4 Hydrogen | Gemini 3.8 Flash, Gemini 3.5 Flash-Lite |
| Journal synthesis | Gemini 3.6 Flash | Gemini 3.8 Flash, Gemini 3.5 Flash-Lite |
| Radiology and ECG simulation | Gemini 3.8 Flash | Gemini 4 Hydrogen |
| Speech | Gemini 3.8 Flash-Lite TTS | |

Journal Club retrieves PubMed abstracts and links first. The report uses the first five abstracts in retrieval order and displays the full retrieved source list. Military Journal Club also retrieves links from the official Joint Trauma System index. JTS index entries are further reading, since the report generator has no guideline full text from the index. The page retains retrieved sources if synthesis fails. Drafts and journal reports can be downloaded locally from the portal.

## Protected cloud staging

Build the allowlisted static assets using `node backend/build-assets.mjs`. The Worker uses a SQLite Durable Object to keep a shared model request budget and a Worker-level Cloudflare Access policy to authenticate requests. Initialize it without a Gemini secret or a public route, configure Cloudflare Access to allow only the staging testers, then add the `GEMINI_API_KEY` Worker secret and enable the protected route. Check both an authenticated and an unauthenticated request before using the cloud environment.

A push to main runs the route tests and a small live smoke test with the configured Actions Gemini secret. The GitHub Pages deployment also requires the approved Cloudflare portal origin as `MEDCON_PORTAL_ORIGIN`. Existing page paths forward to matching paths on the protected origin. Rotate the previous browser-published credentials after the approved cutover. Rotation should take place after confirming a replacement key and removing the old public assets.

The `vantage/` prototype has its own runtime and deployment instructions.
