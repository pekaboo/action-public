# TVBox issue URL collector

`.github/workflows/collect-tvbox-issue-urls.yml` supports manual dispatch. After verifying the new workflow and stopping the old one, set the `ENABLE_COLLECT_TVBOX_SCHEDULE` repository variable to `true` to run daily at 03:37 UTC (11:37 China Standard Time). It collects HTTP(S) URLs from public issue titles, bodies, and comments in `jo32/tvbox-silicon`, including closed issues but excluding pull requests and their comments. Before publication it checks the collected URLs for anonymous HTTP reachability.

## Defined sources

[`sources.json`](sources.json) lists public raw GitHub JSON files to read on every run, in addition to the incremental issue and comment scan. Each file must contain `{ "urls": [{ "url": "https://example.com/feed.json", "name": "My feed" }] }`. The default list points to a pinned `lmw.json` revision in `tushen6/Tomorrow`. Add trusted `https://raw.githubusercontent.com/` file URLs to the array to include more lists. The collector does not crawl repositories or follow redirects for list files.

Both inputs share the same exclusion, deduplication and reachability rules. A nonempty defined name overrides the automatically derived name for the same URL; the first defined name wins. Removing a URL from the configured lists removes it from future output unless it was also collected from issues or comments. If a configured list cannot be fetched or validated, the job leaves the previous publication and checkpoint unchanged.

The first run reads all available issues and comments. Later runs use GitHub's `since` filter on both lists, with a five-minute overlap measured from the start of the last successful run. Existing and new URLs are deduplicated by their parsed URL (including hostname case, default ports, and an empty root path versus `/`). The shortest original spelling is kept, with lexicographic tie-breaking. Distinct protocols, non-equivalent paths, query strings, and fragments are retained. The result is sorted. URLs removed from upstream text are not removed from this historical collection. Embedded username/password links are excluded; query strings and fragments are retained, so any values already present in public links remain public. Reachability is measured from the GitHub runner and does not verify TVBox compatibility, content safety, or authorization to use the linked content.

GitHub pull request URLs (including diff, patch, and API URLs) are excluded from both the existing list and new results. Ordinary GitHub issue and repository URLs are retained.

Common image and video file extensions, video manifests such as `.m3u8` and `.mpd`, and known GitHub media paths are filtered from both the existing list and new results. New inline Markdown image embeds are also skipped. This is URL-based filtering: media without a recognizable URL or Markdown image marker may remain. `.m3u`, `.json`, and `.txt` subscription URLs are not filtered merely because they contain media references.

Each run rechecks stored and newly collected URLs with up to eight concurrent probes, an eight-second total budget per URL and up to three redirects. It tries HEAD first and uses a one-byte Range GET when HEAD is rejected by some servers. Response bodies are not downloaded in full. Checks use only public HTTP(S) destinations on ports 80/443 and never send GitHub credentials. Only successful 2xx responses appear in the JSON. Network errors, timeouts, rate limits and server errors are kept in `state.json` for retry; if none pass and retries remain, the run preserves the previous publication and cursor. GitHub issue and comment retrieval still uses the incremental cursor.

The workflow uses `DIST_PUBLISH_TOKEN` (Contents write access to `pekaboo/action-public-dist`) to publish only `collect-tvbox-issue-urls/issue-urls.json` and `collect-tvbox-issue-urls/state.json` in one commit. A failed collection or push does not advance the remote checkpoint.

After the first successful publication, use the [public Raw JSON URL](https://raw.githubusercontent.com/pekaboo/action-public-dist/main/collect-tvbox-issue-urls/issue-urls.json). Its schema is `{ "urls": [{ "url": "https://example.com/source.json", "name": "source.json" }] }`. Names are derived from the decoded filename when the path ends in a file extension, otherwise from the hostname. The collector reads the older string-array format for automatic migration without resetting the checkpoint. Consumers should read `item.url` instead of treating each item as a string.

Offline verification: `node --test collect-tvbox-issue-urls/collect.test.mjs`.
