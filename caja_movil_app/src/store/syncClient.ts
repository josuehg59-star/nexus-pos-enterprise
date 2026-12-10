import { useSettings } from './useSettings';
import { db, type SyncQueueItem } from './database';

export function normalizeServerHostPort(rawIp: string): string {
  let ip = (rawIp || '').trim();
  if (!ip) return '192.168.100.38:3008';
  ip = ip.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!ip.includes(':')) ip = `${ip}:3008`;
  return ip;
}

export function setMasterServerIp(rawIp: string) {
  const hostPort = normalizeServerHostPort(rawIp);
  localStorage.setItem('nexus_servidorIp', hostPort);
  localStorage.setItem('nexus_server_url', `http://${hostPort}`);
  useSettings.getState().setSettings({ servidorIp: hostPort });
}

export function getSyncServerBaseUrl(): string {
  // 1. Priorizar servidorIp activo en useSettings (sincronizado con Config y SettingsModal)
  const { servidorIp } = useSettings.getState();
  const ip = (servidorIp || '').trim();
  if (ip) {
    const clean = normalizeServerHostPort(ip);
    return `http://${clean}`;
  }

  // 2. Fallback a nexus_server_url en localStorage
  const savedUrl = localStorage.getItem('nexus_server_url');
  if (savedUrl && savedUrl.trim()) {
    const clean = normalizeServerHostPort(savedUrl);
    return `http://${clean}`;
  }

  // 3. Si está en navegador web móvil servido desde la propia PC Principal
  if (
    typeof window !== 'undefined' &&
    window.location.hostname &&
    window.location.hostname !== 'localhost' &&
    window.location.hostname !== '127.0.0.1'
  ) {
    return `http://${window.location.hostname}:3008`;
  }

  return 'http://192.168.100.38:3008';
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

export async function probeSyncEndpoint(baseUrl: string, timeoutMs = 1200): Promise<any | null> {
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

function buildSpiralIps(prefix: string, lastOctetHint: number, selfIp: string): string[] {
  const ordered: number[] = [];
  const seen = new Set<number>();
  const add = (n: number) => {
    if (n >= 1 && n <= 254 && !seen.has(n)) {
      seen.add(n);
      const ip = `${prefix}${n}`;
      if (ip !== selfIp) ordered.push(n);
    }
  };
  if (lastOctetHint >= 1 && lastOctetHint <= 254) {
    for (let d = 0; d <= 30; d++) {
      add(lastOctetHint + d);
      add(lastOctetHint - d);
    }
  }
  for (let i = 2; i <= 120; i++) add(i);
  for (let i = 121; i <= 254; i++) add(i);
  add(1);
  return ordered.map((n) => `${prefix}${n}`);
}

let activeDiscoveryPromise: Promise<DiscoveredMasterResult> | null = null;

/**
 * Descubre automáticamente la nueva IP de la Caja 1 Principal desde el Celular Android / Web Móvil:
 * 1) Puente nativo Android (UDP Broadcast :3009 + Escaneo paralelo TCP nativo en Kotlin < 0.5s)
 * 2) Nombre mDNS / Hostname (nexuspos.local, Caja-servidor, hostname guardado)
 * 3) Escaneo HTTP en espiral con concurrencia controlada de 12 conexiones (compatible con cualquier celular/tablet)
 */
export async function autoDiscoverMasterServer(saveIfFound = true): Promise<DiscoveredMasterResult> {
  if (activeDiscoveryPromise) return activeDiscoveryPromise;

  activeDiscoveryPromise = (async (): Promise<DiscoveredMasterResult> => {
    try {
      const { servidorIp } = useSettings.getState();
      const savedHostname = localStorage.getItem('nexus_servidorHostname') || '';
      const nativeBridge = typeof window !== 'undefined' ? (window as any).NexusNative : null;

      const applyFound = (res: DiscoveredMasterResult): DiscoveredMasterResult => {
        if (res.found && res.hostPort && saveIfFound) {
          setMasterServerIp(res.hostPort);
          if (res.hostname) localStorage.setItem('nexus_servidorHostname', res.hostname);
        }
        return res;
      };

      let selfPhoneIp = '';
      const prefixes = new Set<string>();

      // Obtener IP Wi-Fi real del celular si está en la APK Android nativa
      if (nativeBridge && typeof nativeBridge.getWifiInfoJson === 'function') {
        try {
          const infoRaw = nativeBridge.getWifiInfoJson();
          const info = JSON.parse(infoRaw || '{}');
          if (info.ip) selfPhoneIp = String(info.ip);
          if (info.prefix) prefixes.add(String(info.prefix));
        } catch {}
      }

      // CAPA 1: Descubrimiento Nativo Android (UDP Broadcast :3009 + Barrido TCP multihilo)
      if (nativeBridge && typeof nativeBridge.discoverMasterAsync === 'function') {
        try {
          const nativeRes = await new Promise<any>((resolve) => {
            const cbName = `__nexusDiscCb_${Date.now()}_${Math.floor(Math.random() * 9999)}`;
            const timeout = setTimeout(() => {
              delete (window as any)[cbName];
              resolve(null);
            }, 4500);
            (window as any)[cbName] = (jsonStr: string) => {
              clearTimeout(timeout);
              delete (window as any)[cbName];
              try {
                resolve(JSON.parse(jsonStr));
              } catch {
                resolve(null);
              }
            };
            try {
              nativeBridge.discoverMasterAsync(savedHostname, servidorIp || '', cbName);
            } catch {
              clearTimeout(timeout);
              delete (window as any)[cbName];
              resolve(null);
            }
          });

          if (nativeRes && nativeRes.found && nativeRes.hostPort) {
            console.log(`⚡ [AUTO-IP ANDROID NATIVO] Caja 1 detectada (${nativeRes.method}) -> ${nativeRes.hostPort}`);
            return applyFound({
              found: true,
              ip: nativeRes.ip,
              hostPort: nativeRes.hostPort,
              hostname: nativeRes.hostname,
              productsCount: Number(nativeRes.productsCount) || 0,
              ticketsCount: Number(nativeRes.ticketsCount) || 0,
              method: nativeRes.method || 'ANDROID_UDP_TCP',
            });
          }
        } catch {}
      }

      // CAPA 2: Prueba rápida por nombre mDNS / Hostname en Wi-Fi
      const hostCandidates = Array.from(
        new Set(
          [
            'nexuspos.local',
            savedHostname,
            savedHostname && !savedHostname.endsWith('.local') ? `${savedHostname}.local` : '',
            'Caja-servidor.local',
            'Caja-servidor',
          ].filter(Boolean)
        )
      );

      for (const h of hostCandidates) {
        const ping = await probeSyncEndpoint(`http://${h}:3008`, 1200);
        if (ping && (Number(ping.productsCount) > 0 || Number(ping.ticketsCount) > 0 || ping.hasMasterData)) {
          const resolvedIp = Array.isArray(ping.ips) && ping.ips[0] ? ping.ips[0] : h;
          const hostPort = `${resolvedIp}:3008`;
          return applyFound({
            found: true,
            ip: resolvedIp,
            hostPort,
            hostname: ping.hostname || h,
            productsCount: Number(ping.productsCount) || 0,
            ticketsCount: Number(ping.ticketsCount) || 0,
            method: 'MDNS_HOST',
          });
        }
      }

      // CAPA 3: Escaneo HTTP en espiral con concurrencia controlada de 12 conexiones
      const prevHost = normalizeServerHostPort(servidorIp || '').split(':')[0];
      const prevParts = prevHost.split('.');
      let lastOctetHint = 38;
      if (prevParts.length === 4 && prevParts.every((p) => /^\d+$/.test(p))) {
        prefixes.add(`${prevParts[0]}.${prevParts[1]}.${prevParts[2]}.`);
        lastOctetHint = parseInt(prevParts[3], 10) || 38;
      }

      prefixes.add('192.168.100.');
      prefixes.add('192.168.1.');
      prefixes.add('192.168.0.');

      const candidates: Array<{ ip: string; ping: any }> = [];
      for (const prefix of Array.from(prefixes)) {
        const ips = buildSpiralIps(prefix, lastOctetHint, selfPhoneIp);
        const BATCH_SIZE = 12;
        for (let idx = 0; idx < ips.length; idx += BATCH_SIZE) {
          const batch = ips.slice(idx, idx + BATCH_SIZE);
          const results = await Promise.all(
            batch.map(async (ip) => {
              const ping = await probeSyncEndpoint(`http://${ip}:3008`, 1050);
              return ping ? { ip, ping } : null;
            })
          );
          for (const r of results) {
            if (r && r.ip !== selfPhoneIp) candidates.push(r);
          }
          if (candidates.some((c) => Number(c.ping.productsCount) > 0 || c.ping.hasMasterData)) {
            break;
          }
        }
        if (candidates.some((c) => Number(c.ping.productsCount) > 0 || c.ping.hasMasterData)) {
          break;
        }
      }

      const withData = candidates.filter(
        (c) => Number(c.ping.productsCount) > 0 || Number(c.ping.ticketsCount) > 0 || c.ping.hasMasterData
      );
      if (withData.length === 0) {
        return {
          found: false,
          message: 'No se encontró la Caja 1 en la red Wi-Fi. Verifica que la PC Principal esté encendida y en el mismo Wi-Fi.',
        };
      }

      withData.sort((a, b) => (Number(b.ping.productsCount) || 0) - (Number(a.ping.productsCount) || 0));
      const best = withData[0];
      return applyFound({
        found: true,
        ip: best.ip,
        hostPort: `${best.ip}:3008`,
        hostname: best.ping.hostname,
        productsCount: Number(best.ping.productsCount) || 0,
        ticketsCount: Number(best.ping.ticketsCount) || 0,
        method: 'WIFI_SPIRAL',
      });
    } catch (err: any) {
      return { found: false, message: err?.message || 'Error buscando Caja 1 en Wi-Fi' };
    } finally {
      activeDiscoveryPromise = null;
    }
  })();

  return activeDiscoveryPromise;
}

/** Descarga catálogo completo desde el Servidor Maestro (con auto-detección de IP si cambió) */
export async function downloadProductsFromMaster(): Promise<{ success: boolean; count: number; error?: string }> {
  try {
    let baseUrl = getSyncServerBaseUrl();
    console.log(`📡 [SYNC MOVIL] Conectando a ${baseUrl}/api/get-master-db...`);

    const tryFetch = async (url: string) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7000);
      try {
        const r = await fetch(`${url}/api/get-master-db`, {
          headers: { Accept: 'application/json' },
          signal: controller.signal,
          cache: 'no-store',
        });
        clearTimeout(timer);
        return r;
      } catch {
        clearTimeout(timer);
        return null;
      }
    };

    let res = await tryFetch(baseUrl);
    if (!res || !res.ok) {
      const discovered = await autoDiscoverMasterServer(true);
      if (discovered.found && discovered.hostPort) {
        baseUrl = getSyncServerBaseUrl();
        res = await tryFetch(baseUrl);
      }
    }

    if (!res || !res.ok) throw new Error('No se pudo enlazar con la Caja 1 Principal');
    const data = await res.json();

    const rawList = Array.isArray(data) ? data : data.products || data.data || [];
    if (!Array.isArray(rawList)) throw new Error('Formato de datos no reconocido');

    if (rawList.length > 0) {
      await db.products.clear();
      await db.products.bulkPut(
        rawList.map((p: any) => ({
          ...p,
          id: p.id ? Number(p.id) : undefined,
          stock: p.stock !== undefined ? Number(p.stock) : 0,
          price: Number(p.price) || 0,
          cost: Number(p.cost) || 0,
        }))
      );
    }

    console.log(`✅ [SYNC MOVIL] Catálogo sincronizado: ${rawList.length} productos en db.products.`);
    return { success: true, count: rawList.length };
  } catch (err: any) {
    console.error('❌ [SYNC MOVIL] Error descargando productos:', err);
    return { success: false, count: 0, error: err.message || 'No se pudo conectar al Servidor Maestro' };
  }
}

