# dsh-service-check-plugin

The DeepSeek Harness bundle half of [`dsh-service-check`](https://github.com/cndoin/dsh-service-check).
It adds four agent tools; it does not install the CLI.

## Install

```
github:cndoin/dsh-service-check#v0.15.6
```

That is the root package, which carries both the bundle and the `dsh-service-check` / `dsc`
commands. Install this package separately only if you want the tools without the CLI — both
register the same four tools, so installing both would double them up.

## Tools

| Tool | What it does |
| --- | --- |
| `dsh_plugin_check` | Validate a bundle: manifest, patch, locale, icon, and whether the Services it injects exist. |
| `dsh_service_lookup` | Look up Host Services and their method names in the catalog captured from a running Harness. |
| `dsh_inject_suggest` | Given a draft manifest, suggest the Services it probably uses and sketch the calls. |
| `dsh_catalog_status` | Report the catalog this bundle carries and whether the running Host matches it. |

The catalog is 109 Host Services captured from DSH 0.2.2-rc.5. A name that is absent is a warning
rather than an error, because your Host may be newer than the snapshot.

## License

MIT. See [LICENSE](LICENSE).
