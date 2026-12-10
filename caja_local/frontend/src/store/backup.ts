import { db } from './database';
import { useSettings } from './useSettings';
import {
  getSyncServerBaseUrl,
  flushOfflineSyncQueue,
  autoDiscoverMasterServer,
} from './syncClient';
import { runPcSyncCycle, getLastPcSyncEventId } from './liveSyncEngine';

// Claves de localStorage que forman parte de la configuración del negocio
const LS_KEYS = [
  'ticketLogo',
  'pausedSales',
  'comprasDia',
  'nexus_nombreNegocio',
  'nexus_rfc',
  'nexus_eslogan',
  'nexus_telefono',
  'nexus_email',
  'nexus_direccion',
];

const TABLES = ['products', 'clients', 'tickets', 'providers', 'kardex', 'cortes', 'turnos', 'compras'] as const;

export interface NexusBackup {
  version: number;
  type: 'nexus_backup';
  timestamp: string;
  collections: Record<string, any[]>;
  settings: Record<string, string>;
}

export async function buildBackup(): Promise<NexusBackup> {
  const collections: Record<string, any[]> = {};
  for (const t of TABLES) {
    collections[t] = await (db as any)[t].toArray();
  }
  const settings: Record<string, string> = {};
  for (const k of LS_KEYS) {
    const v = localStorage.getItem(k);
    if (v !== null) settings[k] = v;
  }
  return { version: 2, type: 'nexus_backup', timestamp: new Date().toISOString(), collections, settings };
}

