# eventkeeper: notes for Claude

eventkeeper is analytics for Thomas's own websites (the sites sitekeeper hosts, such as thomassidor.com), built privacy- and GDPR-first, and meant to be open source. It is named like his other projects (sitekeeper, widgetkeeper, lightkeeper, panelkeeper): it keeps the events of his sites (page views, clicks, goals).

## Decided

- **Privacy and GDPR come first.** When a feature and privacy conflict, privacy wins, and the feature goes or changes.
- **Open source.** The repo is private for now. Keep secrets and private details (addresses, tokens, the internals of his other repos) out of it, so it can go public later without rewriting history.

## Not decided yet

Ask Thomas before settling any of these: what it collects, how it counts visitors without cookies or personal data (and so without a consent banner), the stack, where it runs (presumably on sitekeeper's server, as a dynamic site), the dashboard, and the licence.

## On the buildbox

This repo is cloned on Thomas's NAS build box at `/work/eventkeeper` and worked on through Claude Code's Remote Control there. The box gives it:

- **Setup**: an executable `.buildbox/setup.sh` runs after a clone; without one, a Node project gets `npm ci`/`npm install`.
- **A service**: an executable `.buildbox/serve.sh` is kept running in its own window, for trying the app on the home network. It must listen on `0.0.0.0` at a port in 4300-4399. eventkeeper uses **4322** (Feedback Desk has 4321), so it's at `http://<NAS>:4322`. Add `serve.sh` once there's a server to run.
- Commits are authored as Claude, and `gh` is logged in to push and open PRs.
