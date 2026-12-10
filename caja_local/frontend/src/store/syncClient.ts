import { useSettings } from './useSettings';
import { db, type SyncQueueItem } from './database';

export function normalizeServerHostPort(rawIp: string): string {
  let ip = (rawIp || '').trim();
  if (!ip) return '127.0.0.1:3008';
  ip = ip.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!ip.includes(':')) ip = `${ip}:3008`;
  return ip;
}

export function getSyncServerBaseUrl(): string {
  const { rolCaja, servidorIp } = useSettings.getState();
  if (rolCaja === 'PRINCIPAL') {
    return 'http://127.0.0.1:3008';
  }
  let ip = (servidorIp || '').trim();
  if (!ip) return 'http://127.0.0.1:3008';
  if (ip.endsWith('/')) ip = ip.slice(0, -1);
  if (!ip.includes(':')) ip = `${ip}:3008`;
  return ip.startsWith('http') ? ip : `http://${ip}`;
}

export interface DiscoveredMasterResult {
  found: boolean;
  ip?: string;
  hostPort?: string;
  hostname?: string;
  productsCount?: number;
  ticketsCount?: number;
  method?: string;
  message?: string;
}

export async function probeSyncEndpoint(baseUrl: string, timeoutMs = 1100): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const clean = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
    const url = clean.startsWith('http') ? clean : `http://${clean}`;
    const res = await fetch(`${url}/api/ping`, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && data.status === 'ONLINE') return data;
    return null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

export async function getOwnLocalNetworkInfo(): Promise<{ selfIps: Set<string>; prefixes: Set<string> }> {
  const selfIps = new Set<string>(['127.0.0.1', 'localhost']);
  const prefixes = new Set<string>();

  const addIp = (ip: string) => {
    if (!ip || ip.startsWith('127.') || ip.startsWith('169.254.')) return;
    selfIps.add(ip);
    const parts = ip.split('.');
    if (parts.length === 4) {
      prefixes.add(`${parts[0]}.${parts[1]}.${parts[2]}.`);
    }
  };

  // 1. Vía Node/Electron os.networkInterfaces() si está disponible
  try {
    const req = (window as any).require;
    if (req) {
      const osMod = req('os');
      const nets = osMod.networkInterfaces();
      for (const dev of Object.keys(nets)) {
        for (const net of nets[dev] || []) {
          if (net && (net.family === 'IPv4' || net.family === 4) && !net.internal) {
            addIp(net.address);
          }
        }
      }
    }
  } catch {}

  // 2. Vía servidor local :3008 propio (funciona tanto en Electron como en navegador web)
  try {
    const localPing = await probeSyncEndpoint('http://127.0.0.1:3008', 650);
    if (localPing && Array.isArray(localPing.ips)) {
      localPing.ips.forEach((ip: string) => addIp(ip));
    }
  } catch {}

  return { selfIps, prefixes };
}

export function isPingFromSelf(pingData: any, selfIps: Set<string>, checkedHostPort?: string): boolean {
  if (!pingData) return false;
  const hostOnly = checkedHostPort ? normalizeServerHostPort(checkedHostPort).split(':')[0].toLowerCase() : '';
  if (hostOnly === '127.0.0.1' || hostOnly === 'localhost' || (hostOnly && selfIps.has(hostOnly))) {
    return true;
  }
  if (Array.isArray(pingData.ips)) {
    return pingData.ips.some((ip: string) => selfIps.has(ip));
  }
  return false;
}

function buildSpiralHostOrder(lastOctetHint: number, selfIps: Set<string>, prefix: string): string[] {
  const orderedOctets: number[] = [];
  const visited = new Set<number>();
  const pushOctet = (n: number) => {
    if (n >= 1 && n <= 254 && !visited.has(n)) {
      visited.add(n);
      const ip = `${prefix}${n}`;
      if (!selfIps.has(ip)) orderedOctets.push(n);
    }
  };

  if (lastOctetHint >= 1 && lastOctetHint <= 254) {
    for (let d = 0; d <= 30; d++) {
      pushOctet(lastOctetHint + d);
      pushOctet(lastOctetHint - d);
    }
  }
  for (let i = 2; i <= 120; i++) pushOctet(i);
  for (let i = 121; i <= 254; i++) pushOctet(i);
  pushOctet(1);

  return orderedOctets.map(o => `${prefix}${o}`);
}

let activeDiscoveryPromise: Promise<DiscoveredMasterResult> | null = null;

