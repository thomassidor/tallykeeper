// Types for tallykeeper's app client (tallykeeper-client.js).

/** At most 10 props; strings up to 100 characters. Never personal data. */
export type Props = Record<string, string | number | boolean>;

export interface ClientOptions {
  /** Where tallykeeper runs, such as https://stats.example.com. */
  endpoint: string;
  /** The site's key, from its settings page (tk_…). */
  siteKey: string;
  /** Props added to every event, such as { app_version: '1.6.0' }. */
  props?: Props;
  /** false turns sending off, for example in development or after an opt-out. */
  enabled?: boolean;
  /** How long one send may take. Default 5000. */
  timeoutMs?: number;
  /** Called with each failed send; failed sends are dropped. */
  onError?: (err: Error) => void;
}

export interface TrackOptions {
  /** The path the event happened on, such as /settings. */
  path?: string;
}

export interface Client {
  /** Resolves to true when tallykeeper accepted the event, false otherwise. Never rejects. */
  track(name: string, props?: Props | null, options?: TrackOptions): Promise<boolean>;
  /** Waits for events still being sent, for example before shutting down. */
  flush(): Promise<void>;
  /** Whether events are sent: false when turned off or missing an endpoint or key. */
  readonly enabled: boolean;
}

export function createClient(options: ClientOptions): Client;
