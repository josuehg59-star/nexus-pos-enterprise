import { create } from 'zustand';
import { db } from './database';
import { useSettings } from './useSettings';
import {
  getSyncServerBaseUrl,
  autoDiscoverMasterServer,
  flushOfflineSyncQueue,
  getPendingOfflineOperationsCount,
} from './syncClient';
import { productIndex } from './productIndex';

export interface LiveSyncState {
  isOnline: boolean;
  serverUrl: string;
  lastSyncTime: number;
  pendingOfflineCount: number;
  lastMessage: string;
  setOnline: (online: boolean, msg?: string, url?: string) => void;
  setPendingCount: (count: number) => void;
}

export const useLiveSyncStore = create<LiveSyncState>((set) => ({
  isOnline: false,
  serverUrl: '',
  lastSyncTime: 0,
  pendingOfflineCount: 0,
  lastMessage: 'Inicializando conexión...',
  setOnline: (online, msg, url) =>
    set((state) => ({
      isOnline: online,
      serverUrl: url !== undefined ? url : state.serverUrl,
      lastMessage: msg !== undefined ? msg : online ? 'Conectado a Caja 1' : 'Modo Offline',
      lastSyncTime: online ? Date.now() : state.lastSyncTime,
    })),
  setPendingCount: (count) => set({ pendingOfflineCount: count }),
}));

let syncIntervalTimer: any = null;
let isSyncing = false;
let lastDiscoveryAttempt = 0;

function getLastEventId(): number {
  try {
    const val = localStorage.getItem('nexus_last_sync_event_id');
    return val ? parseInt(val, 10) || 0 : 0;
  } catch {
    return 0;
  }
}

function setLastEventId(id: number) {
  try {
    localStorage.setItem('nexus_last_sync_event_id', String(id));
  } catch {}
}

async function findLocalProduct(item: any) {
  if (!item) return null;
  const rawSku = String(item.sku || item.barcode || item.cod || item.code || '').trim();
  if (rawSku) {
    const exact = await db.products.where('sku').equals(rawSku).first();
    if (exact) return exact;

    const lower = rawSku.toLowerCase();
    const byAlt = await db.products
      .filter((p) => {
        if (String(p.sku || '').trim().toLowerCase() === lower) return true;
        if (p.barcode2) {
          const b2 = String(p.barcode2).toLowerCase().split(/[,|;]+/).map((s) => s.trim());
          if (b2.includes(lower)) return true;
        }
        if (p.barcode3) {
          const b3 = String(p.barcode3).toLowerCase().split(/[,|;]+/).map((s) => s.trim());
          if (b3.includes(lower)) return true;
        }
        return false;
      })
      .first();
    if (byAlt) return byAlt;
  }

  if (item.id !== undefined && item.id !== null) {
    const numId = Number(item.id);
    if (!isNaN(numId) && numId > 0) {
      const byId = await db.products.get(numId);
      if (byId) return byId;
    }
  }

  const nameLower = String(item.name || item.productName || '').trim().toLowerCase();
  if (nameLower) {
    const byName = await db.products
      .filter((p) => Boolean(p.name && p.name.trim().toLowerCase() === nameLower))
      .first();
    if (byName) return byName;
  }
  return null;
}

