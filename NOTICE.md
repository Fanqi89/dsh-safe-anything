# Third-party notices

## safe-anything (upstream scanner)

- Project: **safe-anything**
- Repository: <https://github.com/erkamyaman/safe-anything>
- Author: **Erkam Yaman** (<https://github.com/erkamyaman>)
- License: MIT — `Copyright (c) 2026 Erkam Yaman (erkamyaman)`
- Version this plugin is built and verified against: **1.2.1** (`package.json` → `safeVersion`)
- What this plugin does with it: it does **not** vendor, fork or patch the upstream source. It
  downloads the official release binary for the current platform from the project's GitHub
  releases, verifies the release `SHA256SUMS` entry, installs it under
  `<DSH_HOME>/plugins-data/dsh-safe-anything/bin/<version>/`, and runs the official
  `safe-anything mcp` stdio server. The upstream binary keeps its own MIT license.

The upstream MIT license text:

```text
MIT License

Copyright (c) 2026 Erkam Yaman (erkamyaman)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## DeepSeek Harness

This plugin runs inside **DeepSeek Harness** and uses its plugin, tool, slot and web-server
interfaces. DeepSeek Harness is not bundled here.

## Notes

- `safe-anything` is a third-party project. This repository is an unofficial integration; report
  scanner bugs upstream and integration bugs here.
- The scanner's rules, reports, wording and findings belong to the upstream project.
