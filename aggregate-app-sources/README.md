# App source aggregation

`.github/workflows/aggregate-app-sources.yml` searches public GitHub code for app-source JSON, filters locked applications, checks downloads and commits `data/app-source/merged-source.json` to `wang-neo/katana-task` on `main`. Applications are ordered by `versionDate`, newest first.

## Setup and use

1. Set the `APP_SOURCE_TOKEN` secret to a credential supporting authenticated public GitHub code search. Set the separate `APP_SOURCE_PUBLISH_TOKEN` secret to a credential with Contents write access to `wang-neo/katana-task`. Branch rules must permit the publisher's commit.
2. Run **Actions → Aggregate App Sources → Run workflow** on the default branch. The job publishes only `data/app-source/merged-source.json` to the original repository. Reports are not uploaded to this public repository.
3. After verifying the new workflow and stopping the old one, set the `ENABLE_AGGREGATE_APP_SOURCES_SCHEDULE` repository variable to `true` to run daily at 03:23 UTC (11:23 China Standard Time).

The original subscription URL is unchanged and still requires access to the private `wang-neo/katana-task` repository:

```text
https://raw.githubusercontent.com/wang-neo/katana-task/main/data/app-source/merged-source.json
```

## Rules and limits

- Queries are the two `QUERIES` constants in `aggregate.mjs`. Each searches the first 100 matches; GitHub indexing and search limits mean this is a bounded sample, not exhaustive discovery. Search totals and incomplete flags are included in the report. Only public repository blobs are read; the current repository is excluded to prevent self-ingestion.
- A source must be a JSON object containing a string `name` and an `apps` array. Sources do not need to match the example's app names or branding.
- `lock: "1"`, `lock: 1` and `lock: true` are removed **before** downloading checks. Missing locks and other values are allowed. Original app fields are retained.
- Apps need a nonempty string name and a valid HTTP(S) `downloadURL`. Empty and malformed URLs are discarded. No unlock/payment endpoints are called and no locked content is unlocked.
- Identical normalized download URLs (without fragments) are deduplicated first. Applications are then grouped by nonempty trimmed `bundleIdentifier`, falling back to the trimmed `name` when no bundle identifier exists. Each group keeps only the entry with the newest valid `versionDate`, even across different download URLs/versions. Different bundle identifiers remain separate, even with the same name; entries without identifiers use a separate name group. Dates are compared as absolute instants; missing/invalid dates sort last. Equal-date duplicates keep the first encountered entry; final ordering ties sort by URL. Deduplication happens before reachability checks, so an unreachable newest version does not fall back to an older version.
- Download verification follows up to five redirects, tries HEAD first, and falls back to a streaming GET with `Range: bytes=0-0` for HTTP 403/405/501. Response bodies are closed without downloading the full package. Only HTTP 200/206 with non-HTML content types qualify. An HTTP 200 cloud-drive landing page is not a validated download; non-HTML error bodies can still produce false positives. This is HTTP reachability, not package integrity, installability, safety, or licensing verification.
- Requests time out after 12 seconds per hop; JSON/blob responses are capped at 5 MiB. Up to six downloads are checked concurrently and at most 3000 unique downloads are allowed per run. Private/local IP destinations and nonstandard ports are blocked, including DNS results and redirects. Tokens are sent only to `api.github.com`, never to download destinations.
- GitHub API/auth/rate-limit failures fail the run, rather than publishing a silently incomplete search. Invalid source documents and failed downloads are recorded and skipped. If no apps pass, publication fails and the previous subscription is preserved. Otherwise the subscription is a fresh snapshot: previously reachable apps that fail this run are removed.
- No external files are executed. Only collect and use software you are authorized to access/distribute; public hosting does not imply permission.

## Local verification

```sh
node --test scripts/app-source/aggregate.test.mjs
# Live run (uses your token and makes external HTTP requests):
GH_PAT=... GITHUB_REPOSITORY=owner/repo SOURCE_BRANCH=main node scripts/app-source/aggregate.mjs
```
