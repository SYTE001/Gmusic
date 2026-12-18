# Isolated review page

Open index.html directly. The screenshots are native preview captures with generated silent audio and the existing brand asset. No remote assets, scripts, PWA registration, redirects, analytics or library access. Nothing here is part of the Vite build. Do not point the production deployment at this directory.

On 19 December 2026 the repository homepage returned HTTP 200. GitHub listed v1.2.0 as a draft, with no published release. The release index and stable source tag are linked. Keep download buttons absent until public assets and trusted SHA256SUMS are independently verified. Replace branch document links with immutable public links before launch.

## Separate owner-approved cutover

Keep the existing web player and backup/relink UI at the original HTTPS origin. The production rewrite in vercel.json routes most requests to index.html. The current root service worker handles navigation network-first and saves the response at the root cache key. A blanket replacement could strand installed users offline. An alternate subdomain cannot read the old origin's IndexedDB.

Before moving any route, test a versioned worker and legacy fallback on an isolated staging origin seeded with a synthetic old library. Preserve a same-origin legacy player entry and manifest start route. Keep landing navigation separate from the cached player shell. Test an old installed PWA online and offline, multiple tabs, worker activation, export, relinking, browser-only managed copies, cloud-only accounts, mobile, deep links and 404s. No database clearing or deletion of user media. Verify the previous deployment and worker can be restored before cutover. There is no production cutover in this branch.