export function downloadBackupFile(data: NexusBackup) {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `NEXUS_BACKUP_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Restaura un respaldo NEXUS. Si replace=true vacía las tablas antes. */
export async function restoreBackup(data: NexusBackup, replace = false) {
  if (!data || data.type !== 'nexus_backup' || !data.collections) {
    throw new Error('Formato no reconocido');
  }
  await db.transaction('rw', TABLES.map(t => (db as any)[t]), async () => {
    for (const t of TABLES) {
      const rows = data.collections[t];
      if (!Array.isArray(rows)) continue;
      if (replace) await (db as any)[t].clear();
      await (db as any)[t].bulkPut(rows);
    }
  });
  if (data.settings) {
    for (const [k, v] of Object.entries(data.settings)) localStorage.setItem(k, v);
  }
}

async function postBackup(data: NexusBackup, notifyCatalogUpdate = false): Promise<boolean> {
  try {
    // 1. Guardar localmente en servidor Express o fallback
    await fetch('/api/backup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }).catch(() => {});

    // 2. Guardar en Servidor Maestro de Sincronización (Puerto 3008) solo si es la Caja Principal
    const { rolCaja } = useSettings.getState();
    if (rolCaja === 'PRINCIPAL') {
      const prods = data.collections?.products || [];
      const r3008 = await fetch('http://127.0.0.1:3008/api/save-master-db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lastSyncedEventId: getLastPcSyncEventId(),
          notifyCatalogUpdate,
          products: prods,
          tickets: data.collections?.tickets || [],
          kardex: data.collections?.kardex || [],
          providers: data.collections?.providers || [],
          clients: data.collections?.clients || [],
          compras: data.collections?.compras || [],
          cortes: data.collections?.cortes || [],
          turnos: data.collections?.turnos || [],
        }),
      }).catch(() => null);

      return !!(r3008 && r3008.ok);
    }
    return true;
  } catch {
    return false;
  }
}

/** Guarda un respaldo ahora en la carpeta Documentos\NEXUS RESPALDOS (alineando eventos remotos primero). */
export async function backupToDisk(notifyCatalogUpdate = false): Promise<boolean> {
  await runPcSyncCycle().catch(() => {});
  return postBackup(await buildBackup(), notifyCatalogUpdate);
}

/** Sube automáticamente todas las ventas y movimientos acumulados offline */
export async function pushPendingOfflineSales() {
  await flushOfflineSyncQueue();
}

/** Sincroniza el catálogo completo de productos con el Servidor Maestro 3008 */
export async function syncCatalogFromMaster(force = false): Promise<boolean> {
  try {
    const { rolCaja } = useSettings.getState();
    if (rolCaja === 'PRINCIPAL' && !force) {
      const count = await db.products.count();
      if (count > 0) return true;
    }

    let baseUrl = getSyncServerBaseUrl();
    const fetchProds = async (url: string) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const res = await fetch(`${url}/api/get-master-db`, { signal: controller.signal, cache: 'no-store' }).catch(() => null);
      clearTimeout(timer);
      if (!res || !res.ok) return null;
      return await res.json().catch(() => null);
    };

    let prods = await fetchProds(baseUrl);
    if ((!Array.isArray(prods) || prods.length === 0) && rolCaja === 'SECUNDARIA') {
      const found = await autoDiscoverMasterServer(true);
      if (found.found && found.hostPort) {
        baseUrl = getSyncServerBaseUrl();
        prods = await fetchProds(baseUrl);
      }
    }

    if (Array.isArray(prods) && prods.length > 0) {
      await db.products.bulkPut(prods.map((p: any) => ({
        ...p,
        id: p.id ? Number(p.id) : undefined,
        stock: p.stock !== undefined ? Number(p.stock) : 0,
        price: Number(p.price) || 0,
        cost: Number(p.cost) || 0
      })));
      console.log(`✅ [CATÁLOGO SINCRONIZADO] ${prods.length} productos alineados al 100% con Servidor Maestro.`);
      return true;
    }
    return false;
  } catch (e) {
    console.warn('No se pudo sincronizar catálogo con Servidor Maestro:', e);
    return false;
  }
}

let mutationCounter = 1;
let backupDebounceTimer: any = null;

/** Notifica al sistema que hubo una modificación en productos, ventas, inventario o compras sin congelar la venta */
export function notifyDataMutation(immediate = false) {
  mutationCounter++;
  if (immediate) {
    backupToDisk(true).catch(() => {});
    return;
  }
  if (backupDebounceTimer) clearTimeout(backupDebounceTimer);
  backupDebounceTimer = setTimeout(() => {
    backupToDisk(false).catch(() => {});
  }, 15000);
}

async function fingerprint(): Promise<string> {
  const parts: number[] = [mutationCounter];
  for (const t of TABLES) parts.push(await (db as any)[t].count());
  return parts.join('-') + '|' + (localStorage.getItem('nexus_nombreNegocio') ?? '');
}

let started = false;
/** Respaldo automático e integración unificada con Servidor 3008 */
export function startAutoBackup() {
  if (started) return;
  started = true;
  let last = '';
  const tick = async () => {
    try {
      await runPcSyncCycle();
      const fp = await fingerprint();
      if (fp === last) return;
      if (await backupToDisk(false)) last = fp;
    } catch (e) {
      console.error('Auto-respaldo falló', e);
    }
  };
  syncCatalogFromMaster().catch(() => {});
  setTimeout(tick, 600);
  setInterval(tick, 4000);
}

/** Si la base local está vacía y existe un respaldo en disco o en Servidor 3008, lo restaura automáticamente. */
export async function autoRecoverIfEmpty() {
  try {
    const n = (await db.products.count()) + (await db.tickets.count()) + (await db.clients.count());
    if (n > 0) return false;

    // 1. Intentar restaurar desde Servidor Maestro 3008 (con auto-descubrimiento si la IP cambió)
    try {
      const { rolCaja } = useSettings.getState();
      let baseUrl = getSyncServerBaseUrl();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3500);
      let r3008 = await fetch(`${baseUrl}/api/get-master-db`, { signal: controller.signal }).catch(() => null);
      clearTimeout(timer);

      if ((!r3008 || !r3008.ok) && rolCaja === 'SECUNDARIA') {
        const disc = await autoDiscoverMasterServer(true);
        if (disc.found && disc.hostPort) {
          baseUrl = getSyncServerBaseUrl();
          r3008 = await fetch(`${baseUrl}/api/get-master-db`).catch(() => null);
        }
      }

      if (r3008 && r3008.ok) {
        const masterProds = await r3008.json();
        if (Array.isArray(masterProds) && masterProds.length > 0) {
          await db.products.bulkPut(masterProds);
          console.log(`[RECOVER] ${masterProds.length} productos restaurados desde Servidor Maestro 3008.`);
          return true;
        }
      }
    } catch {}

    // 2. Intentar restaurar desde API de respaldo Express si existe
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const r = await fetch('/api/backup/latest', { signal: controller.signal }).catch(() => null);
      clearTimeout(timer);
      if (r && r.ok) {
        const data = await r.json();
        await restoreBackup(data, false);
        return true;
      }
    } catch {}

    return false;
  } catch {
    return false;
  }
}