// ============================================================================
// COLA OFFLINE UNIVERSAL PERSISTENTE EN CELULAR (RESISTENTE A APAGONES Y CAMBIOS DE IP)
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
      signal: controller.signal,
    });
    clearTimeout(timer);
    return res.ok;
  } catch {
    return false;
  }
}

async function dispatchOrQueueMobileOperation(
  type: SyncQueueItem['type'],
  endpoint: string,
  payload: any,
  timeoutMs = 7000
): Promise<boolean> {
  const eventUid = String(payload.eventUid || payload.syncUid || payload.id || crypto.randomUUID());
  const enriched = { ...payload, eventUid };

  const sentNow = await postJsonToMaster(endpoint, enriched, timeoutMs);
  if (sentNow) {
    if (type === 'SALE' && enriched.id) {
      try {
        await db.tickets.update(String(enriched.id), { synced: true });
      } catch {}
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
        attempts: 1,
      });
      console.log(`📥 [COLA OFFLINE MÓVIL] ${type} (${enriched.folio || eventUid}) guardado para envío automático al regresar la luz/red.`);
    }
  } catch (err) {
    console.warn('Error guardando en db.syncQueue móvil:', err);
  }
  return false;
}

let isFlushingMobileQueue = false;

/** Vacía todas las ventas y movimientos acumulados en el celular mientras no había luz o Wi-Fi */
export async function flushOfflineSyncQueue(forceRecentReconcile = false): Promise<{ syncedCount: number; remainingCount: number }> {
  if (isFlushingMobileQueue) {
    const rem = await getPendingOfflineOperationsCount();
    return { syncedCount: 0, remainingCount: rem };
  }

  isFlushingMobileQueue = true;
  let syncedCount = 0;

  try {
    // 1. Vaciar cola universal db.syncQueue en orden FIFO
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
          try {
            await db.tickets.update(String(qItem.payload.id), { synced: true });
          } catch {}
        }
        syncedCount++;
      } else {
        if (qItem.id !== undefined) {
          try {
            await db.syncQueue.update(qItem.id, { attempts: (qItem.attempts || 1) + 1 });
          } catch {}
        }
        break;
      }
    }

    // 2. Enviar cualquier ticket en db.tickets con !t.synced
    const { cajaNombre, activeUser } = useSettings.getState();
    const unsyncedTickets = await db.tickets.filter((t) => !t.synced).toArray();
    for (const t of unsyncedTickets) {
      if (t.id && queuedSaleIds.has(String(t.id))) continue;
      const payload = {
        ...t,
        eventUid: String(t.syncUid || t.id || `${t.caja || cajaNombre}_${t.folio}_${String(t.date || '').slice(0, 10)}`),
        caja: t.caja || cajaNombre || 'CAJA MÓVIL (CELULAR)',
        cajero: t.cajero || activeUser?.name || 'ADMINISTRADOR',
      };
      const ok = await postJsonToMaster('/api/sync-sale', payload, 7500);
      if (ok && t.id) {
        await db.tickets.update(String(t.id), { synced: true });
        syncedCount++;
      } else if (!ok) {
        break;
      }
    }

    // 3. Reconciliación automática única (o manual) de tickets recientes de diciembre para recuperar ventas de apagones previos
    const alreadyReconciledV2 = localStorage.getItem('nexus_v2_reconciled_2026_12') === '1';
    if (!alreadyReconciledV2 || forceRecentReconcile) {
      const recentTickets = await db.tickets
        .filter((t) => String(t.date || '') >= '2026-12-01')
        .toArray();
      let allOk = true;
      for (const t of recentTickets) {
        const payload = {
          ...t,
          eventUid: String(t.syncUid || t.id || `${t.caja || cajaNombre}_${t.folio}_${String(t.date || '').slice(0, 10)}`),
          caja: t.caja || cajaNombre || 'CAJA MÓVIL (CELULAR)',
          cajero: t.cajero || activeUser?.name || 'ADMINISTRADOR',
        };
        const ok = await postJsonToMaster('/api/sync-sale', payload, 7500);
        if (ok) {
          if (t.id && !t.synced) {
            await db.tickets.update(String(t.id), { synced: true });
            syncedCount++;
          }
        } else {
          allOk = false;
          break;
        }
      }
      if (allOk) {
        localStorage.setItem('nexus_v2_reconciled_2026_12', '1');
      }
    }
  } catch (err) {
    console.warn('Error vaciando cola offline móvil:', err);
  } finally {
    isFlushingMobileQueue = false;
  }

  const remainingCount = await getPendingOfflineOperationsCount();
  return { syncedCount, remainingCount };
}

