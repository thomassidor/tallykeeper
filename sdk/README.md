# eventkeeper-client

Sends events from an app or a server to [eventkeeper](../README.md). It's one file with no dependencies, works in Node 16+ and browsers, and never throws into your app.

```js
const { createClient } = require('eventkeeper-client');

const ek = createClient({
  endpoint: 'https://stats.example.com',   // where eventkeeper runs
  siteKey: 'ek_…',                         // from the site's settings page
  props: { app_version: '1.6.0' },         // added to every event
  onError: (err) => {},                    // optional: failed sends are dropped
});

ek.track('Device added', { driver: 'calendar' });
ek.track('Settings opened', null, { path: '/settings' });
await ek.flush();                          // before shutting down
```

- `track()` returns a promise that resolves to `true` when eventkeeper accepted the event, and `false` otherwise. It never rejects.
- `enabled: false` turns sending off, for example in development or when a user has opted out.
- Props are a flat object of at most 10 strings, numbers or booleans. Strings can be up to 100 characters. **Don't put personal data in names or props.**

**What eventkeeper sees.** eventkeeper counts unique users per day from the IP address and user agent of the request, hashed with a salt that is deleted daily ([PRIVACY.md](../PRIVACY.md)). Nothing identifying is stored. App events get no browser, OS or device buckets; send what you need, such as `app_version` or `platform`, as props.

**The site key.** The site key only lets someone send events for that site, so it's no worse than the public tracker. Still, don't publish it where you don't have to.
