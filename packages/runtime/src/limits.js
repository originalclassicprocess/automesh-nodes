// Only connection setup is signaling traffic; chat/files use DataChannels.
// The buckets retain no account or IP metadata.
export function tokenBucket(rate, burst, now = Date.now) {
  if (!(rate > 0 && burst > 0)) throw new Error('invalid_rate_limit');
  let tokens = burst;
  let updated = now();
  return (cost = 1) => {
    const time = now();
    tokens = Math.min(burst, tokens + Math.max(0, time - updated) * rate / 1000);
    updated = time;
    if (cost > tokens) return false;
    tokens -= cost;
    return true;
  };
}

// Bounded source bookkeeping. Sources come from the underlying socket, never
// forwarding headers; reverse proxies should also enforce limits at ingress.
export function sourceTokenBucket(rate, burst, now = Date.now, maxSources = 1024) {
  const sources = new Map();
  return (source, cost = 1) => {
    let bucket = sources.get(source);
    if (!bucket) {
      if (sources.size >= maxSources) sources.delete(sources.keys().next().value);
      bucket = tokenBucket(rate, burst, now);
    }
    sources.delete(source); sources.set(source, bucket);
    return bucket(cost);
  };
}