export async function getPendingOfflineOperationsCount(): Promise<number> {
  try {
    const queueItems = await db.syncQueue.toArray();
    const queuedSaleIds = new Set(
      queueItems.filter((q) => q.type === 'SALE' && q.payload?.id).map((q) => String(q.payload.id))
    );
    const extraUnsyncedTickets = await db.tickets
      .filter((t) => !t.synced && (!t.id || !queuedSaleIds.has(String(t.id))))
      .count();
    return queueItems.length + extraUnsyncedTickets;
  } catch {
    return 0;
  }
}

/** Envía una venta realizada en el celular al Servidor Maestro para descontar stock y guardar en Kárdex Central */
export async function sendSaleToMaster(ticket: any): Promise<boolean> {
  if (!ticket) return false;
  const { cajaNombre, activeUser } = useSettings.getState();
  const payload = {
    ...ticket,
    eventUid: String(ticket.syncUid || ticket.id || crypto.randomUUID()),
    caja: ticket.caja || cajaNombre || 'CAJA MÓVIL (CELULAR)',
    cajero: ticket.cajero || activeUser?.name || 'ADMINISTRADOR',
  };
  const ok = await dispatchOrQueueMobileOperation('SALE', '/api/sync-sale', payload, 6500);
  if (ok && ticket.id) {
    try {
      await db.tickets.update(String(ticket.id), { synced: true });
    } catch {}
  }
  return ok;
}

