# Public GitHub Actions

| Workflow | Schedule (Asia/Shanghai) | Purpose |
| --- | --- | --- |
| [Aggregate App Sources](aggregate-app-sources/README.md) | 11:23 daily | Collect and publish an app-source subscription |
| [Collect TVBox Issue URLs](collect-tvbox-issue-urls/README.md) | 11:37 daily | Collect, filter, and deduplicate links from public TVBox issues |

Each task owns its scripts, tests, and setup notes. GitHub discovers workflow entry points in `.github/workflows/`.

Both jobs can be dispatched manually on the default branch. Their scheduled jobs remain gated by repository variables during migration; enable each schedule only after verifying its replacement and stopping the original job. Both jobs publish to [pekaboo/action-public-dist](https://github.com/pekaboo/action-public-dist), in separate task directories. Set `DIST_PUBLISH_TOKEN` in this repository to a credential scoped to the distribution repository with Contents write access. Both workflows use that same secret; App Sources also uses it to search public GitHub code. Do not reuse a token with access to unrelated repositories.
