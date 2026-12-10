import {
  getSyncServerBaseUrl,
  setMasterServerIp,
  downloadProductsFromMaster,
  flushOfflineSyncQueue,
  autoDiscoverMasterServer,
} from './store/syncClient';

// Lee la IP del servidor guardada o por defecto
export function getServerUrl(): string {
  return getSyncServerBaseUrl();
}

export function setServerUrl(url: string) {
  setMasterServerIp(url);
}

// Sincroniza productos desde el servidor PC hacia el Móvil (directo a db.products)
export async function syncProductsFromPC(): Promise<{ success: boolean; count: number; error?: string }> {
  return await downloadProductsFromMaster();
}

// Envía ventas y movimientos pendientes hechos en el celular hacia la PC (con auto-detección de IP si cambió)
export async function pushSalesToPC(): Promise<{ success: boolean; synced: number; error?: string }> {
  try {
    let { syncedCount, remainingCount } = await flushOfflineSyncQueue(true);
    if (remainingCount > 0) {
      const disc = await autoDiscoverMasterServer(true);
      if (disc.found) {
        const retry = await flushOfflineSyncQueue(true);
        syncedCount += retry.syncedCount;
      }
    }
    return { success: true, synced: syncedCount };
  } catch (err: any) {
    console.error('Error enviando ventas a PC:', err);
    return { success: false, synced: 0, error: err.message };
  }
}