/** Envía un movimiento de inventario (Entrada/Compra, Merma, Devolución a proveedor) */
export async function sendMovementToMaster(movement: {
  eventUid?: string;
  tipo: 'ENTRADA' | 'SALIDA' | 'MERMA' | 'DEVOLUCION' | 'CORRECCION_STOCK' | 'ALTA_PRODUCTO';
  folio: string;
  proveedor?: string;
  detalles?: string;
  date?: string;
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
  const { cajaNombre, activeUser } = useSettings.getState();
  const payload = {
    ...movement,
    eventUid: movement.eventUid || crypto.randomUUID(),
    caja: cajaNombre || 'CAJA MÓVIL (CELULAR)',
    usuario: activeUser?.name || 'ADMINISTRADOR',
    date: movement.date || new Date().toISOString(),
  };
  return await dispatchOrQueueMobileOperation('MOVEMENT', '/api/sync-movement', payload, 8000);
}

/** Envía un ajuste de conteo físico, auditoría o saneamiento al Servidor Maestro */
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
  const { cajaNombre, activeUser } = useSettings.getState();
  const payload = {
    ...audit,
    eventUid: audit.eventUid || crypto.randomUUID(),
    caja: cajaNombre || 'CAJA MÓVIL (CELULAR)',
    usuario: activeUser?.name || 'ADMINISTRADOR',
    date: audit.date || new Date().toISOString(),
  };
  return await dispatchOrQueueMobileOperation('AUDIT', '/api/sync-audit', payload, 10000);
}

