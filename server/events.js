// Simple Server-Sent Events hub scoped by company_id
const clients = new Map(); // companyId -> Set<res>

export function addSseClient(companyId, res) {
  const key = Number(companyId);
  if (!clients.has(key)) clients.set(key, new Set());
  clients.get(key).add(res);
  res.on('close', () => {
    const set = clients.get(key);
    if (set) {
      set.delete(res);
      if (set.size === 0) clients.delete(key);
    }
  });
}

export function emitEvent(companyId, eventName, payload) {
  const key = Number(companyId);
  const set = clients.get(key);
  if (!set || set.size === 0) return;
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    try {
      res.write(data);
    } catch {
      set.delete(res);
    }
  }
}