/**
 * Descubre automáticamente la Caja 1 Principal en la red local combinando:
 * 1) Faro UDP :3009 + DNS + Barrido TCP nativo en Node.js (vía http://127.0.0.1:3008/api/discover-master, < 0.3s, sin límites de Chromium)
 * 2) Resolución por nombre mDNS/NetBIOS fijo (nexuspos.local / Caja-servidor / hostname guardado)
 * 3) Escaneo en espiral con concurrencia controlada (12 conexiones) para no saturar sockets del navegador
 */
export async function autoDiscoverMasterServer(saveIfFound = true): Promise<DiscoveredMasterResult> {
  if (activeDiscoveryPromise) return activeDiscoveryPromise;

  activeDiscoveryPromise = (async (): Promise<DiscoveredMasterResult> => {
    try {
      const { servidorIp } = useSettings.getState();
      const savedHostname = localStorage.getItem('nexus_servidorHostname') || '';

      const applyFound = (res: DiscoveredMasterResult): DiscoveredMasterResult => {
        if (res.found && res.hostPort && saveIfFound) {
          useSettings.getState().setSettings({ servidorIp: res.hostPort });
          localStorage.setItem('nexus_server_url', `http://${res.hostPort}`);
          if (res.hostname) localStorage.setItem('nexus_servidorHostname', res.hostname);
        }
        return res;
      };

      // CAPA 1: Motor nativo Node.js local (:3008/api/discover-master -> UDP Broadcast :3009 + DNS + Raw TCP Sweep)
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 4500);
        const q = `hintHost=${encodeURIComponent(savedHostname)}&hintIp=${encodeURIComponent(servidorIp || '')}`;
        const localRes = await fetch(`http://127.0.0.1:3008/api/discover-master?${q}`, {
          signal: ctrl.signal,
          cache: 'no-store'
        });
        clearTimeout(t);
        if (localRes.ok) {
          const d = await localRes.json().catch(() => null);
          if (d && d.found && d.hostPort) {
            console.log(`⚡ [AUTO-DISCOVERY NATIVO] Caja 1 localizada vía ${d.method || 'NODE'} -> ${d.hostPort}`);
            return applyFound({
              found: true,
              ip: d.ip,
              hostPort: d.hostPort,
              hostname: d.hostname,
              productsCount: Number(d.productsCount) || 0,
              ticketsCount: Number(d.ticketsCount) || 0,
              method: d.method || 'NODE_NATIVE'
            });
          }
        }
      } catch {}

      const { selfIps, prefixes } = await getOwnLocalNetworkInfo();

      const prevHost = normalizeServerHostPort(servidorIp || '').split(':')[0];
      const prevParts = prevHost.split('.');
      let lastOctetHint = 38;
      if (prevParts.length === 4 && prevParts.every(p => /^\d+$/.test(p))) {
        prefixes.add(`${prevParts[0]}.${prevParts[1]}.${prevParts[2]}.`);
        lastOctetHint = parseInt(prevParts[3], 10) || 38;
      }

      if (prefixes.size === 0) {
        prefixes.add('192.168.100.');
        prefixes.add('192.168.1.');
        prefixes.add('192.168.0.');
        prefixes.add('10.0.0.');
      }

      // CAPA 2: Resolución instantánea por nombre mDNS / NetBIOS de Windows
      const hostCandidates = Array.from(
        new Set([
          'nexuspos.local',
          savedHostname,
          savedHostname && !savedHostname.endsWith('.local') ? `${savedHostname}.local` : '',
          'Caja-servidor',
          'Caja-servidor.local'
        ].filter(Boolean))
      );

      for (const h of hostCandidates) {
        const ping = await probeSyncEndpoint(`http://${h}:3008`, 1200);
        if (ping && !isPingFromSelf(ping, selfIps, h)) {
          const prods = Number(ping.productsCount) || 0;
          const tks = Number(ping.ticketsCount) || 0;
          if (prods > 0 || tks > 0 || ping.hasMasterData) {
            const resolvedIp = (Array.isArray(ping.ips) && ping.ips[0]) ? ping.ips[0] : h;
            const hostPort = `${resolvedIp}:3008`;
            console.log(`🔄 [AUTO-DISCOVERY HOST] Caja 1 localizada por nombre (${h}) -> ${hostPort}`);
            return applyFound({
              found: true,
              ip: resolvedIp,
              hostPort,
              hostname: ping.hostname || h,
              productsCount: prods,
              ticketsCount: tks,
              method: 'HOSTNAME'
            });
          }
        }
      }

      // CAPA 3: Escaneo HTTP en espiral con concurrencia controlada de 12 sockets (evita bloqueo de cola en Chromium)
      const candidates: Array<{ ip: string; ping: any }> = [];
      for (const prefix of Array.from(prefixes)) {
        const ipsToScan = buildSpiralHostOrder(lastOctetHint, selfIps, prefix);
        const BATCH_SIZE = 12;

        for (let idx = 0; idx < ipsToScan.length; idx += BATCH_SIZE) {
          const batch = ipsToScan.slice(idx, idx + BATCH_SIZE);
          const results = await Promise.all(
            batch.map(async (ip) => {
              const ping = await probeSyncEndpoint(`http://${ip}:3008`, 1100);
              return ping ? { ip, ping } : null;
            })
          );
          for (const r of results) {
            if (r && !isPingFromSelf(r.ping, selfIps, r.ip)) {
              candidates.push(r);
            }
          }
          if (candidates.some(c => (Number(c.ping.productsCount) || 0) > 0 || c.ping.hasMasterData)) {
            break;
          }
        }
        if (candidates.some(c => (Number(c.ping.productsCount) || 0) > 0 || c.ping.hasMasterData)) {
          break;
        }
      }

      const withData = candidates.filter(
        c => (Number(c.ping.productsCount) || 0) > 0 || (Number(c.ping.ticketsCount) || 0) > 0 || c.ping.hasMasterData
      );
      if (withData.length === 0) {
        return { found: false, message: 'No se encontró ninguna Caja 1 activa en puerto :3008 dentro de la red local.' };
      }

      withData.sort((a, b) => (Number(b.ping.productsCount) || 0) - (Number(a.ping.productsCount) || 0));
      const best = withData[0];
      const hostPort = `${best.ip}:3008`;

      return applyFound({
        found: true,
        ip: best.ip,
        hostPort,
        hostname: best.ping.hostname,
        productsCount: Number(best.ping.productsCount) || 0,
        ticketsCount: Number(best.ping.ticketsCount) || 0,
        method: 'HTTP_SPIRAL'
      });
    } catch (err: any) {
      return { found: false, message: err?.message || 'Error buscando Caja 1 en la red' };
    } finally {
      activeDiscoveryPromise = null;
    }
  })();

  return activeDiscoveryPromise;
}