/** Envía una devolución de venta / cancelación de ticket al Servidor Maestro para reintegrar stock */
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
  const { cajaNombre, activeUser } = useSettings.getState();
  const payload = {
    ...returnPayload,
    eventUid: returnPayload.eventUid || crypto.randomUUID(),
    caja: cajaNombre || 'CAJA MÓVIL (CELULAR)',
    usuario: activeUser?.name || 'ADMINISTRADOR',
    date: returnPayload.date || new Date().toISOString(),
  };
  return await dispatchOrQueueMobileOperation('RETURN', '/api/sync-return', payload, 7000);
}

/** Envía un alta, edición o eliminación manual de producto desde el celular hacia Caja 1 */
export async function sendProductToMaster(params: {
  eventUid?: string;
  action: 'UPSERT' | 'DELETE';
  folio?: string;
  product: any;
  oldStock?: number;
  date?: string;
}): Promise<boolean> {
  const { cajaNombre, activeUser } = useSettings.getState();
  const payload = {
    ...params,
    eventUid: params.eventUid || crypto.randomUUID(),
    folio: params.folio || `CAT-${Date.now().toString().slice(-6)}`,
    caja: cajaNombre || 'CAJA MÓVIL (CELULAR)',
    usuario: activeUser?.name || 'ADMINISTRADOR',
    date: params.date || new Date().toISOString(),
  };
  return await dispatchOrQueueMobileOperation('PRODUCT_SYNC', '/api/sync-product', payload, 7000);
}
