# MedCon Portal

MedCon is an educational simulator for fictional consults and public medical literature. Use synthetic cases and images. Keep patient data, Army CUI, and sensitive information out of this portal.

## Local staging

Use Node.js 24 or later. Supply an active Gemini API key in an owner-readable environment file outside the checkout. Store the key as `GEMINI_API_KEY`. Local staging listens on the loopback address only.

```sh
node --env-file=/path/to/medcon-gemini.env backend/stage.mjs
node --test backend/test/*.test.mjs
```

Open `http://127.0.0.1:4178/`. `MEDCON_PORT` overrides the port. The tests use synthetic model responses and test records. Live tests should use fictional consult cases and public research topics.

| Task | Primary | Fallback |
| --- | --- | --- |
| Dashboard chat and intake | Gemini 3.5 Flash-Lite | |
| Consult drafts and Thinking Mode | Gemini 4 Hydrogen | Gemini 3.8 Flash, Gemini 3.5 Flash-Lite |
| Journal synthesis | Gemini 3.6 Flash | Gemini 3.8 Flash, Gemini 3.5 Flash-Lite |
| Radiology and ECG simulation | Gemini 3.8 Flash | Gemini 4 Hydrogen |
| Speech | Gemini 3.8 Flash-Lite TTS | |

Journal Club displays the full retrieved source list and uses up to five PubMed-indexed abstracts for article appraisal and discussion. Military Journal Club also reads text from up to two topic-matched PDFs from the official Joint Trauma System index. The browser ranks the extracted pages by topic and scope and sends up to four excerpts per document with their physical PDF page numbers. The portal links only verified page citations to the official PDF. Index-only links remain available if a document has no readable text. The page retains retrieved sources if synthesis fails. Drafts and journal reports can be downloaded locally from the portal.

## Protected cloud staging

Build the allowlisted static assets using `node backend/build-assets.mjs`. The Worker uses a SQLite Durable Object to keep a shared model request budget and a Worker-level Cloudflare Access policy to authenticate requests. Initialize it without a Gemini secret or a public route, configure Cloudflare Access to allow only the staging testers, then add the `GEMINI_API_KEY` Worker secret and enable the protected route. Check both an authenticated and an unauthenticated request before using the cloud environment.

## Public release checks

Pull requests and pushes to main run the staging tests and six Journal Club benchmarks without external requests. SELECT2, DAPA-CKD, and TRISS check primary trial ranking using saved PubMed and Europe PMC records. Hypothermia, Burn Care, and Pelvic Fracture Care check the leading JTS guideline, exact quotes from saved PDF excerpts, page links, and title-page dates.

On main, passing checks deploy the GitHub Pages redirects using the configured Cloudflare Worker origin as `MEDCON_PORTAL_ORIGIN`. After Pages deploys, the workflow sends one short SELECT2 report request to the public Worker and checks for a Gemini response with the saved trial citation and a discussion. The workflow uses the Worker's existing Gemini credential. The Worker's normal model fallback applies. After a standalone Worker deployment, run the same check with:

```sh
MEDCON_PORTAL_ORIGIN=https://medcon-portal.mholtkamp.workers.dev node backend/smoke-live.mjs
```

For the full browser check, select **Run all four MedCon flows** in GitHub Actions and choose **Run workflow**. One signed-out browser generates a home answer, a fictional Neurology draft, a SELECT2 report, and a Burn Care report with a JTS PDF page link. The check runs only on demand and reports all four results in the same run. The portal applies its usual Gemini request limits.

To run the same browser check against local staging:

```sh
npm ci --prefix backend/qa
cd backend/qa
npx playwright install chromium
MEDCON_PORTAL_ORIGIN=http://127.0.0.1:4178 npm run smoke
```

The `vantage/` prototype has its own runtime and deployment instructions.
