const API = 'https://api.polar.sh/v1/customer-portal/license-keys';
const RECHECK_MS = 7 * 24 * 60 * 60 * 1000;

/** Talks to Polar's public license endpoints and remembers the result in this browser. */
export function createLicense({ orgId, storage, fetch, now = Date.now }) {
  const call = (path, body) => fetch(`${API}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ organization_id: orgId, ...body })
  });
  const load = async () => (await storage.get('license')).license;

  return {
    /** Unlocks at once from the saved license. Goes online at most once a week. */
    async isPro() {
      const saved = await load();
      if (!saved) return false;
      if (now() - saved.checkedAt < RECHECK_MS) return true;
      try {
        const res = await call('validate', { key: saved.key, activation_id: saved.activationId });
        if (res.ok) {
          const { status } = await res.json();
          if (status === 'granted') {
            await storage.set({ license: { ...saved, checkedAt: now() } });
            return true;
          }
          await storage.remove('license');
          return false;
        }
        if (res.status === 404) {
          await storage.remove('license');
          return false;
        }
      } catch { /* offline */ }
      return true; // An outage should not lock out someone who paid.
    },

    async activate(rawKey) {
      const key = rawKey.trim();
      if (!key) throw new Error('Paste the license key from your receipt email.');
      let res;
      try {
        res = await call('activate', { key, label: 'Web' });
      } catch {
        throw new Error("Couldn't reach the license server. Check your connection and try again.");
      }
      if (res.status === 403) throw new Error("This key can't be used here. It's either on its maximum number of activations or no longer active.");
      if (res.status === 404 || res.status === 422) throw new Error("That key wasn't found. Copy the whole key from your receipt email.");
      if (!res.ok) throw new Error('The license server had a problem. Try again in a minute.');
      const { id } = await res.json();
      await storage.set({ license: { key, activationId: id, checkedAt: now() } });
    },

    /** Frees this browser's activation slot so the key can be used in another browser or device. */
    async deactivate() {
      const saved = await load();
      if (!saved) return;
      let res;
      try {
        res = await call('deactivate', { key: saved.key, activation_id: saved.activationId });
      } catch {
        throw new Error("Couldn't reach the license server. Check your connection and try again.");
      }
      if (!res.ok && res.status !== 404) throw new Error('The license server had a problem. Try again in a minute.');
      await storage.remove('license');
    }
  };
}
