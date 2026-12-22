# The dashboard

![A site's dashboard: unique visitors, visits, page views, bounce rate, visit duration and custom events for the last 30 days, a chart of visitors and page views, and the top pages](../website/img/dashboard.webp)

## The start page

The start page shows every site at a glance for today, the last 7 days or the last 30 days: the totals, then one card per site (busiest first) with its visitors, a line of visitors over the period, page views, bounce rate, goal completions, top page and top referrer. Adding a site there opens its settings, with what to put on the site. They say when the first visit is counted, and *Check my site* looks at the site's home page and says what is missing.

Above the cards, *Worth a look* lists what stands out:

- **Spike:** a day with at least 20 visitors and 3 times the period's median day, with the referrer that sent the most.
- **New referrer:** one that sent at least 5 visitors in the period and none in the 30 days before.
- **Not found:** a path that showed the not-found page (`data-404`) at least 3 times.
- **Quiet:** a site with no events for 2 days, or none yet.

These can also be sent to a webhook as they happen: see [alerts](configuration.md#alerts).

## A site's page

**Periods.** Today, the last 7, 30 or 90 days, the last 12 months, or a custom range. Each number is compared with the period of the same length before it.

**Visitors.** Unique visitors are counted per day. Someone who comes back on another day counts again, because the visitor hash changes daily ([why](../PRIVACY.md#counting-unique-visitors-without-cookies)).

**Visits.** A visit ends after 30 minutes without activity, and counts in the period it started in.
- A **bounce** is a visit with one page view and nothing else.
- **Visit duration** runs from the first event to the last, so it leaves out the time on the last page.
- **Engaged time** is the time pages were shown and in use (with input in the last 30 seconds), last page included.

**Pages** lists the top pages with their average engaged time and scroll depth, and the pages where visits start and end.

**Filters.** Click any page, referrer, country, device, browser, OS or campaign to filter the whole page by it. Filters stack, and each one can be removed from the chips above the numbers. A referrer or UTM filter selects whole visits, because a visit keeps its landing page's source on every event.

**Live.** The count next to a site's name is the visitors with an event in the last 5 minutes. It refreshes every 30 seconds.

**Export.** *Export CSV* downloads what's on screen, for the same period and filters, with up to 1,000 rows per list. It holds counts only.

## Goals

A goal is a custom event name or a page path, where `*` is a wildcard (`/blog/*`). Add them in a site's settings. The dashboard shows how many visitors reached each goal, and what share of all visitors that is.

## Funnels

A funnel is 2 to 8 steps, one per line in a site's settings: a page path (`/pricing`, `/blog/*`) or a custom event name (`Signup`).

The dashboard shows how many visitors took the steps in that order within one visit (other pages in between are fine), and how many dropped off at each step. A visitor counts once, at the furthest step any of their visits reached. Filters apply to funnels, except a page filter.

## Annotations

Annotations are short notes on a site's chart, such as "Deployed v1.2" or "Posted on HN". Each shows as a dashed line with a marker. Add them in a site's settings, or from a script with an *annotate* token, for example on every deploy:

```sh
curl -H "Authorization: Bearer tkt_…" \
  -d '{"site": "example.com", "text": "Deployed v1.2"}' \
  https://stats.example.com/api/v1/annotations
```

`ts` sets when it happened, as milliseconds since 1970 or an ISO 8601 time. The default is now. An annotate token can do nothing else.

## Share links

A share link shows one site's dashboard to anyone who has it, without a login: for a client, a colleague or a public stats page. It has the same periods and filters but is read-only, with no settings, no CSV export and no live count. Make one in a site's settings. The link is shown once, because only a hash of it is stored; revoke it there to stop it working. Shared pages ask search engines not to index them.

## Live feeds

A live feed is a secret URL that answers how many visitors are on your sites now, for a widget, a status board or a smart-home tile such as Homey. Make one for a single site in that site's settings, or one for all sites under *Settings*. Like a share link it is shown once and can be revoked where it was made.

```
GET /live/tkl_…   (one site)
{ "site": "example.com", "visitors": 3, "window": 300, "at": "2026-12-15T12:00:00.000Z" }

GET /live/tkl_…   (all sites)
{ "visitors": 5, "sites": { "example.com": 3, "blog.example": 2 }, "window": 300, "at": "2026-12-15T12:00:00.000Z" }
```

`visitors` counts those with an event in the last `window` seconds. The URL is the only key, so it tells nothing but domains and counts. It answers any origin, so a web page can fetch it, and it is rate-limited per IP address.

## Speed

Long periods read daily rollups: each finished UTC day's totals and lists, counted once. They're exact, because a visitor hash lasts only one UTC day. A background job builds them, a month per site at a time. Filtered views read the events directly.
