# tallykeeper

Sends events from an app or a server to [tallykeeper](https://github.com/thomassidor/tallykeeper), self-hosted web analytics that puts privacy first. It's one file with no dependencies, works in Node 16+ and browsers, and never throws into your app.

It isn't on npm yet. Copy [`tallykeeper-client.js`](tallykeeper-client.js) into your project, and [`index.d.ts`](index.d.ts) next to it as `tallykeeper-client.d.ts` for the types.

```js
const { createClient } = require('./tallykeeper-client');   // or: import { createClient } from './tallykeeper-client.js'

const tk = createClient({
  endpoint: 'https://stats.example.com',   // where tallykeeper runs
  siteKey: 'tk_…',                         // from the site's settings page
  props: { app_version: '1.6.0' },         // added to every event
  onError: (err) => {},                    // optional: failed sends are dropped
});

tk.track('Device added', { driver: 'calendar' });
tk.track('Settings opened', null, { path: '/settings' });
await tk.flush();                          // before shutting down
```

- `track()` returns a promise that resolves to `true` when tallykeeper accepted the event, and `false` otherwise. It never rejects.
- `enabled: false` turns sending off, for example in development or when a user has opted out.
- Props are a flat object of at most 10 strings, numbers or booleans. Strings can be up to 100 characters. **Don't put personal data in names or props.**

**What tallykeeper sees.** tallykeeper counts unique users per day from the IP address and user agent of the request, hashed with a salt that is deleted daily ([PRIVACY.md](https://github.com/thomassidor/tallykeeper/blob/main/PRIVACY.md)). Nothing identifying is stored. App events get no browser, OS or device buckets; send what you need, such as `app_version` or `platform`, as props.

**The site key.** The site key only lets someone send events for that site, so it's no worse than the public tracker. Still, don't publish it where you don't have to.
