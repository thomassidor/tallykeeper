# Tracking a site

A site's settings show both parts below filled in, with its own address and key. *Check my site* there says what is missing.

## Forward `/_tk/` to tallykeeper

The tracker is served from the site's own origin and sends events back to it, so it needs no third-party domain and fits a strict `script-src 'self'` CSP. Forward `/_tk/*` on the site to the dashboard's address. With Caddy:

```caddy
handle /_tk/* {
	log_skip
	reverse_proxy https://stats.example.com {
		header_up Host {upstream_hostport}
		header_up X-Site-Key tk_…
		header_up X-Tk-Visitor {client_ip}
	}
}
```

With nginx:

```nginx
location /_tk/ {
	access_log off;
	proxy_pass https://stats.example.com;
	proxy_ssl_server_name on;
	proxy_set_header X-Site-Key tk_…;
	proxy_set_header X-Tk-Visitor $remote_addr;
}
```

- **`X-Tk-Visitor`** is the visitor's address. Without it every visitor would seem to come from the site's web server, and count as one. It is used for an instant and thrown away, as always ([why](../PRIVACY.md#counting-unique-visitors-without-cookies)).
- **`X-Site-Key`** is the site's key, from its settings. tallykeeper believes `X-Tk-Visitor` only with one. The key of one site will do for all sites on the same web server.
- **`log_skip`** and **`access_log off`** keep the visitors' IP addresses out of the web server's log (see [PRIVACY.md](../PRIVACY.md#the-reverse-proxys-logs)).
- **In Caddy, `try_files` runs before `handle`.** If the site has it, put it and its `file_server` inside a `handle { … }` of their own, or they answer `/_tk/` first.

If the site and tallykeeper run on the same machine, the web server can also forward straight to its port. `X-Forwarded-For` then carries the visitor's address, and no key is needed. Caddy sends that header by itself:

```caddy
handle /_tk/* {
	log_skip
	reverse_proxy 127.0.0.1:4380
}
```

The port is wherever tallykeeper listens; `4380` matches [compose.example.yaml](../compose.example.yaml).

**If the site's host can't forward,** load the tracker straight from the dashboard's address:

```html
<script defer src="https://stats.example.com/_tk/script.js" data-outbound data-downloads></script>
```

A Content-Security-Policy on the site then has to allow that address under `script-src` and `connect-src`, and ad blockers are more likely to stop it.

## Add the snippet

Put this on every page:

```html
<script defer src="/_tk/script.js" data-outbound data-downloads></script>
```

It sends a page view on load and on every client-side navigation, and the time in use and scroll depth when the page is hidden or left. A page that the browser loads ahead counts once it is shown, and one it kept in memory counts again when the visitor goes back to it. Every attribute is optional:

| Attribute | What it does |
|---|---|
| `data-outbound` | Tracks clicks on links to other sites. |
| `data-downloads` | Tracks clicks on file links (pdf, zip, dmg, docx, mp4 and other common types). Give a list to choose the types: `data-downloads="pdf,epub"`. |
| `data-404` | For the site's not-found page: sends a `404` event with the path instead of a page view, so broken links show up as events and not among the pages. |
| `data-domain="example.com"` | The site's domain. By default it's the page's host name without `www.`. |
| `data-api="https://…/_tk/e"` | Sends events somewhere other than next to the script. The page must then be on the site's domain or a subdomain of it. |
| `data-respect-gpc` | Sends nothing for visitors whose browser signals [Global Privacy Control](https://globalprivacycontrol.org/) or Do Not Track. tallykeeper never stores anything that identifies a person, so this is only for sites that want to be strictly cautious. |
| `data-debug` | Logs each event to the console. Without it, nothing is sent from `localhost`. |

Links are stored without their query strings. The page URL leaves the browser without its query string too, apart from the `utm_source`, `utm_medium` and `utm_campaign` tags.

## Custom events

With an HTML attribute, which needs no JavaScript of your own:

```html
<button data-tk-event="Signup" data-tk-prop-plan="pro">Sign up</button>
```

Or from JavaScript:

```js
tallykeeper('Signup', { plan: 'pro' });
```

Properties are a flat object of at most 10 strings, numbers or booleans, each up to 100 characters. `engagement` is reserved and can't be used as an event name.

**Don't put personal data in events.** As a safety net, the server replaces email addresses, tokens, IDs and long numbers with placeholders such as `:email`, and drops the value of properties named like `email` or `phone` ([details](../PRIVACY.md#personal-data-sent-by-mistake)).

A single-page app can report a missing page itself: `tallykeeper('404', { path: location.pathname })`.

## Path rules

In a site's settings, a path rule does one of two things for matching paths:

- **Don't track:** the server drops their events and stores nothing, for example `/admin/*` (which includes `/admin/` itself).
- **Count as one page:** each is stored as the pattern, for example `/u/*` for profile pages.

`*` matches anything, slashes included. Paths are stored without a trailing slash, so `/blog/` and `/blog` are one page.

## Apps and servers

Apps send events to `POST /api/v1/event` with the site's key. See [the API](api.md#send-events-from-an-app-or-server) and the [app client](../sdk/README.md).