/** Ejecuta un ciclo unificado de sincronización en tiempo real en el Celular */
export async function runSyncCycle(): Promise<void> {
  if (isSyncing) return;
  isSyncing = true;

  try {
    const pendingBefore = await getPendingOfflineOperationsCount();
    useLiveSyncStore.getState().setPendingCount(pendingBefore);

    let baseUrl = getSyncServerBaseUrl();
    const { cajaNombre } = useSettings.getState();
    const currentCajaName = cajaNombre || 'CAJA MÓVIL (CELULAR)';

    // 1. PING DE SALUD AL SERVIDOR CAJA 1 (TIMEOUT CORTO 2.5S)
    const pingController = new AbortController();
    const pingTimer = setTimeout(() => pingController.abort(), 2500);
    let pingOk = false;
    let pingData: any = {};
    let latestServerEventId = 0;

    try {
      const pingRes = await fetch(`${baseUrl}/api/ping`, { signal: pingController.signal, cache: 'no-store' });
      clearTimeout(pingTimer);
      if (pingRes.ok) {
        pingData = await pingRes.json().catch(() => ({}));
        pingOk = true;
        latestServerEventId = Number(pingData.latestEventId) || 0;
        if (pingData.hostname) {
          try {
            localStorage.setItem('nexus_servidorHostname', pingData.hostname);
          } catch {}
        }
      }
    } catch {
      clearTimeout(pingTimer);
    }

    // Si falló el ping (por ejemplo, el módem cambió la IP de Caja 1 tras un apagón), buscar nueva IP automáticamente
    if (!pingOk) {
      const now = Date.now();
      if (now - lastDiscoveryAttempt > 6000) {
        lastDiscoveryAttempt = now;
        useLiveSyncStore.getState().setOnline(false, 'Buscando nueva IP de Caja 1 en Wi-Fi...');
        const discovered = await autoDiscoverMasterServer(true);
        if (discovered.found && discovered.hostPort) {
          baseUrl = getSyncServerBaseUrl();
          const verify = await fetch(`${baseUrl}/api/ping`, { cache: 'no-store' }).catch(() => null);
          if (verify && verify.ok) {
            pingData = await verify.json().catch(() => ({}));
            latestServerEventId = Number(pingData.latestEventId) || 0;
          }
          pingOk = true;
          useLiveSyncStore.getState().setOnline(
            true,
            `Caja 1 detectada auto -> ${discovered.hostPort}`,
            discovered.hostPort
          );
        }
      }

      if (!pingOk) {
        useLiveSyncStore
          .getState()
          .setOnline(false, `Sin enlace con Caja 1 (${baseUrl.replace(/^https?:\/\//, '')})`, baseUrl.replace(/^https?:\/\//, ''));
        return;
      }
    } else {
      useLiveSyncStore
        .getState()
        .setOnline(true, `Enlace activo con Caja 1 (${baseUrl.replace(/^https?:\/\//, '')})`, baseUrl.replace(/^https?:\/\//, ''));
    }

    // 2. VACIAR COLA OFFLINE DE VENTAS, MERMAS, ENTRADAS, DEVOLUCIONES Y AUDITORÍAS HECHAS EN EL CELULAR
    const { remainingCount } = await flushOfflineSyncQueue(false);
    useLiveSyncStore.getState().setPendingCount(remainingCount);

    // 3. VALIDACIÓN DE EPOCH / CURSOR DE EVENTOS
    let lastId = getLastEventId();
    const serverEpoch = pingData.serverEpoch ? String(pingData.serverEpoch) : '';
    const savedEpoch = localStorage.getItem('nexus_mobile_sync_epoch') || '';

    if ((serverEpoch && savedEpoch && serverEpoch !== savedEpoch) || (latestServerEventId >= 0 && lastId > latestServerEventId)) {
      lastId = 0;
      setLastEventId(0);
    }
    if (lastId === 0 && !savedEpoch && latestServerEventId > 0) {
      setLastEventId(latestServerEventId);
      lastId = latestServerEventId;
    }
    if (serverEpoch) {
      try {
        localStorage.setItem('nexus_mobile_sync_epoch', serverEpoch);
      } catch {}
    }

    // 4. RECIBIR EVENTOS DE INVENTARIO DESDE CAJA 1 / OTRAS CAJAS
    const eventsUrl = `${baseUrl}/api/get-pending-mobile-sync?since=${lastId}&excludeCaja=${encodeURIComponent(currentCajaName)}`;
    const evtController = new AbortController();
    const evtTimer = setTimeout(() => evtController.abort(), 4000);

    let rawData: any = null;
    try {
      const evtRes = await fetch(eventsUrl, { signal: evtController.signal, cache: 'no-store' });
      clearTimeout(evtTimer);
      if (evtRes.ok) {
        rawData = await evtRes.json();
      }
    } catch {
      clearTimeout(evtTimer);
    }

    if (rawData) {
      const eventList: any[] = Array.isArray(rawData) ? rawData : rawData.events || [];
      let inventoryChanged = false;

      for (const evt of eventList) {
        if (!evt || !evt.type) continue;

        if (evt.type === 'SALE' && evt.payload) {
          const parentConvs = Array.isArray(evt.payload.parentConversions) ? evt.payload.parentConversions : [];
          for (const conv of parentConvs) {
            const pProd = await findLocalProduct({ sku: conv.parentSku, name: conv.parentName });
            if (pProd && pProd.id && conv.boxesBroken) {
              await db.products.update(pProd.id, { stock: (Number(pProd.stock) || 0) - Number(conv.boxesBroken) });
              inventoryChanged = true;
            }
          }

          const items = evt.payload.items || evt.payload.cart || [];
          for (const item of items) {
            if (Number(item.id) < 0) continue;
            const prod = await findLocalProduct(item);
            if (prod && prod.id) {
              const targetStock =
                item.resultingStock !== undefined
                  ? Number(item.resultingStock)
                  : (prod.stock || 0) - Number(item.cartQty || item.qty || 1);
              await db.products.update(prod.id, { stock: targetStock });
              inventoryChanged = true;
            }
          }
        } else if (evt.type === 'MOVEMENT' && evt.payload) {
          const items = evt.payload.items || [];
          const tipo = String(evt.payload.tipo || 'ENTRADA').toUpperCase();
          const isSubtract = tipo === 'MERMA' || tipo === 'DEVOLUCION' || tipo === 'SALIDA' || tipo === 'BAJA_PRODUCTO';
          for (const item of items) {
            const prod = await findLocalProduct(item);
            const qty = Number(item.qty || item.entradaQty || 1);
            const targetStock =
              item.resultingStock !== undefined
                ? Number(item.resultingStock)
                : item.newStock !== undefined
                  ? Number(item.newStock)
                  : (prod?.stock || 0) + (isSubtract ? -qty : qty);

            if (prod && prod.id) {
              await db.products.update(prod.id, {
                ...(item.fullProduct ? { ...item.fullProduct, id: prod.id } : {}),
                stock: targetStock,
                cost: item.cost !== undefined && Number(item.cost) > 0 ? Number(item.cost) : prod.cost,
                price: item.price !== undefined && Number(item.price) > 0 ? Number(item.price) : prod.price,
              });
              inventoryChanged = true;
            } else if (item.sku || item.fullProduct) {
              const base = item.fullProduct || {};
              await db.products.add({
                ...base,
                sku: String(item.sku || base.sku),
                name: String(item.name || base.name || 'PRODUCTO NUEVO'),
                category: String(base.category || 'General'),
                price: Number(item.price || base.price || 0),
                cost: Number(item.cost || base.cost || 0),
                stock: targetStock,
                status: 'ACTIVO',
              });
              inventoryChanged = true;
            }
          }
        } else if (evt.type === 'AUDIT' && evt.payload) {
          const items = evt.payload.items || [];
          for (const item of items) {
            const prod = await findLocalProduct(item);
            if (prod && prod.id) {
              const targetStock =
                item.resultingStock !== undefined
                  ? Number(item.resultingStock)
                  : item.countedQty !== undefined
                    ? Number(item.countedQty)
                    : prod.stock;
              await db.products.update(prod.id, { stock: targetStock });
              inventoryChanged = true;
            }
          }
        } else if (evt.type === 'RETURN' && evt.payload) {
          const items = evt.payload.items || [];
          for (const item of items) {
            const prod = await findLocalProduct(item);
            if (prod && prod.id) {
              const newStock =
                item.resultingStock !== undefined
                  ? Number(item.resultingStock)
                  : (prod.stock || 0) + Number(item.qty || item.returnedQty || 1);
              await db.products.update(prod.id, { stock: newStock });
              inventoryChanged = true;
            }
          }
        } else if (evt.type === 'PRODUCT_UPSERT' && evt.payload?.product) {
          const pData = evt.payload.product;
          const existing = await findLocalProduct(pData);
          if (existing && existing.id) {
            await db.products.update(existing.id, { ...pData, id: existing.id });
          } else {
            const { id: _ignoreId, ...rest } = pData;
            await db.products.add({ ...rest, status: pData.status || 'ACTIVO' });
          }
          inventoryChanged = true;
        } else if (evt.type === 'PRODUCT_DELETE' && evt.payload?.product) {
          const existing = await findLocalProduct(evt.payload.product);
          if (existing && existing.id) {
            await db.products.delete(existing.id);
            inventoryChanged = true;
          }
        } else if (evt.type === 'CATALOG_UPDATE') {
          try {
            const r = await fetch(`${baseUrl}/api/get-master-db`, { cache: 'no-store' });
            if (r.ok) {
              const prods = await r.json();
              if (Array.isArray(prods) && prods.length > 0) {
                await db.products.bulkPut(
                  prods.map((p: any) => ({
                    ...p,
                    id: p.id ? Number(p.id) : undefined,
                    stock: p.stock !== undefined ? Number(p.stock) : 0,
                    price: Number(p.price) || 0,
                    cost: Number(p.cost) || 0,
                  }))
                );
                inventoryChanged = true;
              }
            }
          } catch {}
        }

        if (evt.id && evt.id > lastId) {
          lastId = evt.id;
        }
      }

      if (lastId > 0) {
        setLastEventId(lastId);
      }

      if (inventoryChanged) {
        console.log('🔄 [LIVE SYNC MOVIL] Inventario actualizado en vivo por evento de Caja 1 / Red.');
        productIndex.init().catch(console.warn);
      }
    }
  } catch (err) {
    console.warn('⚠️ [LIVE SYNC MOVIL] Error en ciclo de sincronización:', err);
  } finally {
    isSyncing = false;
  }
}

/** Inicia el motor unificado de sincronización continua en segundo plano */
export function startLiveSyncEngine(): () => void {
  if (syncIntervalTimer) clearInterval(syncIntervalTimer);

  runSyncCycle().catch(console.warn);

  syncIntervalTimer = setInterval(() => {
    runSyncCycle().catch(console.warn);
  }, 3000);

  const handleFocus = () => runSyncCycle().catch(console.warn);
  const handleOnline = () => runSyncCycle().catch(console.warn);
  const handleVisibility = () => {
    if (document.visibilityState === 'visible') runSyncCycle().catch(console.warn);
  };
  window.addEventListener('focus', handleFocus);
  window.addEventListener('online', handleOnline);
  document.addEventListener('visibilitychange', handleVisibility);

  return () => {
    if (syncIntervalTimer) clearInterval(syncIntervalTimer);
    window.removeEventListener('focus', handleFocus);
    window.removeEventListener('online', handleOnline);
    document.removeEventListener('visibilitychange', handleVisibility);
  };
}
