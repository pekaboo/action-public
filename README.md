# Public GitHub Actions

| Workflow | Schedule (Asia/Shanghai) | Purpose |
| --- | --- | --- |
| [Aggregate App Sources](aggregate-app-sources/README.md) | 11:23 daily | Collect and publish an app-source subscription |
| [Collect TVBox Issue URLs](collect-tvbox-issue-urls/README.md) | 11:37 daily | Collect, filter, and deduplicate links from public TVBox issues |

Each task owns its scripts, tests, and setup notes. GitHub discovers workflow entry points in `.github/workflows/`.

`site/` is the GitHub Pages directory for [the distribution repository](https://pages.wangyitu.tech/action-public-dist/): a static page in the style of [propagon.github.io](https://propagon.github.io/) that renders the published JSON. Both workflows copy it into the distribution repository alongside their data files.

## Setup and first run

1. As `pekaboo`, create a fine-grained GitHub personal access token. Select only `action-public-dist` and grant **Contents: Read and write**.
2. In [this repository's Actions secrets](https://github.com/pekaboo/action-public/settings/secrets/actions), add the token as `DIST_PUBLISH_TOKEN`. Both workflows use this one secret. App Sources also uses it for public code search; no `APP_SOURCE_TOKEN` is needed. The runner does not inherit local `gh` credentials.
3. On the Actions tab, run each workflow manually on `main`. Verify both outputs in [pekaboo/action-public-dist](https://github.com/pekaboo/action-public-dist): [App Sources JSON](https://raw.githubusercontent.com/pekaboo/action-public-dist/main/aggregate-app-sources/merged-source.json) and [TVBox URLs JSON](https://raw.githubusercontent.com/pekaboo/action-public-dist/main/collect-tvbox-issue-urls/issue-urls.json).
4. After verifying the outputs, set `ENABLE_AGGREGATE_APP_SOURCES_SCHEDULE` and `ENABLE_COLLECT_TVBOX_SCHEDULE` to `true` under **Actions → Variables** to enable the respective schedules. Unset each variable or set it to `false` to skip scheduled execution without disabling manual runs.

If a run fails with `Input required and not supplied: token` or reports that `DIST_PUBLISH_TOKEN` is required, check that the secret is set in `action-public`, not in `action-public-dist`.
