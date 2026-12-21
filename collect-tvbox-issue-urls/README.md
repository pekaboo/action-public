# TVBox issue URL collector

`.github/workflows/collect-tvbox-issue-urls.yml` supports manual dispatch. After verifying the new workflow and stopping the old one, set the `ENABLE_COLLECT_TVBOX_SCHEDULE` repository variable to `true` to run daily at 03:37 UTC (11:37 China Standard Time). It collects HTTP(S) URLs from public issue titles, bodies, and comments in `jo32/tvbox-silicon`, including closed issues but excluding pull requests and their comments. It never visits the extracted URLs.

The first run reads all available issues and comments. Later runs use GitHub's `since` filter on both lists, with a five-minute overlap measured from the start of the last successful run. Existing and new URLs are deduplicated by their parsed URL (including hostname case, default ports, and an empty root path versus `/`). The shortest original spelling is kept, with lexicographic tie-breaking. Distinct protocols, non-equivalent paths, query strings, and fragments are retained. The result is sorted. URLs removed from upstream text are not removed from this historical collection. Embedded username/password links are excluded; query strings and fragments are retained, so any values already present in public links remain public. The list is not a verification of availability, safety, or authorization to use the linked content.

GitHub pull request URLs (including diff, patch, and API URLs) are excluded from both the existing list and new results. Ordinary GitHub issue and repository URLs are retained.

Common image and video file extensions, video manifests such as `.m3u8` and `.mpd`, and known GitHub media paths are filtered from both the existing list and new results. New inline Markdown image embeds are also skipped. This is URL-based filtering: media without a recognizable URL or Markdown image marker may remain. `.m3u`, `.json`, and `.txt` subscription URLs are not filtered merely because they contain media references.

The workflow requires the `PR_BOARD_TOKEN` secret with Contents write access to `wang-neo/pr-board` to push only `data/tvbox-silicon/issue-urls.json` and `data/tvbox-silicon/state.json` to `wang-neo/pr-board` in one commit. Since these files are outside `docs/`, they are not removed by PR Board Publish or deployed to GitHub Pages. A failed collection or push does not advance the remote checkpoint.

After the first successful publication, use the [public Raw JSON URL](https://raw.githubusercontent.com/wang-neo/pr-board/main/data/tvbox-silicon/issue-urls.json). Its schema is `{ "urls": [{ "url": "https://example.com/source.json", "name": "source.json" }] }`. Names are derived from the decoded filename when the path ends in a file extension, otherwise from the hostname. The collector reads the older string-array format for automatic migration without resetting the checkpoint. Consumers should read `item.url` instead of treating each item as a string.

Offline verification: `node --test scripts/tvbox-silicon/collect.test.mjs`.