// ============================================================================
// COLA OFFLINE UNIVERSAL PERSISTENTE (VENTAS, MERMAS, ENTRADAS, DEVOLUCIONES, AUDITORÍAS, CATÁLOGO)
// ============================================================================

async function postJsonToMaster(endpoint: string, payload: any, timeoutMs = 7000): Promise<boolean> {
  try {
    const baseUrl = getSyncServerBaseUrl();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function dispatchOrQueueOperation(
  type: SyncQueueItem['type'],
  endpoint: string,
  payload: any,
  timeoutMs = 7000
): Promise<boolean> {
  const { rolCaja } = useSettings.getState();
  const eventUid = String(payload.eventUid || payload.syncUid || payload.id || crypto.randomUUID());
  const enriched = { ...payload, eventUid };

  // En Caja 1 Principal el envío es local a 127.0.0.1:3008 para emitir el evento en tiempo real a satélites/celulares
  if (rolCaja === 'PRINCIPAL') {
    return await postJsonToMaster(endpoint, enriched, timeoutMs);
  }

  // En Cajas 2 a 10 (Satélites): intentar envío directo; si falla por apagón/Wi-Fi/cambio de IP, guardar en db.syncQueue
  const sentNow = await postJsonToMaster(endpoint, enriched, timeoutMs);
  if (sentNow) {
    if (type === 'SALE' && enriched.id) {
      try { await db.tickets.update(String(enriched.id), { synced: true }); } catch {}
    }
    return true;
  }

  try {
    const existing = await db.syncQueue.where('eventUid').equals(eventUid).first();
    if (!existing) {
      await db.syncQueue.add({
        eventUid,
        type,
        endpoint,
        payload: enriched,
        createdAt: new Date().toISOString(),
        attempts: 1
      });
      console.log(`📥 [COLA OFFLINE] Operación ${type} (${enriched.folio || eventUid}) guardada localmente para envío automático al reconectar.`);
    }
  } catch (err) {
    console.warn('Error guardando en db.syncQueue:', err);
  }
  return false;
}

let isFlushingQueue = false;

/** Vacía en orden cronológico todas las ventas y movimientos acumulados sin luz / sin red */
export async function flushOfflineSyncQueue(): Promise<{ syncedCount: number; remainingCount: number }> {
  const { rolCaja } = useSettings.getState();
  if (rolCaja === 'PRINCIPAL') return { syncedCount: 0, remainingCount: 0 };
  if (isFlushingQueue) {
    const rem = await getPendingOfflineOperationsCount();
    return { syncedCount: 0, remainingCount: rem };
  }

  isFlushingQueue = true;
  let syncedCount = 0;

  try {
    // 1. Vaciar cola universal db.syncQueue (MOVEMENT, AUDIT, RETURN, PRODUCT_SYNC, SALE)
    const queuedItems = await db.syncQueue.orderBy('id').toArray();
    const queuedSaleIds = new Set<string>();

    for (const qItem of queuedItems) {
      if (qItem.type === 'SALE' && qItem.payload?.id) {
        queuedSaleIds.add(String(qItem.payload.id));
      }
      const ok = await postJsonToMaster(qItem.endpoint, qItem.payload, 8000);
      if (ok) {
        if (qItem.id !== undefined) {
          await db.syncQueue.delete(qItem.id);
        }
        if (qItem.type === 'SALE' && qItem.payload?.id) {
          try { await db.tickets.update(String(qItem.payload.id), { synced: true }); } catch {}
        }
        syncedCount++;
      } else {
        if (qItem.id !== undefined) {
          try { await db.syncQueue.update(qItem.id, { attempts: (qItem.attempts || 1) + 1 }); } catch {}
        }
        break; // Si el servidor dejó de responder a mitad, reintentar en el siguiente ciclo
      }
    }

    // 2. Respaldo adicional: cualquier ticket en db.tickets con synced === false que no estuviera en syncQueue
    const unsyncedTickets = await db.tickets.filter(t => !t.synced).toArray();
    for (const t of unsyncedTickets) {
      if (t.id && queuedSaleIds.has(String(t.id))) continue;
      const { cajaNombre, activeUser } = useSettings.getState();
      const payload = {
        ...t,
        eventUid: String(t.syncUid || t.id || `${t.caja || cajaNombre}_${t.folio}`),
        caja: t.caja || cajaNombre || 'CAJA SECUNDARIA',
        cajero: t.cajero || activeUser?.name || 'CAJERO'
      };
      const ok = await postJsonToMaster('/api/sync-sale', payload, 7000);
      if (ok && t.id) {
        await db.tickets.update(String(t.id), { synced: true });
        syncedCount++;
      } else if (!ok) {
        break;
      }
    }
  } catch (err) {
    console.warn('Error vaciando cola offline:', err);
  } finally {
    isFlushingQueue = false;
  }

  const remainingCount = await getPendingOfflineOperationsCount();
  return { syncedCount, remainingCount };
}

export async function getPendingOfflineOperationsCount(): Promise<number> {
  try {
    const { rolCaja } = useSettings.getState();
    if (rolCaja === 'PRINCIPAL') return 0;
    const queueItems = await db.syncQueue.toArray();
    const queuedSaleIds = new Set(
      queueItems.filter(q => q.type === 'SALE' && q.payload?.id).map(q => String(q.payload.id))
    );
    const extraUnsyncedTickets = await db.tickets
      .filter(t => !t.synced && (!t.id || !queuedSaleIds.has(String(t.id))))
      .count();
    return queueItems.length + extraUnsyncedTickets;
  } catch {
    return 0;
  }
}

/** Envía una venta realizada en esta caja al Servidor Maestro para descontar stock y registrar en Kárdex Central */
export async function sendSaleToMaster(ticket: any): Promise<boolean> {
  if (!ticket) return false;
  const { cajaNombre, activeUser, rolCaja } = useSettings.getState();
  const payload = {
    ...ticket,
    eventUid: String(ticket.syncUid || ticket.id || crypto.randomUUID()),
    caja: ticket.caja || cajaNombre || (rolCaja === 'PRINCIPAL' ? 'CAJA 1 - PRINCIPAL' : 'CAJA SECUNDARIA'),
    cajero: ticket.cajero || activeUser?.name || 'ADMINISTRADOR',
  };
  const ok = await dispatchOrQueueOperation('SALE', '/api/sync-sale', payload, 6500);
  if (ok && ticket.id) {
    try { await db.tickets.update(String(ticket.id), { synced: true }); } catch {}
  }
  return ok;
}

/** Envía un movimiento de inventario (Entrada/Compra, Merma, Devolución a proveedor, Ajuste) al Kárdex Central */
export async function sendMovementToMaster(movement: {
  eventUid?: string;
  tipo: 'ENTRADA' | 'SALIDA' | 'MERMA' | 'DEVOLUCION' | 'CORRECCION_STOCK' | 'ALTA_PRODUCTO';
  folio: string;
  proveedor?: string;
  detalles?: string;
  date?: string;
  skipCompraRecord?: boolean;
  items: Array<{
    id?: number;
    sku: string;
    name: string;
    qty: number;
    newStock?: number;
    cost?: number;
    price?: number;
    ieps?: number;
    iva?: number;
    fullProduct?: any;
  }>;
}): Promise<boolean> {
  const { cajaNombre, activeUser, rolCaja } = useSettings.getState();
  const payload = {
    ...movement,
    eventUid: movement.eventUid || crypto.randomUUID(),
    caja: cajaNombre || (rolCaja === 'PRINCIPAL' ? 'CAJA 1 - PRINCIPAL' : 'CAJA SECUNDARIA'),
    usuario: activeUser?.name || 'ADMINISTRADOR',
    date: movement.date || new Date().toISOString()
  };
  return await dispatchOrQueueOperation('MOVEMENT', '/api/sync-movement', payload, 8000);
}

/** Envía un ajuste de conteo físico, auditoría o saneamiento de negativos al Kárdex Central */
export async function sendAuditToMaster(audit: {
  eventUid?: string;
  folio: string;
  mode?: string;
  date?: string;
  items: Array<{
    id?: number;
    sku: string;
    name: string;
    countedQty: number;
    stock: number;
  }>;
}): Promise<boolean> {
  const { cajaNombre, activeUser, rolCaja } = useSettings.getState();
  const payload = {
    ...audit,
    eventUid: audit.eventUid || crypto.randomUUID(),
    caja: cajaNombre || (rolCaja === 'PRINCIPAL' ? 'CAJA 1 - PRINCIPAL' : 'CAJA SECUNDARIA'),
    usuario: activeUser?.name || 'ADMINISTRADOR',
    date: audit.date || new Date().toISOString()
  };
  return await dispatchOrQueueOperation('AUDIT', '/api/sync-audit', payload, 10000);
}

/** Envía una devolución de venta / cancelación de ticket al Kárdex Central para reintegrar stock */
export async function sendReturnToMaster(returnPayload: {
  eventUid?: string;
  ticketId?: string;
  ticketFolio?: string | number;
  returnFolio?: string;
  esTotal: boolean;
  date?: string;
  items: Array<{
    sku: string;
    name: string;
    qty: number;
    price?: number;
  }>;
}): Promise<boolean> {
  const { cajaNombre, activeUser, rolCaja } = useSettings.getState();
  const payload = {
    ...returnPayload,
    eventUid: returnPayload.eventUid || crypto.randomUUID(),
    caja: cajaNombre || (rolCaja === 'PRINCIPAL' ? 'CAJA 1 - PRINCIPAL' : 'CAJA SECUNDARIA'),
    usuario: activeUser?.name || 'ADMINISTRADOR',
    date: returnPayload.date || new Date().toISOString()
  };
  return await dispatchOrQueueOperation('RETURN', '/api/sync-return', payload, 7000);
}

/** Envía un alta, edición o eliminación manual de producto en Inventario hacia Caja 1 y toda la red */
export async function sendProductToMaster(params: {
  eventUid?: string;
  action: 'UPSERT' | 'DELETE';
  folio?: string;
  product: any;
  oldStock?: number;
  date?: string;
}): Promise<boolean> {
  const { cajaNombre, activeUser, rolCaja } = useSettings.getState();
  const payload = {
    ...params,
    eventUid: params.eventUid || crypto.randomUUID(),
    folio: params.folio || `CAT-${Date.now().toString().slice(-6)}`,
    caja: cajaNombre || (rolCaja === 'PRINCIPAL' ? 'CAJA 1 - PRINCIPAL' : 'CAJA SECUNDARIA'),
    usuario: activeUser?.name || 'ADMINISTRADOR',
    date: params.date || new Date().toISOString()
  };
  return await dispatchOrQueueOperation('PRODUCT_SYNC', '/api/sync-product', payload, 7000);
}
