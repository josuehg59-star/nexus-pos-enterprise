import { useState, useRef, useEffect } from 'react';
import { useSettings } from '../store/useSettings';
import { compressImageFile } from '../utils/imageCompressor';
import { useLiveQuery } from 'dexie-react-hooks';
import { EscPosBuilder, addLogoToBuilder, buildTicketEscPos, openCashDrawer } from '../utils/escposHelper';

import { Printer, Server, ShieldCheck, SmartphoneNfc, Download, AlertTriangle, UploadCloud, Search, Save, CreditCard, RefreshCw, Wifi, Laptop, Radio, Unlock } from 'lucide-react';
import { db } from '../store/database';
import { buildBackup, downloadBackupFile, restoreBackup, backupToDisk } from '../store/backup';
import { autoDiscoverMasterServer, getOwnLocalNetworkInfo, isPingFromSelf } from '../store/syncClient';

export default function Config() {
  const [isMigrating, setIsMigrating] = useState(false);
  const [migrationMsg, setMigrationMsg] = useState('');
  
  const fileInputRef = useRef<HTMLInputElement>(null);
  const manualBackupRef = useRef<HTMLInputElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const { nombreNegocio, rfc, eslogan, telefono, email, direccion, logo: storeLogo, cajaNombre, rolCaja, servidorIp, requirePasswordLogin, usersList, activeUser, mercadoPagoToken, mercadoPagoDeviceId, terminalBancariaModo, clipApiKey, clipSecretKey, clipSerialNumber, clipModo, bancoDefault, ticketPrinterName, ticketFontFamily, ticketFontWeight, ticketTitleSize, ticketDetailSize, ticketFontSize, ticketTotalSize, ticketWidth, ticketCharsPerLine, ticketFeedLines, ticketHeaderAlign, ticketWordWrap, ticketShowLogo, setSettings } = useSettings();
  const [localSettings, setLocalSettings] = useState({ nombreNegocio, rfc, eslogan, telefono, email, direccion, logo: storeLogo, cajaNombre, rolCaja, servidorIp, requirePasswordLogin, usersList, activeUser, mercadoPagoToken, mercadoPagoDeviceId, terminalBancariaModo, clipApiKey: clipApiKey || '', clipSecretKey: clipSecretKey || '', clipSerialNumber: clipSerialNumber || '', clipModo: clipModo || 'MANUAL', bancoDefault: bancoDefault || 'BBVA / BANCOMER',
    ticketPrinterName: ticketPrinterName || '',
    ticketFontFamily: ticketFontFamily || 'Consolas, monospace',
    ticketFontWeight: ticketFontWeight || 'black',
    ticketTitleSize: ticketTitleSize || 24,
    ticketDetailSize: ticketDetailSize || 14,
    ticketFontSize: ticketFontSize || 16,
    ticketTotalSize: ticketTotalSize || 26,
    ticketWidth: ticketWidth || '58mm',
    ticketCharsPerLine: ticketCharsPerLine || 32,
    ticketFeedLines: ticketFeedLines || 3,
    ticketHeaderAlign: ticketHeaderAlign || 'center',
    ticketWordWrap: ticketWordWrap !== false,
    ticketShowLogo: ticketShowLogo !== false
  });
  const [testConnStatus, setTestConnStatus] = useState<'IDLE' | 'LOADING' | 'SUCCESS' | 'ERROR'>('IDLE');
  const [testConnMsg, setTestConnMsg] = useState('');
  const [syncProdsStatus, setSyncProdsStatus] = useState<'IDLE' | 'LOADING' | 'SUCCESS' | 'ERROR'>('IDLE');
  const [syncProdsMsg, setSyncProdsMsg] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserRole, setNewUserRole] = useState<'ADMINISTRADOR' | 'CAJERO' | 'AUDITOR'>('CAJERO');
  const [newUserPin, setNewUserPin] = useState('0000');
  const [detectedLocalIps, setDetectedLocalIps] = useState<string[]>([]);
  const [clipTesting, setClipTesting] = useState(false);
  const [clipTestResult, setClipTestResult] = useState<{ ok?: boolean; message?: string } | null>(null);

  useEffect(() => {
    fetch('http://127.0.0.1:3008/api/health')
      .then(res => res.json())
      .then(data => {
        if (data.ips && Array.isArray(data.ips)) {
          setDetectedLocalIps(data.ips);
        }
      })
      .catch(() => {});
  }, []);


  const [printersList, setPrintersList] = useState<any[]>([]);
  const [loadingPrinters, setLoadingPrinters] = useState(false);
  const [testPrintFeedback, setTestPrintFeedback] = useState<string | null>(null);

  const fetchPrinters = async () => {
    setLoadingPrinters(true);
    if ((window as any).require) {
      try {
        const { ipcRenderer } = (window as any).require('electron');
        const list = await ipcRenderer.invoke('get-system-printers');
        if (Array.isArray(list)) {
          setPrintersList(list);
          if (!localSettings.ticketPrinterName && list.length > 0) {
            const def = list.find((p: any) => p.isDefault) || list[0];
            setLocalSettings(prev => ({ ...prev, ticketPrinterName: def.name }));
          }
        }
      } catch (err) {
        console.warn('Error fetching printers in Config:', err);
      }
    }
    setLoadingPrinters(false);
  };

  useEffect(() => {
    fetchPrinters();
  }, []);

  useEffect(() => {
    setLocalSettings(prev => ({
      ...prev,
      nombreNegocio: nombreNegocio || prev.nombreNegocio,
      rfc: rfc || prev.rfc,
      eslogan: eslogan || prev.eslogan,
      telefono: telefono || prev.telefono,
      email: email || prev.email,
      direccion: direccion || prev.direccion,
      servidorIp: servidorIp || prev.servidorIp,
      ticketPrinterName: ticketPrinterName || prev.ticketPrinterName,
      ticketFontFamily: ticketFontFamily || prev.ticketFontFamily,
      ticketFontWeight: ticketFontWeight || prev.ticketFontWeight,
      ticketTitleSize: ticketTitleSize || prev.ticketTitleSize,
      ticketDetailSize: ticketDetailSize || prev.ticketDetailSize,
      ticketFontSize: ticketFontSize || prev.ticketFontSize,
      ticketTotalSize: ticketTotalSize || prev.ticketTotalSize,
      ticketWidth: ticketWidth || prev.ticketWidth,
      ticketCharsPerLine: ticketCharsPerLine || prev.ticketCharsPerLine,
      ticketFeedLines: ticketFeedLines || prev.ticketFeedLines,
      ticketHeaderAlign: ticketHeaderAlign || prev.ticketHeaderAlign,
      ticketWordWrap: ticketWordWrap !== false,
      ticketShowLogo: ticketShowLogo !== false
    }));
  }, [nombreNegocio, rfc, eslogan, telefono, email, direccion, servidorIp, ticketPrinterName, ticketFontFamily, ticketFontWeight, ticketTitleSize, ticketDetailSize, ticketFontSize, ticketTotalSize, ticketWidth, ticketCharsPerLine, ticketFeedLines, ticketHeaderAlign, ticketWordWrap, ticketShowLogo]);

function resolvePx(val: any, defaultPx: number): string {
  if (!val) return `${defaultPx}px`;
  if (typeof val === 'number') return `${val}px`;
  const str = String(val).trim();
  if (str.endsWith('px') || str.endsWith('pt') || str.endsWith('mm')) return str;
  const num = parseFloat(str);
  if (!isNaN(num) && num > 0) return `${num}px`;
  if (str === 'sm') return `${defaultPx - 3}px`;
  if (str === 'md') return `${defaultPx}px`;
  if (str === 'lg') return `${defaultPx + 3}px`;
  if (str === 'xl') return `${defaultPx + 6}px`;
  if (str === 'xxl') return `${defaultPx + 10}px`;
  return `${defaultPx}px`;
}

function parseNum(val: any, defaultNum: number): number {
  if (typeof val === 'number') return val;
  const n = parseInt(String(val).replace(/\D/g, ''), 10);
  return isNaN(n) || n <= 0 ? defaultNum : n;
}

  const handlePrintTestTicket = async () => {
    setTestPrintFeedback('Enviando ticket de prueba...');

    // Guardar automáticamente los ajustes actuales al probar
    setSettings({
      nombreNegocio: localSettings.nombreNegocio,
      rfc: localSettings.rfc,
      eslogan: localSettings.eslogan,
      direccion: localSettings.direccion,
      telefono: localSettings.telefono,
      email: localSettings.email,
      ticketPrinterName: localSettings.ticketPrinterName,
      ticketFontFamily: localSettings.ticketFontFamily,
      ticketFontWeight: localSettings.ticketFontWeight,
      ticketTitleSize: localSettings.ticketTitleSize,
      ticketDetailSize: localSettings.ticketDetailSize,
      ticketFontSize: localSettings.ticketFontSize,
      ticketTotalSize: localSettings.ticketTotalSize,
      ticketWidth: localSettings.ticketWidth,
      ticketCharsPerLine: Number(localSettings.ticketCharsPerLine) || 32,
      ticketFeedLines: Number(localSettings.ticketFeedLines) || 3,
      ticketHeaderAlign: localSettings.ticketHeaderAlign || 'center',
      ticketWordWrap: localSettings.ticketWordWrap !== false,
      ticketShowLogo: localSettings.ticketShowLogo
    });

    // 1. Impresión directa ESC/POS de alta fidelidad (RAW) en Electron
    if ((window as any).require && localSettings.ticketPrinterName) {
      try {
        const { ipcRenderer } = (window as any).require('electron');
        const builder = await buildTicketEscPos({
          folio: 'PRUEBA-001',
          date: new Date(),
          caja: localSettings.cajaNombre || 'CAJA 1',
          cajero: localSettings.activeUser?.name || 'ADMINISTRADOR',
          clientName: 'PUBLICO GENERAL',
          paymentMethod: 'EFECTIVO',
          total: 100.00,
          recibido: 100.00,
          cambio: 0.00,
          isTest: true,
          items: [
            { cartQty: 1, name: 'PRODUCTO DE MUESTRA A', price: 50.00, subtotal: 50.00 },
            { cartQty: 2, name: 'PRODUCTO B CON NOMBRE LARGO QUE BAJA BIEN', price: 25.00, subtotal: 50.00 }
          ]
        }, localSettings);

        const res = await ipcRenderer.invoke('print-ticket-raw', {
          base64Data: builder.toBase64(),
          deviceName: localSettings.ticketPrinterName
        });

        if (res && res.success) {
          setTestPrintFeedback(`✓ Ticket térmico ESC/POS enviado a: ${localSettings.ticketPrinterName}`);
          return;
        }
      } catch (escErr) {
        console.warn('Detalle con impresión ESC/POS nativa, recurriendo a HTML:', escErr);
      }
    }
    const fontFam = localSettings.ticketFontFamily || 'Consolas, monospace';
    const fontWt = localSettings.ticketFontWeight === 'normal' ? '700' : '900';
    const headerAlign = localSettings.ticketHeaderAlign || 'center';
    const wordWrap = localSettings.ticketWordWrap !== false ? 'break-word' : 'normal';

    const titleSz = resolvePx(localSettings.ticketTitleSize, 24);
    const detailSz = resolvePx(localSettings.ticketDetailSize, 14);
    const contentSz = resolvePx(localSettings.ticketFontSize, 16);
    const totalSz = resolvePx(localSettings.ticketTotalSize, 26);

    const testHtml = `
      <!DOCTYPE html>
      <html>
        <head>
          <meta charset="utf-8" />
          <title>Ticket de Prueba</title>
          <style>
            @page { margin: 0; size: auto; }
            * {
              margin: 0;
              padding: 0;
              box-sizing: border-box;
              color: #000000 !important;
              font-family: ${fontFam} !important;
              font-weight: ${fontWt} !important;
              -webkit-font-smoothing: none !important;
              font-smooth: never !important;
              text-rendering: geometricPrecision !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            body, html {
              width: 100% !important;
              max-width: 100% !important;
              margin: 0 !important;
              padding: 0 !important;
              background: #fff !important;
              text-align: left !important;
            }
            #test-ticket {
              width: 100% !important;
              max-width: 100% !important;
              min-width: 100% !important;
              margin: 0 !important;
              padding: 0 1mm 2mm 1mm !important;
              box-sizing: border-box !important;
              font-size: ${contentSz} !important;
              font-weight: ${fontWt} !important;
              word-break: ${wordWrap} !important;
              overflow-wrap: ${wordWrap} !important;
              white-space: normal !important;
              line-height: 1.25 !important;
            }
            .header-sec {
              text-align: ${headerAlign} !important;
              width: 100% !important;
              margin: 0 0 3px 0 !important;
            }
            .logo-img {
              max-height: 60px !important;
              max-width: 140px !important;
              display: block !important;
              margin: ${headerAlign === 'center' ? '0 auto 4px auto' : headerAlign === 'right' ? '0 0 4px auto' : '0 auto 4px 0'} !important;
              object-fit: contain !important;
              filter: grayscale(100%) !important;
            }
            .dashed-sep { width: 100%; border-top: 1.5px dashed #000; margin: 3px 0; }
            .solid-sep { width: 100%; border-top: 2px solid #000; margin: 3px 0; }
          </style>
        </head>
        <body>
          <div id="test-ticket">
            ${localSettings.ticketShowLogo && localSettings.logo ? `<img src="${localSettings.logo}" class="logo-img" alt="Logo" />` : ''}
            <div class="header-sec">
              <p style="font-size: ${titleSz}; font-weight: 900; text-align: ${headerAlign}; text-transform: uppercase; line-height: 1.15; margin-bottom: 2px;">${localSettings.nombreNegocio || 'MI TIENDITA'}</p>
              <div style="font-size: ${detailSz}; font-weight: ${fontWt}; text-align: ${headerAlign}; line-height: 1.25; margin-bottom: 2px;">
                ${localSettings.eslogan ? `<p>"${localSettings.eslogan}"</p>` : ''}
                ${localSettings.direccion ? `<p>${localSettings.direccion}</p>` : ''}
                ${localSettings.telefono ? `<p>TEL: ${localSettings.telefono}</p>` : ''}
                ${localSettings.rfc ? `<p>RFC: ${localSettings.rfc}</p>` : ''}
              </div>
            </div>
            <div class="dashed-sep"></div>
            <p style="text-align: center; font-size: ${detailSz}; font-weight: 900; letter-spacing: 1px;">*** TICKET DE PRUEBA ***</p>
            <div style="font-size: ${detailSz}; font-weight: ${fontWt}; line-height: 1.3; margin: 2px 0;">
              <p>FECHA: ${new Date().toLocaleString('es-MX')}</p>
              <p>FOLIO: #PRUEBA-001</p>
              <p>CAJA: ${(localSettings.cajaNombre || 'CAJA 1').toUpperCase()}</p>
              <p>CAJERO: ${(localSettings.activeUser?.name || 'ADMINISTRADOR').toUpperCase()}</p>
              <p>CLIENTE: PUBLICO GENERAL</p>
            </div>
            <div class="dashed-sep"></div>
            <table style="width: 100%; border-collapse: collapse; table-layout: fixed; font-size: ${contentSz}; font-weight: ${fontWt}; margin: 2px 0;">
              <thead>
                <tr style="border-bottom: 1.5px solid #000;">
                  <th style="width: 14%; text-align: left; padding: 2px 0;">CT</th>
                  <th style="width: 54%; text-align: left; padding: 2px 0;">DESCRIPCIÓN</th>
                  <th style="width: 32%; text-align: right; padding: 2px 0.5mm 2px 0;">TOTAL</th>
                </tr>
              </thead>
              <tbody>
                <tr style="vertical-align: top;">
                  <td style="width: 14%; text-align: left; padding: 2px 0;">1</td>
                  <td style="width: 54%; text-align: left; padding: 2px 0; word-break: break-word;">PRODUCTO DE MUESTRA A</td>
                  <td style="width: 32%; text-align: right; padding: 2px 0.5mm 2px 0; font-family: monospace;">$50.00</td>
                </tr>
                <tr style="vertical-align: top;">
                  <td style="width: 14%; text-align: left; padding: 2px 0;">2</td>
                  <td style="width: 54%; text-align: left; padding: 2px 0; word-break: break-word;">PRODUCTO DE MUESTRA B CON NOMBRE LARGO<br/><span style="font-size: 10px;">(2 x $25.00)</span></td>
                  <td style="width: 32%; text-align: right; padding: 2px 0.5mm 2px 0; font-family: monospace;">$50.00</td>
                </tr>
              </tbody>
            </table>
            <div class="solid-sep"></div>
            <div style="display: flex; justify-content: space-between; align-items: center; font-size: ${totalSz}; font-weight: 900; margin: 3px 0;">
              <span>TOTAL:</span>
              <span style="padding-right: 0.5mm; font-family: monospace;">$100.00</span>
            </div>
            <div style="display: flex; justify-content: space-between; font-size: ${totalSz}; font-weight: ${fontWt}; margin: 2px 0;">
              <span>RECIBIDO:</span><span style="padding-right: 0.5mm; font-family: monospace;">$100.00</span>
            </div>
            <div style="display: flex; justify-content: space-between; font-size: ${totalSz}; font-weight: ${fontWt}; margin: 2px 0;">
              <span>CAMBIO:</span><span style="padding-right: 0.5mm; font-family: monospace;">$0.00</span>
            </div>
            <div class="dashed-sep"></div>
            <p style="text-align: center; font-size: ${detailSz}; font-weight: 800; margin-top: 4px;">* GRACIAS POR SU COMPRA *</p>
            <div style="height: ${(localSettings.ticketFeedLines || 3) * 14}px;"></div>
          </div>
        </body>
      </html>
    `;

    if ((window as any).require && localSettings.ticketPrinterName) {
      try {
        const { ipcRenderer } = (window as any).require('electron');
        await ipcRenderer.invoke('print-ticket-html', {
          html: testHtml,
          deviceName: localSettings.ticketPrinterName,
          ticketWidth: localSettings.ticketWidth || '58mm',
          silent: true
        });
        setTestPrintFeedback(`✓ Ticket de prueba enviado a: ${localSettings.ticketPrinterName}`);
      } catch (e) {
        console.warn('Detalle al imprimir con electron:', e);
        let iframe = document.getElementById('pos-test-print-iframe') as HTMLIFrameElement;
        if (!iframe) {
          iframe = document.createElement('iframe');
          iframe.id = 'pos-test-print-iframe';
          iframe.style.position = 'fixed';
          iframe.style.right = '0';
          iframe.style.bottom = '0';
          iframe.style.width = '0';
          iframe.style.height = '0';
          iframe.style.border = '0';
          document.body.appendChild(iframe);
        }
        const doc = iframe.contentWindow?.document || iframe.contentDocument;
        if (doc) {
          doc.open();
          doc.write(testHtml);
          doc.close();
          setTimeout(() => { iframe.contentWindow?.print(); }, 250);
        }
        setTestPrintFeedback('✓ Diálogo de impresión abierto');
      }
    } else {
      let iframe = document.getElementById('pos-test-print-iframe') as HTMLIFrameElement;
      if (!iframe) {
        iframe = document.createElement('iframe');
        iframe.id = 'pos-test-print-iframe';
        iframe.style.position = 'fixed';
        iframe.style.right = '0';
        iframe.style.bottom = '0';
        iframe.style.width = '0';
        iframe.style.height = '0';
        iframe.style.border = '0';
        document.body.appendChild(iframe);
      }
      const doc = iframe.contentWindow?.document || iframe.contentDocument;
      if (doc) {
        doc.open();
        doc.write(testHtml);
        doc.close();
        setTimeout(() => { iframe.contentWindow?.print(); }, 250);
      }
      setTestPrintFeedback('✓ Diálogo de impresión abierto');
    }
    setTimeout(() => setTestPrintFeedback(null), 3500);
  };

  const handleSavePrinterSettings = () => {
    setSettings({
      nombreNegocio: localSettings.nombreNegocio,
      rfc: localSettings.rfc,
      eslogan: localSettings.eslogan,
      direccion: localSettings.direccion,
      telefono: localSettings.telefono,
      email: localSettings.email,
      ticketPrinterName: localSettings.ticketPrinterName,
      ticketFontFamily: localSettings.ticketFontFamily,
      ticketFontWeight: localSettings.ticketFontWeight,
      ticketTitleSize: localSettings.ticketTitleSize,
      ticketDetailSize: localSettings.ticketDetailSize,
      ticketFontSize: localSettings.ticketFontSize,
      ticketTotalSize: localSettings.ticketTotalSize,
      ticketWidth: localSettings.ticketWidth,
      ticketCharsPerLine: Number(localSettings.ticketCharsPerLine) || 32,
      ticketFeedLines: Number(localSettings.ticketFeedLines) || 3,
      ticketHeaderAlign: localSettings.ticketHeaderAlign || 'center',
      ticketWordWrap: localSettings.ticketWordWrap !== false,
      ticketShowLogo: localSettings.ticketShowLogo
    });
    alert(`✅ Configuración de Impresora y Ticket Guardada Exitosamente:

• Impresora: ${localSettings.ticketPrinterName || 'Predeterminada de Windows'}
• Rollo: ${localSettings.ticketWidth}
• Caracteres por Línea: ${localSettings.ticketCharsPerLine || 32}
• Alineación Encabezado/Logo: ${localSettings.ticketHeaderAlign === 'center' ? 'CENTRADO' : 'A LA IZQUIERDA'}
• Intensidad Negrita: ${localSettings.ticketFontWeight === 'black' ? 'NEGRITA FUERTE (900)' : 'NORMAL'}
• Bajar Renglón Automático: ${localSettings.ticketWordWrap !== false ? 'ACTIVADO' : 'DESACTIVADO'}
• Tamaño Título: ${localSettings.ticketTitleSize}
• Tamaño Datos Tienda: ${localSettings.ticketDetailSize}
• Tamaño Productos: ${localSettings.ticketFontSize}
• Tamaño Total/Cambio: ${localSettings.ticketTotalSize}`);
  };

  const handleSaveBusinessData = () => {
    setSettings({
      nombreNegocio: localSettings.nombreNegocio,
      rfc: localSettings.rfc,
      eslogan: localSettings.eslogan,
      direccion: localSettings.direccion,
      telefono: localSettings.telefono,
      email: localSettings.email
    });
    alert(`✅ Datos del Negocio Guardados Exitosamente:

• Nombre: ${localSettings.nombreNegocio || 'N/A'}
• RFC: ${localSettings.rfc || 'N/A'}
• Dirección: ${localSettings.direccion || 'N/A'}
• Teléfono: ${localSettings.telefono || 'N/A'}
• Slogan: ${localSettings.eslogan || 'N/A'}`);
  };

  const recentLogs = useLiveQuery(() => db.kardex.reverse().limit(15).toArray(), []) || [];


  // MIGRACIÓN TITAN POS (Lo usaremos para el botón "Restaurar Respaldo" si es Titan, o dejaremos que "Restaurar Respaldo" sea inteligente)

  
  const handleAutoFindMaster = async () => {
    setTestConnStatus('LOADING');
    setTestConnMsg('🔍 Buscando automáticamente la IP real de Caja 1 en la red local...');
    const res = await autoDiscoverMasterServer(true);
    if (res.found && res.hostPort) {
      setLocalSettings(prev => ({ ...prev, servidorIp: res.hostPort! }));
      setTestConnStatus('SUCCESS');
      setTestConnMsg(`✅ ¡Caja 1 encontrada y actualizada automáticamente! IP: ${res.hostPort} (${res.productsCount || 0} productos).`);
    } else {
      setTestConnStatus('ERROR');
      setTestConnMsg(`❌ ${res.message || 'No se detectó Caja 1 en la red. Verifica que la PC Principal esté encendida con NEXUS POS abierto.'}`);
    }
  };

  const handleTestConnection = async () => {
    const ip = (localSettings.servidorIp || '').trim();
    if (!ip) {
      await handleAutoFindMaster();
      return;
    }
    setTestConnStatus('LOADING');
    setTestConnMsg('Probando conexión con el Servidor de la Caja 1...');
    try {
      let cleanIp = ip.endsWith('/') ? ip.slice(0, -1) : ip;
      if (!cleanIp.includes(':')) cleanIp = `${cleanIp}:3008`;
      const baseUrl = cleanIp.startsWith('http') ? cleanIp : `http://${cleanIp}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      let res = await fetch(`${baseUrl}/api/health`, { signal: controller.signal }).catch(() => null);
      if (!res || !res.ok) {
        res = await fetch(`${baseUrl}/api/ping`, { signal: controller.signal }).catch(() => null);
      }
      clearTimeout(timer);
      if (!res || !res.ok) throw new Error(`HTTP ${res?.status || 'Error'}`);
      const data = await res.json();
      const netInfo = await getOwnLocalNetworkInfo();
      const hitEmptySelf = isPingFromSelf(data, netInfo.selfIps, cleanIp) && (Number(data.productsCount) || 0) === 0;
      if (hitEmptySelf) {
        setTestConnMsg('⚠️ Esa IP pertenece a esta misma PC secundaria. Buscando automáticamente la Caja 1...');
        const autoRes = await autoDiscoverMasterServer(true);
        if (autoRes.found && autoRes.hostPort) {
          setLocalSettings(prev => ({ ...prev, servidorIp: autoRes.hostPort! }));
          setTestConnStatus('SUCCESS');
          setTestConnMsg(`✅ ¡IP corregida automáticamente a Caja 1 (${autoRes.hostPort})! ${autoRes.productsCount || 0} productos disponibles.`);
          return;
        }
      }
      setTestConnStatus('SUCCESS');
      setTestConnMsg(`✅ ¡Conexión Exitosa! Servidor Caja 1 ONLINE${data.productsCount !== undefined ? ` (${data.productsCount} productos disponibles)` : ' y respondiendo'}.`);
    } catch (err: any) {
      setTestConnMsg(`🔄 ${ip} no respondió. Buscando si la Caja 1 cambió de IP...`);
      const autoRes = await autoDiscoverMasterServer(true);
      if (autoRes.found && autoRes.hostPort) {
        setLocalSettings(prev => ({ ...prev, servidorIp: autoRes.hostPort! }));
        setTestConnStatus('SUCCESS');
        setTestConnMsg(`✅ ¡Nueva IP detectada y actualizada automáticamente! Conectado a ${autoRes.hostPort} (${autoRes.productsCount || 0} productos).`);
        return;
      }
      setTestConnStatus('ERROR');
      setTestConnMsg(`❌ No se pudo conectar con ${ip} ni detectar otra Caja 1 en red. Verifica que la Caja 1 esté encendida, con NEXUS POS abierto y en la misma red Wi-Fi/LAN.`);
    }
  };

  const handleSyncCatalogFromMaster = async () => {
    let ip = (localSettings.servidorIp || '').trim();
    if (!ip) {
      const autoRes = await autoDiscoverMasterServer(true);
      if (!autoRes.found || !autoRes.hostPort) {
        alert('Ingresa la dirección IP de la Caja 1 Principal o verifica que esté encendida.');
        return;
      }
      ip = autoRes.hostPort;
      setLocalSettings(prev => ({ ...prev, servidorIp: ip }));
    }
    if (!window.confirm(`¿Deseas descargar y sincronizar el catálogo de productos desde la Caja 1 (${ip})?`)) return;
    setSyncProdsStatus('LOADING');
    setSyncProdsMsg('Descargando catálogo maestro desde la Caja 1...');
    try {
      let cleanIp = ip.endsWith('/') ? ip.slice(0, -1) : ip;
      if (!cleanIp.includes(':')) cleanIp = `${cleanIp}:3008`;
      let baseUrl = cleanIp.startsWith('http') ? cleanIp : `http://${cleanIp}`;
      let prods: any = null;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        const res = await fetch(`${baseUrl}/api/get-master-db`, { signal: controller.signal });
        clearTimeout(timer);
        if (res.ok) prods = await res.json();
      } catch {}

      if (!Array.isArray(prods) || prods.length === 0) {
        setSyncProdsMsg('🔄 Buscando automáticamente si Caja 1 cambió de IP...');
        const autoRes = await autoDiscoverMasterServer(true);
        if (autoRes.found && autoRes.hostPort) {
          ip = autoRes.hostPort;
          setLocalSettings(prev => ({ ...prev, servidorIp: ip }));
          baseUrl = `http://${ip}`;
          const controller2 = new AbortController();
          const timer2 = setTimeout(() => controller2.abort(), 10000);
          const res2 = await fetch(`${baseUrl}/api/get-master-db`, { signal: controller2.signal });
          clearTimeout(timer2);
          if (!res2.ok) throw new Error(`HTTP ${res2.status}`);
          prods = await res2.json();
        }
      }

      if (!Array.isArray(prods) || prods.length === 0) {
        setSyncProdsStatus('ERROR');
        setSyncProdsMsg('⚠️ La Caja 1 no devolvió productos en su catálogo.');
        return;
      }
      await db.products.bulkPut(prods.map((p: any) => ({
        ...p,
        id: p.id ? Number(p.id) : undefined,
        stock: p.stock !== undefined ? Number(p.stock) : 0,
        price: Number(p.price) || 0,
        cost: Number(p.cost) || 0
      })));
      setSyncProdsStatus('SUCCESS');
      setSyncProdsMsg(`✅ ¡Catálogo Sincronizado desde ${ip}! Se descargaron y actualizaron ${prods.length} productos.`);
    } catch (err: any) {
      setSyncProdsStatus('ERROR');
      setSyncProdsMsg(`❌ Error al sincronizar catálogo: ${err.message || 'Verifica la IP de la Caja 1'}.`);
    }
  };

  const handleSaveNetworkBoxSettings = () => {
    setSettings({
      cajaNombre: localSettings.cajaNombre,
      rolCaja: localSettings.rolCaja,
      servidorIp: localSettings.servidorIp
    });
    alert(`✅ Configuración de Caja y Red Guardada Exitosamente:\n\n• Terminal: ${localSettings.cajaNombre}\n• Rol: ${localSettings.rolCaja === 'PRINCIPAL' ? '👑 Servidor Maestro (Caja 1)' : '💻 Caja Secundaria (Satélite)'}\n• IP Servidor Principal: ${localSettings.servidorIp}`);
  };

  const handleRestablecerTodo = async () => {
    if (window.confirm("¿ESTÁS SEGURO? ESTO BORRARÁ TODA LA BASE DE DATOS. SE GUARDARÁ UN RESPALDO ANTES DE BORRAR.")) {
      try {
        const data = await buildBackup();
        downloadBackupFile(data);
        await backupToDisk();
      } catch (e) {
        if (!window.confirm('No se pudo crear el respaldo previo. ¿Borrar de todos modos?')) return;
      }
      await Promise.all([db.products, db.clients, db.providers, db.tickets, db.kardex, db.cortes, db.turnos].map(t => t.clear()));
      alert("SISTEMA RESTABLECIDO. EL RESPALDO PREVIO FUE DESCARGADO Y GUARDADO.");
      window.location.reload();
    }
  };

  const handleSmartRestore = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsMigrating(true);
    setMigrationMsg('Analizando archivo de respaldo (esto puede tardar unos segundos con archivos grandes)...');
    
    const reader = new FileReader();
    reader.onload = async (event) => {
      try {
        const text = event.target?.result as string;
        const parsedData = JSON.parse(text);
        
        // 1. Detectar si es TITAN
        if (parsedData.data && parsedData.data.products) {
          
          setMigrationMsg('Mapeando categorías y proveedores...');
          const categoryIdToName = new Map<string, string>();
          if (Array.isArray(parsedData.data.categories)) {
            for (const cat of parsedData.data.categories) {
              if (cat.id !== undefined && cat.name) {
                categoryIdToName.set(String(cat.id), String(cat.name).trim());
              }
            }
          }

          const existingProducts = await db.products.toArray();
          const skuToId = new Map(existingProducts.map(p => [p.sku.toLowerCase(), p.id]));
          const nameToId = new Map(existingProducts.map(p => [p.name.trim().toUpperCase(), p.id]));
          
          const existingClients = await db.clients.toArray();
          const clientNameToId = new Map(existingClients.map(c => [String(c.name).trim().toUpperCase(), c.id]));
          
          const existingProviders = await db.providers.toArray();
          const providerNameToId = new Map(existingProviders.map(p => [String(p.name).trim().toUpperCase(), p.id]));
          const providerIdToName = new Map<string, string>();

          // Procesar proveedores PRIMERO para resolver IDs numéricos como 33 -> "AGUA CIEL / COCA COLA"
          if (Array.isArray(parsedData.data.suppliers)) {
            setMigrationMsg('Actualizando catálogo de proveedores...');
            for (const s of parsedData.data.suppliers) {
              const provName = String(s.name || s.company || 'Proveedor Migrado').trim().toUpperCase();
              const existingId = providerNameToId.get(provName);
              const savedId = await db.providers.put({
                ...(existingId ? { id: existingId } : {}),
                name: provName,
                company: s.company || provName,
                phone: s.phone || '',
                email: s.email || '',
                contact: s.contact_name || s.contact || '',
                address: s.address || '',
                rfc: s.rfc || ''
              });
              providerNameToId.set(provName, savedId);
              if (s.id !== undefined && s.id !== null) {
                providerIdToName.set(String(s.id), provName);
              }
              providerIdToName.set(provName, provName);
            }
          }

          // Procesar productos en lotes
          if (Array.isArray(parsedData.data.products)) {
            const rawProds = parsedData.data.products;
            setMigrationMsg(`Sincronizando ${rawProds.length} productos...`);
            const BATCH_SIZE = 500;
            for (let i = 0; i < rawProds.length; i += BATCH_SIZE) {
              const chunk = rawProds.slice(i, i + BATCH_SIZE);
              const productsBatch = [];
              for (const p of chunk) {
                const finalSku = String(p.sku || p.barcode || String(p.id)).trim();
                const nameUpper = String(p.name || '').trim().toUpperCase();
                if (!nameUpper) continue;

                const existingId = skuToId.get(finalSku.toLowerCase()) || nameToId.get(nameUpper);

                const rawSupp = String(p.supplier_id || p.supplier_name || p.supplier || '').trim();
                const resolvedSupplier = providerIdToName.get(rawSupp) || (isNaN(Number(rawSupp)) && rawSupp ? rawSupp.toUpperCase() : 'GENERAL');

                let categoryClean = categoryIdToName.get(String(p.category_id)) || String(p.category || p.departamento || '').trim();
                if (!categoryClean || !isNaN(Number(categoryClean))) {
                  categoryClean = 'General';
                }

                const altSet = new Set<string>();
                if (p.barcode && String(p.barcode).trim() !== finalSku) {
                  altSet.add(String(p.barcode).trim());
                }
                if (p.alias) {
                  String(p.alias).split(',').forEach(a => {
                    const cleanA = a.trim();
                    if (cleanA && cleanA !== finalSku) altSet.add(cleanA);
                  });
                }
                const altArray = Array.from(altSet);
                const b2 = altArray.length > 0 ? altArray.join(', ') : undefined;

                productsBatch.push({
                  ...(existingId ? { id: existingId } : {}),
                  sku: finalSku,
                  name: nameUpper,
                  category: categoryClean,
                  supplier_id: resolvedSupplier,
                  price: parseFloat(p.price) || 0,
                  cost: parseFloat(p.cost) || 0,
                  stock: parseFloat(p.stock) || 0,
                  unit_measure: p.unit_measure || 'PZA',
                  min_stock: parseFloat(p.min_stock) || 1,
                  max_stock: parseFloat(p.max_stock) || 10,
                  status: 'ACTIVO',
                  description: p.description || nameUpper,
                  promo_qty: parseFloat(p.promoQty || p.promo_qty) || undefined,
                  promo_price: parseFloat(p.promoPrice || p.promo_price) || undefined,
                  barcode2: b2
                });
              }
              await db.products.bulkPut(productsBatch);
              await new Promise(r => setTimeout(r, 0));
            }
          }

          // Procesar clientes
          if (Array.isArray(parsedData.data.clients)) {
            setMigrationMsg('Actualizando clientes y monederos...');
            const clients = parsedData.data.clients.map((c: any) => {
              const existingId = clientNameToId.get(String(c.name).trim().toUpperCase());
              return {
                ...(existingId ? { id: existingId } : {}),
                name: c.name,
                phone: c.phone || '',
                email: c.email || '',
                type: c.type || 'General',
                monedero: parseFloat(c.monedero) || 0,
                credito: parseFloat(c.credito) || 0,
                monederoCode: c.monederoCode || ''
              };
            });
            await db.clients.bulkPut(clients);
          }

          // Procesar ventas en lotes (batch size = 500) para evitar timeouts en archivos de 30,000+ tickets
          if (Array.isArray(parsedData.data.sales)) {
            const rawSales = parsedData.data.sales;
            const totalSalesCount = rawSales.length;
            const BATCH_SIZE = 500;

            for (let i = 0; i < totalSalesCount; i += BATCH_SIZE) {
              const chunk = rawSales.slice(i, i + BATCH_SIZE);
              const ticketBatch = chunk.map((s: any) => {
                let cartItems = [];
                try {
                  cartItems = typeof s.items === 'string' ? JSON.parse(s.items) : (s.items || []);
                } catch(e) {}

                const normalizedItems = cartItems.map((item: any) => ({
                  id: item.product_id || item.id || crypto.randomUUID(),
                  sku: item.sku || String(item.product_id || ''),
                  name: item.product_name || item.name || 'Producto Migrado',
                  price: parseFloat(item.price) || 0,
                  cost: parseFloat(item.cost) || 0,
                  cartQty: parseFloat(item.qty || item.cartQty) || 1,
                  lineTotal: parseFloat(item.subtotal || item.total) || ((parseFloat(item.price) || 0) * (parseFloat(item.qty || item.cartQty) || 1))
                }));

                let dateFormatted = new Date().toISOString();
                if (s.date) {
                  const d = typeof s.date === 'number' ? new Date(s.date) : new Date(s.date);
                  if (!isNaN(d.getTime())) dateFormatted = d.toISOString();
                }

                let met = String(s.payment_method || 'EFECTIVO').toUpperCase();
                if (met === 'CASH') met = 'EFECTIVO';
                else if (met === 'CARD') met = 'TARJETA';
                else if (met === 'TRANSFER') met = 'TRANSFERENCIA';
                else if (met === 'CREDIT') met = 'CRÉDITO';

                return {
                  id: s.id ? String(s.id) : `tkt-${dateFormatted}-${s.total}`.replace(/[^a-zA-Z0-9-]/g, ''),
                  folio: typeof s.id === 'number' ? s.id : parseInt(String(s.id).replace(/\D/g, '')) || undefined,
                  date: dateFormatted,
                  total: parseFloat(s.total) || 0,
                  paymentMethod: met,
                  items: normalizedItems,
                  clientName: s.client_name || 'PUBLICO GENERAL',
                  status: 'COMPLETADO',
                  monedero_earned: 0
                };
              });

              await db.tickets.bulkPut(ticketBatch);
              const processed = Math.min(totalSalesCount, i + BATCH_SIZE);
              const pct = Math.round((processed / totalSalesCount) * 100);
              setMigrationMsg(`Importando ventas: ${processed.toLocaleString()} / ${totalSalesCount.toLocaleString()} (${pct}%)...`);
              await new Promise(r => setTimeout(r, 5));
            }
          }

          // Procesar Cortes de Caja (cash_cuts)
          if (Array.isArray(parsedData.data.cash_cuts)) {
            setMigrationMsg('Sincronizando cortes de caja...');
            const cortesBatch = parsedData.data.cash_cuts.map((c: any) => ({
              ...(c.id ? { id: typeof c.id === 'number' ? c.id : undefined } : {}),
              date: c.date ? new Date(c.date).toISOString() : new Date().toISOString(),
              fondoInicial: parseFloat(c.initial_fund || c.fondo_inicial) || 0,
              ventasEfectivo: parseFloat(c.cash_sales || c.ventas_efectivo) || 0,
              ventasTarjeta: parseFloat(c.card_sales || c.ventas_tarjeta) || 0,
              ventasTransferencia: parseFloat(c.transfer_sales || c.ventas_transferencia) || 0,
              totalVentas: parseFloat(c.total_sales || c.total_ventas) || 0,
              totalFisico: parseFloat(c.physical_total || c.total_fisico) || 0,
              ticketsCount: parseFloat(c.tickets_count) || 0
            }));
            await db.cortes.bulkPut(cortesBatch);
          }

          // Procesar Compras / Entradas de Inventario (purchases, compras, inventory_movements, kardex, entradas)
          const kardexBatch: any[] = [];
          const comprasBatch: any[] = [];

          const rawPurchases = parsedData.data.purchases || parsedData.data.compras || parsedData.purchases || parsedData.compras || [];
          if (Array.isArray(rawPurchases) && rawPurchases.length > 0) {
            setMigrationMsg('Sincronizando entradas de mercancía y compras...');
            for (const pur of rawPurchases) {
              let dateStr = new Date().toISOString().split('T')[0];
              if (pur.date || pur.fecha || pur.created_at) {
                const d = new Date(pur.date || pur.fecha || pur.created_at);
                if (!isNaN(d.getTime())) dateStr = d.toISOString().split('T')[0];
              }

              const rawSupp = String(pur.supplier_name || pur.supplier || pur.provider || pur.supplier_id || '').trim();
              const resolvedSupp = providerIdToName.get(rawSupp) || (isNaN(Number(rawSupp)) && rawSupp ? rawSupp.toUpperCase() : 'GENERAL');
              const folioStr = String(pur.folio || pur.id || `COMP-${Date.now()}`);

              let itemsArr: any[] = [];
              if (Array.isArray(pur.items)) {
                itemsArr = pur.items;
              } else if (typeof pur.items === 'string') {
                try { itemsArr = JSON.parse(pur.items); } catch(e) {}
              }

              if (itemsArr.length > 0) {
                for (const item of itemsArr) {
                  const itemSku = String(item.sku || item.barcode || item.product_id || '').trim();
                  const itemName = String(item.name || item.product_name || 'PRODUCTO MIGRADO').trim().toUpperCase();
                  const qty = parseFloat(item.qty || item.quantity || item.cantidad) || 1;
                  const cost = parseFloat(item.cost || item.costo || item.price) || 0;
                  const total = parseFloat(item.total || item.subtotal) || (qty * cost);

                  kardexBatch.push({
                    fecha: dateStr,
                    tipo: 'ENTRADA',
                    sku: itemSku,
                    productName: itemName,
                    cantidad: qty,
                    costo: cost,
                    precio: parseFloat(item.price || item.precio) || cost,
                    total: total,
                    folio: folioStr,
                    proveedor: resolvedSupp
                  });
                }

                comprasBatch.push({
                  folio: folioStr,
                  date: dateStr,
                  provider: resolvedSupp,
                  items: itemsArr,
                  subtotal: parseFloat(pur.subtotal) || parseFloat(pur.total) || 0,
                  total: parseFloat(pur.total) || 0
                });
              } else if (pur.sku || pur.product_name || pur.productName || pur.name) {
                const qty = parseFloat(pur.qty || pur.quantity || pur.cantidad) || 1;
                const cost = parseFloat(pur.cost || pur.costo) || 0;
                kardexBatch.push({
                  fecha: dateStr,
                  tipo: 'ENTRADA',
                  sku: String(pur.sku || '').trim(),
                  productName: String(pur.product_name || pur.productName || pur.name || '').trim().toUpperCase(),
                  cantidad: qty,
                  costo: cost,
                  precio: parseFloat(pur.price || pur.precio) || cost,
                  total: parseFloat(pur.total) || (qty * cost),
                  folio: folioStr,
                  proveedor: resolvedSupp
                });
              }
            }
          }

          const rawMovements = parsedData.data.inventory_movements || parsedData.data.kardex || parsedData.data.entradas || parsedData.inventory_movements || parsedData.kardex || parsedData.entradas || [];
          if (Array.isArray(rawMovements) && rawMovements.length > 0) {
            setMigrationMsg('Sincronizando movimientos de inventario...');
            for (const mov of rawMovements) {
              let dateStr = new Date().toISOString().split('T')[0];
              if (mov.fecha || mov.date || mov.created_at) {
                const d = new Date(mov.fecha || mov.date || mov.created_at);
                if (!isNaN(d.getTime())) dateStr = d.toISOString().split('T')[0];
              }
              const rawSupp = String(mov.proveedor || mov.supplier || mov.provider || '').trim();
              const resolvedSupp = providerIdToName.get(rawSupp) || (isNaN(Number(rawSupp)) && rawSupp ? rawSupp.toUpperCase() : 'GENERAL');
              
              let rawTipo = String(mov.tipo || mov.type || 'ENTRADA').toUpperCase();
              if (rawTipo === 'IN' || rawTipo === 'PURCHASE' || rawTipo === 'COMPRA') rawTipo = 'ENTRADA';
              else if (rawTipo === 'OUT' || rawTipo === 'WASTE' || rawTipo === 'LOSS') rawTipo = 'MERMA';
              else if (rawTipo === 'RETURN') rawTipo = 'DEVOLUCION';

              const qty = parseFloat(mov.cantidad || mov.qty || mov.quantity) || 1;
              const cost = parseFloat(mov.costo || mov.cost) || 0;

              kardexBatch.push({
                fecha: dateStr,
                tipo: rawTipo,
                sku: String(mov.sku || mov.barcode || '').trim(),
                productName: String(mov.productName || mov.product_name || mov.name || 'PRODUCTO MIGRADO').trim().toUpperCase(),
                cantidad: qty,
                costo: cost,
                precio: parseFloat(mov.precio || mov.price) || cost,
                total: parseFloat(mov.total) || (qty * cost),
                folio: String(mov.folio || mov.id || ''),
                proveedor: resolvedSupp
              });
            }
          }

          if (kardexBatch.length > 0) {
            await db.kardex.bulkPut(kardexBatch);
          }
          if (comprasBatch.length > 0) {
            await db.compras.bulkPut(comprasBatch);
          }

          setMigrationMsg('¡Respaldo TITAN sincronizado y actualizado con éxito sin duplicar!');
          setTimeout(() => {
            setIsMigrating(false);
            setMigrationMsg('');
          }, 3000);
          return;
        }

        // 2. Si es formato NEXUS (Copia directa)
        if (parsedData.version && parsedData.type === 'nexus_backup') {
          setMigrationMsg('Formato NEXUS detectado. Restaurando...');
          await restoreBackup(parsedData, false);
          
          setMigrationMsg('¡Restauración completa!');
          setTimeout(() => {
            setIsMigrating(false);
            setMigrationMsg('');
          }, 3000);
        } else {
          throw new Error("Formato no reconocido");
        }
      } catch (err) {
        console.error(err);
        setMigrationMsg('Error: El archivo no es un respaldo válido de TITAN o NEXUS.');
        setTimeout(() => setIsMigrating(false), 3000);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };
  
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoMsg, setLogoMsg] = useState('');

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      try {
        setLogoUploading(true);
        const compressed = await compressImageFile(file, 350, 350, 0.85);
        setLocalSettings(prev => ({ ...prev, logo: compressed }));
        setSettings({ logo: compressed });
        setLogoMsg('✅ ¡Logo guardado exitosamente!');
        setTimeout(() => setLogoMsg(''), 4000);
      } catch (err: any) {
        alert('Error al procesar la imagen: ' + (err.message || 'Formato no válido'));
      } finally {
        setLogoUploading(false);
      }
    }
    e.target.value = '';
  };

  const removeLogo = () => {
    setLocalSettings(prev => ({ ...prev, logo: '' }));
    setSettings({ logo: '' });
  };

  const downloadManualBackup = async () => {
    downloadBackupFile(await buildBackup());
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-[#0b1120] text-slate-200 overflow-y-auto custom-scrollbar p-8">
      
      {/* HEADER TIPO VIEJO DISEÑO */}
      <div className="mb-8">
        <h2 className="font-black text-3xl tracking-wider text-white">13. PANEL DE <span className="text-white">CONTROL</span></h2>
        <p className="text-slate-400 text-xs tracking-widest mt-1">PERSONALIZA TU TERMINAL Y GESTIONA TUS DATOS.</p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 w-full">
        
        {/* COLUMNA IZQUIERDA */}
        <div className="space-y-6">
          {/* MIGRACIÓN TITAN */}
          <div className="bg-blue-900/10 border border-blue-900/30 rounded-3xl p-6 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-64 h-64 bg-blue-600/5 rounded-full blur-3xl -mr-20 -mt-20"></div>
            <div className="flex justify-between items-start relative z-10">
              <div className="flex gap-4">
                <div className="w-14 h-14 bg-blue-900/50 rounded-2xl flex items-center justify-center border border-blue-500/30 shrink-0">
                  <Server className="w-6 h-6 text-blue-400" />
                </div>
                <div>
                  <h3 className="text-lg font-black text-white uppercase tracking-widest">Migrador Inteligente TITAN POS</h3>
                  <p className="text-slate-400 text-xs mt-1 mb-4 leading-relaxed max-w-md">
                    Carga tus respaldos viejos en formato JSON de Titan. El motor convertirá el catálogo completo (con promos y códigos) y tus ventas.
                  </p>
                  <input type="file" ref={fileInputRef} className="hidden" accept=".json" onChange={handleSmartRestore} />
                  <button onClick={() => fileInputRef.current?.click()} disabled={isMigrating} className="bg-[#2a68ff] hover:bg-[#1a55e6] text-white px-6 py-3 rounded-xl font-black text-[10px] uppercase shadow-lg shadow-blue-600/20 transition-colors flex items-center gap-2">
                    <UploadCloud className="w-4 h-4" /> {isMigrating ? migrationMsg : 'SUBIR RESPALDO TITAN (.JSON)'}
                  </button>
                </div>
              </div>
            </div>
          </div>

          
          {/* SINCRONIZACIÓN Y RED LOCAL MULTI-CAJA (1 A 10) */}
          <div className="bg-gradient-to-br from-[#0c1427] to-[#080d1a] border border-blue-500/30 rounded-3xl p-6 relative overflow-hidden shadow-2xl">
            <div className="flex items-center justify-between mb-6 relative z-10">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 bg-blue-600/20 border border-blue-500/40 rounded-xl flex items-center justify-center">
                  <Server className="text-blue-400 w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-white text-base tracking-wide uppercase">RED LOCAL Y CAJAS (CAJAS 1 A 10)</h3>
                  <p className="text-slate-400 text-xs">Asigna la terminal física de esta PC y su rol en la red del negocio</p>
                </div>
              </div>
              <span className={`text-[10px] font-black px-3 py-1 rounded-full border ${
                localSettings.rolCaja === 'PRINCIPAL' 
                  ? 'bg-amber-500/10 border-amber-500/40 text-amber-400' 
                  : 'bg-blue-500/10 border-blue-500/40 text-blue-400'
              }`}>
                {localSettings.rolCaja === 'PRINCIPAL' ? '👑 SERVIDOR CENTRAL' : '💻 CAJA SATÉLITE'}
              </span>
            </div>

            {/* SELECTOR DE CAJA Y ROL */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
              <div>
                <label className="text-[10px] font-black text-blue-400 uppercase tracking-widest block mb-2">
                  CAJA ACTIVA EN ESTA COMPUTADORA
                </label>
                <select
                  value={localSettings.cajaNombre}
                  onChange={(e) => {
                    const val = e.target.value;
                    setLocalSettings(prev => ({ ...prev, cajaNombre: val }));
                    setSettings({ cajaNombre: val });
                  }}
                  className="w-full bg-[#050b14] border border-nexus-700 text-white px-4 py-3 rounded-xl font-black text-sm focus:border-blue-500 outline-none cursor-pointer"
                >
                  <option value="CAJA 1 - PRINCIPAL">CAJA 1 - PRINCIPAL</option>
                  <option value="CAJA 2">CAJA 2</option>
                  <option value="CAJA 3">CAJA 3</option>
                  <option value="CAJA 4">CAJA 4</option>
                  <option value="CAJA 5">CAJA 5</option>
                  <option value="CAJA 6">CAJA 6</option>
                  <option value="CAJA 7">CAJA 7</option>
                  <option value="CAJA 8">CAJA 8</option>
                  <option value="CAJA 9">CAJA 9</option>
                  <option value="CAJA 10">CAJA 10</option>
                </select>
                <p className="text-[9px] text-slate-500 mt-1.5">* Nombre que figurará en los tickets y reportes de corte (se guarda de inmediato).</p>
              </div>

              <div>
                <label className="text-[10px] font-black text-blue-400 uppercase tracking-widest block mb-2">
                  ROL DE OPERACIÓN EN LA RED
                </label>
                <select
                  value={localSettings.rolCaja}
                  onChange={(e) => {
                    const val = e.target.value as any;
                    setLocalSettings(prev => ({ ...prev, rolCaja: val }));
                    setSettings({ rolCaja: val });
                  }}
                  className="w-full bg-[#050b14] border border-nexus-700 text-yellow-400 px-4 py-3 rounded-xl font-black text-sm focus:border-blue-500 outline-none cursor-pointer"
                >
                  <option value="PRINCIPAL">👑 CAJA 1: SERVIDOR MAESTRO (CENTRAL)</option>
                  <option value="SECUNDARIA">💻 CAJA 2 A 10: SATÉLITE SECUNDARIA</option>
                </select>
                <p className="text-[9px] text-slate-500 mt-1.5">* Define si esta máquina almacena la base central o se enlaza a ella.</p>
              </div>
            </div>

            {/* PANEL CONDICIONAL SEGÚN EL ROL */}
            {localSettings.rolCaja === 'PRINCIPAL' ? (
              <div className="bg-[#050b14]/70 border border-emerald-500/30 rounded-2xl p-4 mb-4">
                <div className="flex items-center gap-2 mb-2">
                  <Radio className="w-4 h-4 text-emerald-400 animate-pulse" />
                  <span className="text-xs font-black text-emerald-400 uppercase tracking-wider">
                    SERVIDOR MAESTRO ACTIVO (PUERTO LOCAL :3008)
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  Esta computadora hospeda la <strong>Base de Datos Central</strong>. Las cajas secundarias (Caja 2 a 10) y los celulares Android se conectarán a la dirección IP de esta PC en el puerto <strong>:3008</strong>.
                </p>
                <div className="mt-3 bg-emerald-950/60 border border-emerald-800/50 p-3 rounded-xl">
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[10px] text-emerald-400 font-black uppercase tracking-wider">
                      📡 DIRECCIÓN IP DETECTADA DE ESTA CAJA 1:
                    </span>
                    {detectedLocalIps.length > 0 && (
                      <button
                        type="button"
                        onClick={() => {
                          const ipStr = `${detectedLocalIps[0]}:3008`;
                          navigator.clipboard.writeText(ipStr);
                          alert(`¡IP ${ipStr} copiada al portapapeles!\n\nEscríbela en las Cajas 2 a 10 y celulares.`);
                        }}
                        className="bg-emerald-600/40 hover:bg-emerald-600 text-emerald-200 hover:text-white px-2.5 py-1 rounded-lg text-[10px] font-black transition-all cursor-pointer"
                      >
                        Copiar IP
                      </button>
                    )}
                  </div>
                  {detectedLocalIps.length > 0 ? (
                    <div className="space-y-1">
                      {detectedLocalIps.map(ip => (
                        <div key={ip} className="font-mono font-black text-sm text-white bg-black/40 px-3 py-1.5 rounded-lg border border-emerald-900 flex justify-between items-center">
                          <span>http://{ip}:3008</span>
                          <span className="text-[10px] text-emerald-400 font-bold">PUERTO :3008</span>
                        </div>
                      ))}
                      <p className="text-[9px] text-emerald-400/80 mt-1">
                        * En tus otras computadoras (Caja 2 a 10) o en la app del celular, escribe esta IP para conectarte a esta Caja 1.
                      </p>
                    </div>
                  ) : (
                    <div className="font-mono text-xs text-slate-300 flex items-center justify-between">
                      <span>Cargando IPs locales... o escribe en CMD <code>ipconfig</code></span>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="bg-[#050b14]/70 border border-blue-500/30 rounded-2xl p-4 mb-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Wifi className="w-4 h-4 text-blue-400" />
                    <span className="text-xs font-black text-blue-400 uppercase tracking-wider">
                      CONEXIÓN A CAJA 1 (SERVIDOR CENTRAL)
                    </span>
                  </div>
                  <span className="text-[9px] bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-full font-black uppercase">
                    🔄 AUTO-IP ACTIVO
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  Escribe la dirección IP de la <strong>Caja 1 Principal</strong> o presiona <strong>Buscar Caja 1 Auto</strong>. Si el módem cambia la IP, esta caja la detectará y actualizará automáticamente.
                </p>
                <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1">
                    IP DE LA CAJA 1 (CON PUERTO :3008):
                  </label>
                  <input
                    type="text"
                    value={localSettings.servidorIp}
                    onChange={(e) => {
                      const val = e.target.value;
                      setLocalSettings(prev => ({ ...prev, servidorIp: val }));
                      setSettings({ servidorIp: val });
                    }}
                    placeholder="192.168.100.38:3008"
                    className="w-full bg-[#030712] border border-nexus-700 text-emerald-400 font-mono font-black text-sm px-4 py-2.5 rounded-xl focus:border-blue-500 outline-none"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={handleAutoFindMaster}
                    disabled={testConnStatus === 'LOADING'}
                    className="bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 py-2.5 px-3 rounded-xl font-black text-[11px] uppercase tracking-wider flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <Radio className={`w-3.5 h-3.5 ${testConnStatus === 'LOADING' ? 'animate-pulse' : ''}`} />
                    Buscar Caja 1 Auto
                  </button>

                  <button
                    type="button"
                    onClick={handleTestConnection}
                    disabled={testConnStatus === 'LOADING'}
                    className="bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/40 text-blue-300 py-2.5 px-3 rounded-xl font-black text-[11px] uppercase tracking-wider flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <Search className="w-3.5 h-3.5" />
                    {testConnStatus === 'LOADING' ? 'Probando...' : 'Probar Conexión'}
                  </button>

                  <button
                    type="button"
                    onClick={handleSyncCatalogFromMaster}
                    disabled={syncProdsStatus === 'LOADING'}
                    className="bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 py-2.5 px-3 rounded-xl font-black text-[11px] uppercase tracking-wider flex items-center justify-center gap-2 transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncProdsStatus === 'LOADING' ? 'animate-spin' : ''}`} />
                    {syncProdsStatus === 'LOADING' ? 'Descargando...' : 'Sincronizar Catálogo'}
                  </button>
                </div>

                {testConnStatus !== 'IDLE' && (
                  <div className={`p-2.5 rounded-xl text-xs font-bold ${
                    testConnStatus === 'SUCCESS' ? 'bg-emerald-950/60 border border-emerald-700/50 text-emerald-300' : 'bg-red-950/60 border border-red-700/50 text-red-300'
                  }`}>
                    {testConnMsg}
                  </div>
                )}

                {syncProdsStatus !== 'IDLE' && (
                  <div className={`p-2.5 rounded-xl text-xs font-bold ${
                    syncProdsStatus === 'SUCCESS' ? 'bg-emerald-950/60 border border-emerald-700/50 text-emerald-300' : 'bg-red-950/60 border border-red-700/50 text-red-300'
                  }`}>
                    {syncProdsMsg}
                  </div>
                )}
              </div>
            )}

            {/* BOTÓN GUARDAR CONFIGURACIÓN DE RED Y CAJA */}
            <button
              type="button"
              onClick={handleSaveNetworkBoxSettings}
              className="w-full bg-[#2a68ff] hover:bg-[#1a55e6] text-white py-3.5 rounded-xl font-black text-xs uppercase tracking-widest shadow-lg shadow-blue-600/20 transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <Save className="w-4 h-4" /> GUARDAR AJUSTES DE CAJA Y RED
            </button>
          </div>

          {/* DATOS DEL NEGOCIO */}
          <div className="bg-nexus-900/30 border border-nexus-800 rounded-3xl p-6">
            <div className="mb-6">
               <h3 className="font-black text-white text-xl tracking-widest">DATOS DEL NEGOCIO</h3>
               <p className="text-slate-400 text-xs">Información general y configuración de pagos</p>
            </div>
            
            <div className="flex gap-8">
              <div className="flex-1 space-y-4">
                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-2">NOMBRE COMERCIAL (TÍTULO DE LA TIENDA)</label>
                  <input type="text" value={localSettings.nombreNegocio || ''} onChange={e=>setLocalSettings({...localSettings, nombreNegocio: e.target.value})} placeholder="Ej. MI TIENDITA 'MISCELANEA BRIT'" className="w-full bg-[#0b1120] border border-nexus-700 text-white px-4 py-3 rounded-xl font-bold outline-none focus:border-blue-500" />
                </div>
                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-2">IDENTIFICACIÓN FISCAL / RFC</label>
                  <input type="text" value={localSettings.rfc || ''} onChange={e=>setLocalSettings({...localSettings, rfc: e.target.value})} placeholder="Ej. MBOJ850401910" className="w-full bg-[#0b1120] border border-nexus-700 text-white px-4 py-3 rounded-xl font-bold outline-none focus:border-blue-500" />
                </div>
                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-2">SLOGAN / FRASE DEL TICKET</label>
                  <input type="text" value={localSettings.eslogan || ''} onChange={e=>setLocalSettings({...localSettings, eslogan: e.target.value})} placeholder="Ej. TU TIENDA DE CONFIANZA" className="w-full bg-[#0b1120] border border-nexus-700 text-white px-4 py-3 rounded-xl font-bold outline-none focus:border-blue-500" />
                </div>
                <div>
                  <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-2">DIRECCIÓN FÍSICA / UBICACIÓN (IMPRESA EN TICKET)</label>
                  <input type="text" value={localSettings.direccion || ''} onChange={e=>setLocalSettings({...localSettings, direccion: e.target.value})} placeholder="Ej. AV. 16 DE SEPTIEMBRE 903, COL. BIENESTAR SOCIAL, TUXTLA GTZ" className="w-full bg-[#0b1120] border border-nexus-700 text-white px-4 py-3 rounded-xl font-bold outline-none focus:border-blue-500" />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-2">TELÉFONO DE CONTACTO</label>
                    <input type="text" value={localSettings.telefono || ''} onChange={e=>setLocalSettings({...localSettings, telefono: e.target.value})} placeholder="Ej. 9612709041" className="w-full bg-[#0b1120] border border-nexus-700 text-white px-4 py-3 rounded-xl font-bold outline-none focus:border-blue-500" />
                  </div>
                  <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-2">CORREO ELECTRÓNICO (OPCIONAL)</label>
                    <input type="email" value={localSettings.email || ''} onChange={e=>setLocalSettings({...localSettings, email: e.target.value})} placeholder="Ej. contacto@tienda.com" className="w-full bg-[#0b1120] border border-nexus-700 text-white px-4 py-3 rounded-xl font-bold outline-none focus:border-blue-500" />
                  </div>
                </div>

                <div className="pt-2 flex items-center gap-4">
                  <button
                    type="button"
                    onClick={handleSaveBusinessData}
                    className="py-3 px-6 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-black text-xs uppercase tracking-widest flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/30 active:scale-95 transition-all cursor-pointer"
                  >
                    <Save className="w-4 h-4" /> GUARDAR DATOS DEL NEGOCIO
                  </button>

                  <div className="inline-flex items-center gap-2 bg-emerald-900/20 border border-emerald-900/50 text-emerald-500 px-4 py-2.5 rounded-xl text-xs font-black uppercase tracking-widest">
                    <div className="w-2 h-2 bg-emerald-500 rounded-full"></div> MODO ESCRITORIO
                  </div>
                </div>
              </div>

              {/* LOGO BOX */}
              <div className="w-44 shrink-0 flex flex-col items-center p-3 bg-nexus-950/80 rounded-2xl border border-nexus-700">
                <label className="text-[10px] font-black text-amber-400 uppercase tracking-widest block mb-2 text-center">LOGOTIPO TICKET</label>
                <input type="file" ref={logoInputRef} className="hidden" accept="image/*" onChange={handleLogoUpload} />
                <div 
                  onClick={() => logoInputRef.current?.click()}
                  className="w-32 h-32 bg-white rounded-2xl flex items-center justify-center p-2 mb-2 cursor-pointer border-2 border-dashed border-slate-300 hover:border-blue-500 transition-colors overflow-hidden relative group"
                >
                  {localSettings.logo ? (
                    <img src={localSettings.logo} alt="Logo Ticket" className="w-full h-full object-contain" />
                  ) : (
                    <div className="text-pink-500 font-black text-5xl text-center leading-none group-hover:opacity-50 transition-opacity">M<br/><span className="text-[8px] text-pink-400 block mt-1">MISCELÁNEA</span></div>
                  )}
                  <div className="absolute inset-0 bg-black/50 hidden group-hover:flex items-center justify-center">
                    <span className="text-white text-xs font-bold uppercase tracking-widest">CAMBIAR</span>
                  </div>
                </div>

                <div className="flex flex-col gap-2 w-full mt-1">
                  <button 
                    type="button" 
                    onClick={() => logoInputRef.current?.click()}
                    className="w-full py-2 px-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-black text-[10px] uppercase tracking-wider flex items-center justify-center gap-1.5 shadow-md shadow-blue-600/30 active:scale-95 transition-all cursor-pointer"
                  >
                    <span>📷</span> <span>{localSettings.logo ? 'CAMBIAR LOGO' : 'SUBIR LOGO'}</span>
                  </button>
                  {localSettings.logo && (
                    <button 
                      type="button" 
                      onClick={removeLogo} 
                      className="w-full py-1.5 px-3 bg-red-600/20 hover:bg-red-600/30 border border-red-500/30 text-red-400 rounded-xl font-black text-[10px] uppercase tracking-wider transition-colors active:scale-95 cursor-pointer"
                    >
                      QUITAR LOGO
                    </button>
                  )}
                  {logoMsg && (
                    <span className="text-[10px] text-emerald-400 font-bold text-center">{logoMsg}</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* CONFIGURACIÓN DE CAJAS MÚLTIPLES (1 A 10 CAJAS) Y ROLES DE USUARIO */}
          <div className="bg-nexus-900/30 border border-nexus-800 rounded-3xl p-6">
            <div className="mb-6">
              <h3 className="font-black text-white text-xl tracking-widest uppercase">CONFIGURACIÓN DE CAJAS Y USUARIOS</h3>
              <p className="text-slate-400 text-xs">Gestión de Terminales Cajas (1 a 10) y Perfiles de Cajeros/Administradores</p>
            </div>

            <div className="space-y-6">
              {/* SEGURIDAD DE ACCESO Y PIN OPCIONAL */}
              <div className="bg-[#0b1120] border border-nexus-700 rounded-2xl p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h4 className="text-white font-black text-sm uppercase">SOLICITAR PIN / CONTRASEÑA AL CAMBIAR USUARIOS</h4>
                    <p className="text-slate-400 text-xs">Si está desactivado (Recomendado), el cambio de cajero se realiza con 1 solo clic sin contraseña.</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={localSettings.requirePasswordLogin}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setLocalSettings(prev => ({ ...prev, requirePasswordLogin: checked }));
                      setSettings({ requirePasswordLogin: checked });
                    }}
                    className="w-6 h-6 rounded border-slate-700 bg-slate-800 text-blue-600 cursor-pointer"
                  />
                </div>
              </div>

              {/* CATÁLOGO DE USUARIOS */}
              <div className="bg-[#0b1120] border border-nexus-700 rounded-2xl p-4 space-y-4">
                <h4 className="text-slate-300 font-black text-sm uppercase tracking-widest flex items-center justify-between">
                  <span>USUARIOS Y CAJEROS REGISTRADOS</span>
                  <span className="text-xs text-blue-400 font-bold">{localSettings.usersList?.length || 0} Usuarios</span>
                </h4>

                {/* LISTA DE USUARIOS */}
                <div className="space-y-2 max-h-48 overflow-y-auto custom-scrollbar">
                  {(localSettings.usersList || []).map((u) => (
                    <div key={u.id} className="flex items-center justify-between p-3 bg-nexus-900 border border-nexus-800 rounded-xl">
                      <div>
                        <span className="font-black text-white text-xs uppercase block">{u.name}</span>
                        <span className="text-[9px] font-bold text-slate-400 uppercase tracking-widest">{u.role} | PIN: ••••</span>
                      </div>
                      {u.id !== '1' && (
                        <button
                          onClick={() => {
                            const updated = localSettings.usersList.filter(x => x.id !== u.id);
                            setLocalSettings(prev => ({ ...prev, usersList: updated }));
                            setSettings({ usersList: updated });
                          }}
                          className="text-red-400 hover:text-red-300 text-xs font-bold px-2 py-1 bg-red-500/10 rounded"
                        >
                          ELIMINAR
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                {/* AGREGAR NUEVO USUARIO */}
                <div className="pt-3 border-t border-nexus-800 grid grid-cols-4 gap-2">
                  <input
                    type="text"
                    value={newUserName}
                    onChange={e => setNewUserName(e.target.value)}
                    placeholder="Nombre..."
                    className="bg-nexus-900 border border-nexus-700 text-white px-3 py-2 rounded-xl text-xs font-bold focus:border-blue-500 outline-none"
                  />
                  <select
                    value={newUserRole}
                    onChange={e => setNewUserRole(e.target.value as any)}
                    className="bg-nexus-900 border border-nexus-700 text-white px-3 py-2 rounded-xl text-xs font-bold focus:border-blue-500 outline-none"
                  >
                    <option value="CAJERO">CAJERO</option>
                    <option value="ADMINISTRADOR">ADMINISTRADOR</option>
                    <option value="AUDITOR">AUDITOR</option>
                  </select>
                  <input
                    type="password"
                    value={newUserPin}
                    onChange={e => setNewUserPin(e.target.value)}
                    placeholder="PIN..."
                    className="bg-nexus-900 border border-nexus-700 text-white px-3 py-2 rounded-xl text-xs font-mono font-bold focus:border-blue-500 outline-none"
                  />
                  <button
                    onClick={() => {
                      if (!newUserName.trim()) return alert('Escribe el nombre del usuario');
                      const newUser = {
                        id: Date.now().toString(),
                        name: newUserName.trim().toUpperCase(),
                        role: newUserRole,
                        pin: newUserPin || '0000'
                      };
                      const updated = [...(localSettings.usersList || []), newUser];
                      setLocalSettings(prev => ({ ...prev, usersList: updated }));
                      setSettings({ usersList: updated });
                      setNewUserName('');
                      setNewUserPin('0000');
                    }}
                    className="bg-blue-600 hover:bg-blue-500 text-white font-black text-xs uppercase py-2 rounded-xl transition-colors"
                  >
                    + CAJERO
                  </button>
                </div>
              </div>
            </div>
          </div>

          
          {/* CONFIGURACIÓN DE IMPRESORA Y TICKET TÉRMICO */}
          <div className="bg-nexus-900/30 border border-nexus-800 rounded-3xl p-6">
            <div className="mb-6 flex items-center justify-between">
              <div>
                <h3 className="font-black text-white text-xl tracking-widest uppercase flex items-center gap-2">
                  <Printer className="w-6 h-6 text-blue-400" />
                  CONFIGURACIÓN DE IMPRESIÓN Y TICKET (ESTILO EXCEL)
                </h3>
                <p className="text-slate-400 text-xs">Ajusta el tamaño numérico de cada sección, alineación en medio, tipo de letra y negrita térmica.</p>
              </div>
              <button
                type="button"
                onClick={fetchPrinters}
                className="px-3 py-1.5 bg-nexus-800 hover:bg-nexus-700 text-slate-300 rounded-xl font-bold text-xs flex items-center gap-1.5 border border-nexus-700 transition-colors cursor-pointer"
                title="Volver a buscar impresoras en Windows"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingPrinters ? 'animate-spin' : ''}`} />
                <span>Actualizar Lista</span>
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* COLUMNA DE CONTROLES */}
              <div className="space-y-4">
                {/* 1. SELECCIÓN DE IMPRESORA */}
                <div>
                  <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                    🖨️ IMPRESORA DE TICKETS EN WINDOWS:
                  </label>
                  <select
                    value={localSettings.ticketPrinterName}
                    onChange={e => setLocalSettings({ ...localSettings, ticketPrinterName: e.target.value })}
                    className="w-full bg-[#0b1120] border border-nexus-700 text-white px-3 py-2.5 rounded-xl font-bold text-xs focus:border-blue-500 outline-none"
                  >
                    <option value="">-- Usar Diálogo / Predeterminada de Windows --</option>
                    {printersList.map((p, idx) => (
                      <option key={p.name || idx} value={p.name}>
                        {p.name} {p.isDefault ? '(Predeterminada de Windows)' : ''}
                      </option>
                    ))}
                  </select>
                  <p className="text-[10px] text-slate-500 mt-1">Imprime directo en tu impresora térmica sin pantallas intermedias.</p>
                </div>

                {/* 2. BARRA DE HERRAMIENTAS TIPO EXCEL / WORD */}
                <div className="p-3 bg-[#080d19] border border-nexus-700 rounded-2xl space-y-3">
                  <span className="text-[11px] font-black text-blue-400 uppercase tracking-wider block">
                    🛠️ BARRA DE FORMATO (FUENTE, NEGRITA Y ALINEACIÓN):
                  </span>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* TIPO DE LETRA (TIPOGRAFÍA) */}
                    <div>
                      <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1">
                        🔤 TIPO DE LETRA:
                      </label>
                      <select
                        value={localSettings.ticketFontFamily}
                        onChange={e => setLocalSettings({ ...localSettings, ticketFontFamily: e.target.value })}
                        className="w-full bg-[#0b1120] border border-nexus-700 text-white px-3 py-2 rounded-xl font-bold text-xs focus:border-blue-500 outline-none"
                      >
                        <option value="Consolas, monospace">Consolas (Ticket Térmico Clásico)</option>
                        <option value="Arial, sans-serif">Arial (Limpia y Redonda)</option>
                        <option value="Calibri, sans-serif">Calibri (Moderna)</option>
                        <option value='"Courier New", monospace'>Courier New (Máquina de Escribir)</option>
                        <option value='"Segoe UI", sans-serif'>Segoe UI (Windows 11)</option>
                        <option value="Tahoma, sans-serif">Tahoma (Compacta)</option>
                        <option value="Impact, fantasy">Impact (Ultra Gruesa)</option>
                      </select>
                    </div>

                    {/* BOTÓN NEGRITA [B] Y ALINEACIÓN */}
                    <div>
                      <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1">
                        FORMATO:
                      </label>
                      <div className="flex gap-2 items-center">
                        {/* Botón Negrita [B] estilo Excel */}
                        <button
                          type="button"
                          onClick={() => setLocalSettings({
                            ...localSettings,
                            ticketFontWeight: localSettings.ticketFontWeight === 'normal' ? 'black' : 'normal'
                          })}
                          className={`px-4 py-2 rounded-xl font-black text-sm border flex items-center gap-1.5 transition-all cursor-pointer ${
                            localSettings.ticketFontWeight !== 'normal'
                              ? 'bg-blue-600 border-blue-500 text-white shadow-md shadow-blue-600/30 font-black'
                              : 'bg-[#0b1120] border-nexus-700 text-slate-400 hover:text-white'
                          }`}
                          title="Alternar Negrita Fuerte (Máximo Contraste Térmico)"
                        >
                          <span className="font-serif font-black text-base">B</span>
                          <span className="text-[10px] uppercase font-black">
                            {localSettings.ticketFontWeight !== 'normal' ? 'NEGRITA ON' : 'NORMAL'}
                          </span>
                        </button>

                        {/* Botones de Alineación: Izquierda / Centro / Derecha */}
                        <div className="flex bg-[#0b1120] border border-nexus-700 rounded-xl overflow-hidden p-0.5 flex-1">
                          <button
                            type="button"
                            onClick={() => setLocalSettings({ ...localSettings, ticketHeaderAlign: 'left' })}
                            className={`flex-1 py-1.5 text-xs font-black rounded-lg transition-all ${
                              localSettings.ticketHeaderAlign === 'left' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                            }`}
                            title="Alinear a la Izquierda"
                          >
                            Izq
                          </button>
                          <button
                            type="button"
                            onClick={() => setLocalSettings({ ...localSettings, ticketHeaderAlign: 'center' })}
                            className={`flex-1 py-1.5 text-xs font-black rounded-lg transition-all ${
                              localSettings.ticketHeaderAlign === 'center' || !localSettings.ticketHeaderAlign ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                            }`}
                            title="Centrado en Medio"
                          >
                            Centro
                          </button>
                          <button
                            type="button"
                            onClick={() => setLocalSettings({ ...localSettings, ticketHeaderAlign: 'right' })}
                            className={`flex-1 py-1.5 text-xs font-black rounded-lg transition-all ${
                              localSettings.ticketHeaderAlign === 'right' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                            }`}
                            title="Alinear a la Derecha"
                          >
                            Der
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 3. TAMAÑOS NUMÉRICOS EXACTOS (DEL 1 AL 100 PX) */}
                <div className="p-3 bg-[#080d19] border border-nexus-700 rounded-2xl space-y-3">
                  <div className="flex justify-between items-center">
                    <span className="text-[11px] font-black text-amber-400 uppercase tracking-wider block">
                      🔢 TAMAÑOS DE LETRA NUMÉRICOS (EN PÍXELES):
                    </span>
                    <span className="text-[10px] text-slate-400">Escribe cualquier número o usa [-] y [+]</span>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    {/* NOMBRE TIENDA */}
                    <div className="bg-[#0b1120] p-2.5 rounded-xl border border-nexus-800">
                      <label className="text-[10px] font-black text-slate-300 uppercase tracking-wider block mb-1">
                        🏷️ TÍTULO TIENDA:
                      </label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseNum(localSettings.ticketTitleSize, 22);
                            setLocalSettings({ ...localSettings, ticketTitleSize: Math.max(8, cur - 1) });
                          }}
                          className="w-7 h-7 bg-nexus-800 hover:bg-nexus-700 text-white font-black text-sm rounded-lg flex items-center justify-center cursor-pointer"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min="8"
                          max="60"
                          value={parseNum(localSettings.ticketTitleSize, 22)}
                          onChange={e => setLocalSettings({ ...localSettings, ticketTitleSize: parseInt(e.target.value) || 22 })}
                          className="w-14 text-center bg-black border border-nexus-700 text-white font-mono font-black text-sm py-1 rounded-lg outline-none focus:border-blue-500"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseNum(localSettings.ticketTitleSize, 22);
                            setLocalSettings({ ...localSettings, ticketTitleSize: Math.min(60, cur + 1) });
                          }}
                          className="w-7 h-7 bg-nexus-800 hover:bg-nexus-700 text-white font-black text-sm rounded-lg flex items-center justify-center cursor-pointer"
                        >
                          +
                        </button>
                        <span className="text-xs text-slate-400 font-bold">px</span>
                      </div>
                    </div>

                    {/* DATOS TIENDA */}
                    <div className="bg-[#0b1120] p-2.5 rounded-xl border border-nexus-800">
                      <label className="text-[10px] font-black text-slate-300 uppercase tracking-wider block mb-1">
                        🏢 DATOS (DIREC/RFC/TEL):
                      </label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseNum(localSettings.ticketDetailSize, 13);
                            setLocalSettings({ ...localSettings, ticketDetailSize: Math.max(8, cur - 1) });
                          }}
                          className="w-7 h-7 bg-nexus-800 hover:bg-nexus-700 text-white font-black text-sm rounded-lg flex items-center justify-center cursor-pointer"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min="8"
                          max="40"
                          value={parseNum(localSettings.ticketDetailSize, 13)}
                          onChange={e => setLocalSettings({ ...localSettings, ticketDetailSize: parseInt(e.target.value) || 13 })}
                          className="w-14 text-center bg-black border border-nexus-700 text-white font-mono font-black text-sm py-1 rounded-lg outline-none focus:border-blue-500"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseNum(localSettings.ticketDetailSize, 13);
                            setLocalSettings({ ...localSettings, ticketDetailSize: Math.min(40, cur + 1) });
                          }}
                          className="w-7 h-7 bg-nexus-800 hover:bg-nexus-700 text-white font-black text-sm rounded-lg flex items-center justify-center cursor-pointer"
                        >
                          +
                        </button>
                        <span className="text-xs text-slate-400 font-bold">px</span>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    {/* PRODUCTOS / TABLA */}
                    <div className="bg-[#0b1120] p-2.5 rounded-xl border border-nexus-800">
                      <label className="text-[10px] font-black text-slate-300 uppercase tracking-wider block mb-1">
                        📝 PRODUCTOS / CONCEPTOS:
                      </label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseNum(localSettings.ticketFontSize, 15);
                            setLocalSettings({ ...localSettings, ticketFontSize: Math.max(8, cur - 1) });
                          }}
                          className="w-7 h-7 bg-nexus-800 hover:bg-nexus-700 text-white font-black text-sm rounded-lg flex items-center justify-center cursor-pointer"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min="8"
                          max="40"
                          value={parseNum(localSettings.ticketFontSize, 15)}
                          onChange={e => setLocalSettings({ ...localSettings, ticketFontSize: parseInt(e.target.value) || 15 })}
                          className="w-14 text-center bg-black border border-nexus-700 text-white font-mono font-black text-sm py-1 rounded-lg outline-none focus:border-blue-500"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseNum(localSettings.ticketFontSize, 15);
                            setLocalSettings({ ...localSettings, ticketFontSize: Math.min(40, cur + 1) });
                          }}
                          className="w-7 h-7 bg-nexus-800 hover:bg-nexus-700 text-white font-black text-sm rounded-lg flex items-center justify-center cursor-pointer"
                        >
                          +
                        </button>
                        <span className="text-xs text-slate-400 font-bold">px</span>
                      </div>
                    </div>

                    {/* TOTAL Y CAMBIO */}
                    <div className="bg-[#0b1120] p-2.5 rounded-xl border border-nexus-800">
                      <label className="text-[10px] font-black text-slate-300 uppercase tracking-wider block mb-1">
                        💵 TOTAL Y CAMBIO:
                      </label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseNum(localSettings.ticketTotalSize, 24);
                            setLocalSettings({ ...localSettings, ticketTotalSize: Math.max(10, cur - 1) });
                          }}
                          className="w-7 h-7 bg-nexus-800 hover:bg-nexus-700 text-white font-black text-sm rounded-lg flex items-center justify-center cursor-pointer"
                        >
                          -
                        </button>
                        <input
                          type="number"
                          min="10"
                          max="70"
                          value={parseNum(localSettings.ticketTotalSize, 24)}
                          onChange={e => setLocalSettings({ ...localSettings, ticketTotalSize: parseInt(e.target.value) || 24 })}
                          className="w-14 text-center bg-black border border-nexus-700 text-white font-mono font-black text-sm py-1 rounded-lg outline-none focus:border-blue-500"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const cur = parseNum(localSettings.ticketTotalSize, 24);
                            setLocalSettings({ ...localSettings, ticketTotalSize: Math.min(70, cur + 1) });
                          }}
                          className="w-7 h-7 bg-nexus-800 hover:bg-nexus-700 text-white font-black text-sm rounded-lg flex items-center justify-center cursor-pointer"
                        >
                          +
                        </button>
                        <span className="text-xs text-slate-400 font-bold">px</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* 4. ROLLO, SALTO DE LÍNEA Y AVANCE */}
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                      📏 ROLLO:
                    </label>
                    <select
                      value={localSettings.ticketWidth}
                      onChange={e => setLocalSettings({ ...localSettings, ticketWidth: e.target.value as any })}
                      className="w-full bg-[#0b1120] border border-nexus-700 text-white px-2 py-2 rounded-xl font-bold text-xs focus:border-blue-500 outline-none"
                    >
                      <option value="58mm">58 mm (Estándar)</option>
                      <option value="80mm">80 mm (Grande)</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                      ↩️ BAJAR RENGLÓN:
                    </label>
                    <select
                      value={localSettings.ticketWordWrap ? 'true' : 'false'}
                      onChange={e => setLocalSettings({ ...localSettings, ticketWordWrap: e.target.value === 'true' })}
                      className="w-full bg-[#0b1120] border border-nexus-700 text-white px-2 py-2 rounded-xl font-bold text-xs focus:border-blue-500 outline-none"
                    >
                      <option value="true">Sí (32 car)</option>
                      <option value="false">Truncar</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-1.5">
                      ✂️ AVANCE (FEED):
                    </label>
                    <select
                      value={localSettings.ticketFeedLines}
                      onChange={e => setLocalSettings({ ...localSettings, ticketFeedLines: Number(e.target.value) })}
                      className="w-full bg-[#0b1120] border border-nexus-700 text-white px-2 py-2 rounded-xl font-bold text-xs focus:border-blue-500 outline-none"
                    >
                      <option value={1}>1 Línea</option>
                      <option value={2}>2 Líneas</option>
                      <option value={3}>3 Líneas</option>
                      <option value={4}>4 Líneas</option>
                      <option value={5}>5 Líneas</option>
                    </select>
                  </div>
                </div>

                {/* 5. MOSTRAR LOGO */}
                <div className="flex items-center justify-between p-3 bg-[#0b1120] border border-nexus-700 rounded-xl">
                  <div>
                    <span className="text-xs font-black text-white block">IMPRIMIR LOGOTIPO EN TICKET</span>
                    <span className="text-[10px] text-slate-400">Si está marcado y tienes un logo subido, saldrá arriba del nombre.</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={localSettings.ticketShowLogo}
                    onChange={e => setLocalSettings({ ...localSettings, ticketShowLogo: e.target.checked })}
                    className="w-5 h-5 accent-blue-600 rounded cursor-pointer"
                  />
                </div>

                {/* ACCIONES */}
                <div className="pt-2 flex flex-col gap-2.5">
                  <button
                    type="button"
                    onClick={handlePrintTestTicket}
                    className="w-full py-3.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-emerald-600/30 active:scale-95 transition-all cursor-pointer"
                  >
                    <Printer className="w-5 h-5" /> IMPRIMIR TICKET DE PRUEBA
                  </button>

                  <button
                    type="button"
                    onClick={async () => {
                      setTestPrintFeedback('Enviando pulso de apertura al cajón...');
                      const ok = await openCashDrawer(localSettings.ticketPrinterName);
                      if (ok) {
                        setTestPrintFeedback('✓ Pulso de apertura enviado al cajón');
                      } else {
                        setTestPrintFeedback('⚠️ Selecciona tu impresora para probar el cajón');
                      }
                      setTimeout(() => setTestPrintFeedback(null), 3500);
                    }}
                    className="w-full py-3 bg-amber-600 hover:bg-amber-500 text-white rounded-xl font-black text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-lg shadow-amber-600/30 active:scale-95 transition-all cursor-pointer"
                  >
                    <Unlock className="w-4 h-4" /> PROBAR APERTURA DE CAJÓN
                  </button>
                  {testPrintFeedback && (
                    <p className="text-center text-xs font-bold text-emerald-400 animate-pulse">{testPrintFeedback}</p>
                  )}

                  <button
                    type="button"
                    onClick={handleSavePrinterSettings}
                    className="w-full py-3.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl font-black text-xs uppercase tracking-widest flex items-center justify-center gap-2 shadow-lg shadow-blue-600/30 active:scale-95 transition-all cursor-pointer"
                  >
                    <Save className="w-4 h-4" /> GUARDAR AJUSTES DE IMPRESORA
                  </button>
                </div>
              </div>

              {/* COLUMNA DE VISTA PREVIA EN VIVO (ESCALA REAL 58MM) */}
              <div>
                <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest block mb-2 text-center">
                  👁️ VISTA PREVIA EN TIEMPO REAL (TAMAÑO REAL DE IMPRESIÓN):
                </label>
                <div className="bg-slate-950 p-4 rounded-2xl border border-nexus-800 flex justify-center items-start overflow-hidden">
                  <div
                    className="bg-white p-3 text-black shadow-2xl rounded text-left"
                    style={{
                      width: localSettings.ticketWidth === '80mm' ? '300px' : '230px',
                      fontFamily: localSettings.ticketFontFamily || 'Consolas, monospace',
                      fontWeight: localSettings.ticketFontWeight === 'normal' ? '700' : '900',
                      wordBreak: localSettings.ticketWordWrap !== false ? 'break-word' : 'normal',
                      overflowWrap: localSettings.ticketWordWrap !== false ? 'break-word' : 'normal',
                      lineHeight: '1.25',
                      color: '#000000',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    {localSettings.ticketShowLogo && localSettings.logo && (
                      <img 
                        src={localSettings.logo} 
                        alt="Logo" 
                        style={{
                          maxHeight: '45px',
                          maxWidth: '110px',
                          display: 'block',
                          margin: localSettings.ticketHeaderAlign === 'center' ? '0 auto 4px auto' : localSettings.ticketHeaderAlign === 'right' ? '0 0 4px auto' : '0 auto 4px 0',
                          objectFit: 'contain',
                          filter: 'grayscale(100%)'
                        }} 
                      />
                    )}
                    <div style={{ textAlign: localSettings.ticketHeaderAlign || 'center', width: '100%' }}>
                      <p
                        className="uppercase leading-tight font-black"
                        style={{
                          fontSize: resolvePx(localSettings.ticketTitleSize, 22),
                          fontWeight: '900',
                          textAlign: localSettings.ticketHeaderAlign || 'center',
                          wordBreak: localSettings.ticketWordWrap !== false ? 'break-word' : 'normal'
                        }}
                      >
                        {localSettings.nombreNegocio || 'MI TIENDITA'}
                      </p>
                      <div
                        className="leading-tight my-1 font-bold"
                        style={{
                          fontSize: resolvePx(localSettings.ticketDetailSize, 13),
                          fontWeight: localSettings.ticketFontWeight === 'normal' ? '700' : '900',
                          textAlign: localSettings.ticketHeaderAlign || 'center',
                          wordBreak: localSettings.ticketWordWrap !== false ? 'break-word' : 'normal'
                        }}
                      >
                        {localSettings.eslogan && <p className="italic">"{localSettings.eslogan}"</p>}
                        <p className="mt-0.5">{localSettings.direccion || 'TUXTLA GUTIERREZ, CHIAPAS'}</p>
                        {localSettings.telefono && <p>TEL: {localSettings.telefono}</p>}
                        {localSettings.rfc && <p>RFC: {localSettings.rfc}</p>}
                      </div>
                    </div>

                    <div className="w-full my-1 border-t-2 border-dashed border-black"></div>

                    <div
                      className="leading-tight my-1 space-y-0.5 font-bold"
                      style={{
                        fontSize: resolvePx(localSettings.ticketDetailSize, 13),
                        fontWeight: localSettings.ticketFontWeight === 'normal' ? '700' : '900'
                      }}
                    >
                      <p>FECHA: 21/11/2026, 19:30</p>
                      <p>FOLIO: #PRUEBA-001</p>
                      <p>CAJA: {(localSettings.cajaNombre || 'CAJA 1').toUpperCase()}</p>
                      <p>CAJERO: {(localSettings.activeUser?.name || 'ADMINISTRADOR').toUpperCase()}</p>
                    </div>

                    <div className="w-full my-1 border-t-2 border-dashed border-black"></div>

                    <table
                      className="w-full border-collapse my-1 font-bold"
                      style={{
                        fontSize: resolvePx(localSettings.ticketFontSize, 15),
                        fontWeight: localSettings.ticketFontWeight === 'normal' ? '700' : '900',
                        tableLayout: 'fixed'
                      }}
                    >
                      <thead>
                        <tr style={{ borderBottom: '2px solid #000' }}>
                          <th style={{ width: '14%', textAlign: 'left', padding: '1px 0' }}>CT</th>
                          <th style={{ width: '54%', textAlign: 'left', padding: '1px 0' }}>DESCRIPCIÓN</th>
                          <th style={{ width: '32%', textAlign: 'right', paddingRight: '0.5mm' }}>TOTAL</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr style={{ verticalAlign: 'top' }}>
                          <td style={{ width: '14%', textAlign: 'left', padding: '1px 0' }}>1</td>
                          <td style={{ width: '54%', textAlign: 'left', padding: '1px 0', wordBreak: localSettings.ticketWordWrap !== false ? 'break-word' : 'normal' }}>SUERO ELECTROLIT</td>
                          <td style={{ width: '32%', textAlign: 'right', paddingRight: '0.5mm', fontFamily: 'monospace' }}>$24.00</td>
                        </tr>
                        <tr style={{ verticalAlign: 'top' }}>
                          <td style={{ width: '14%', textAlign: 'left', padding: '1px 0' }}>2</td>
                          <td style={{ width: '54%', textAlign: 'left', padding: '1px 0', wordBreak: localSettings.ticketWordWrap !== false ? 'break-word' : 'normal' }}>
                            CHICLE MAXI-AIR SABOR MENTA
                            <span style={{ display: 'block', fontSize: '10px' }}>(2 x $1.00)</span>
                          </td>
                          <td style={{ width: '32%', textAlign: 'right', paddingRight: '0.5mm', fontFamily: 'monospace' }}>$2.00</td>
                        </tr>
                      </tbody>
                    </table>

                    <div className="w-full my-1 border-t-2 border-solid border-black"></div>

                    <div 
                      className="flex justify-between items-center my-1 w-full" 
                      style={{ 
                        fontSize: resolvePx(localSettings.ticketTotalSize, 24),
                        fontWeight: '900' 
                      }}
                    >
                      <span>TOTAL:</span>
                      <span className="font-mono" style={{ paddingRight: '0.5mm' }}>$26.00</span>
                    </div>

                    <div
                      className="leading-tight my-1 space-y-0.5 w-full font-bold"
                      style={{
                        fontSize: resolvePx(localSettings.ticketDetailSize, 13),
                        fontWeight: localSettings.ticketFontWeight === 'normal' ? '700' : '900'
                      }}
                    >
                      <div className="flex justify-between"><span>RECIBIDO:</span><span className="font-mono" style={{ paddingRight: '0.5mm' }}>$30.00</span></div>
                      <div className="flex justify-between"><span>CAMBIO:</span><span className="font-mono" style={{ paddingRight: '0.5mm' }}>$4.00</span></div>
                    </div>

                    <div className="w-full my-1 border-t-2 border-dashed border-black"></div>
                    <p className="text-center font-bold mt-1 text-[11px] tracking-wider">* GRACIAS POR SU COMPRA *</p>
                  </div>
                </div>
              </div>
            </div>
          </div>


          {/* INTEGRACIÓN DE TERMINALES (PAYMENT GATEWAYS) */}
          <div className="bg-nexus-900/30 border border-nexus-800 rounded-3xl p-6">
            <div className="mb-6">
              <h3 className="font-black text-white text-xl tracking-widest uppercase">Integración de Terminales</h3>
              <p className="text-slate-400 text-xs">Configuración de Pasarelas de Pago Bancarias y Mercado Pago</p>
            </div>
            
            <div className="space-y-6">
              
              {/* MERCADO PAGO POINT */}
              <div className="bg-[#0b1120] border border-blue-900/50 rounded-2xl p-4">
                <h4 className="text-blue-400 font-black text-sm uppercase tracking-widest mb-4 flex items-center gap-2">
                  <SmartphoneNfc className="w-4 h-4" /> MERCADO PAGO POINT (API / WEBHOOKS)
                </h4>
                <div className="space-y-4">
                  <div>
                    <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-2">ACCESS TOKEN (PRODUCCIÓN / TEST)</label>
                    <input 
                      type="password" 
                      value={localSettings.mercadoPagoToken} 
                      onChange={e => setLocalSettings({...localSettings, mercadoPagoToken: e.target.value})}
                      placeholder="APP_USR-7550911274372329..."
                      className="w-full bg-nexus-900 border border-nexus-700 text-emerald-400 px-4 py-3 rounded-xl font-mono text-xs focus:border-blue-500 outline-none" 
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-2">ID DE SUCURSAL / CAJA</label>
                      <input type="text" defaultValue="SUC_001_CAJA_MAESTRA" className="w-full bg-nexus-900 border border-nexus-700 text-white px-4 py-3 rounded-xl font-mono text-xs focus:border-blue-500 outline-none" />
                    </div>
                    <div>
                      <label className="text-[10px] font-black text-slate-500 uppercase tracking-widest block mb-2">ID DE TERMINAL (POINT DEVICE ID)</label>
                      <input 
                        type="text" 
                        value={localSettings.mercadoPagoDeviceId}
                        onChange={e => setLocalSettings({...localSettings, mercadoPagoDeviceId: e.target.value})}
                        placeholder="POINT_SMART_01" 
                        className="w-full bg-nexus-900 border border-nexus-700 text-white px-4 py-3 rounded-xl font-mono text-xs focus:border-blue-500 outline-none" 
                      />
                    </div>
                  </div>
                  <div className="flex gap-4 pt-2">
                    <button onClick={async () => {
                      if (!localSettings.mercadoPagoToken) {
                        return alert("Debes ingresar el Access Token de Mercado Pago primero.");
                      }
                      try {
                        // Buscar en v1/devices o point/integration-api/devices
                        let response = await fetch("https://api.mercadopago.com/point/integration-api/devices", {
                          headers: { "Authorization": "Bearer " + localSettings.mercadoPagoToken }
                        });
                        
                        let data = await response.json();
                        
                        if (!response.ok || !data.devices) {
                            // Fallback if the endpoint is different
                            response = await fetch("https://api.mercadopago.com/v1/pos", {
                                headers: { "Authorization": "Bearer " + localSettings.mercadoPagoToken }
                            });
                            data = await response.json();
                        }

                        const devices = data.devices || data.results || [];
                        if (devices.length === 0) {
                          alert("No se encontraron terminales vinculadas a este token.\n\nSi recién la vinculaste, asegúrate de haberla asignado a un local/caja en tu panel de Mercado Pago, o ingresa el DEVICE ID manualmente.");
                          return;
                        }

                        let msg = "Terminales encontradas:\n";
                        devices.forEach((d: any, i: number) => {
                           msg += `${i + 1}. ${d.id} (${d.operating_mode || d.name || 'Terminal'})
`;
                        });
                        msg += "\nSe vinculará automáticamente a la primera terminal encontrada si confirmas. ¿Deseas vincular " + devices[0].id + "?";
                        
                        if (window.confirm(msg)) {
                           setLocalSettings({...localSettings, mercadoPagoDeviceId: devices[0].id || devices[0].device_id});
                           alert("¡Terminal vinculada! Recuerda Guardar la configuración abajo.");
                        }
                      } catch (e) {
                        alert("Error de conexión con Mercado Pago: " + (e as Error).message);
                      }
                    }} className="bg-blue-900/30 hover:bg-blue-900/50 text-blue-400 border border-blue-900/50 px-4 py-2 rounded-xl font-black text-[10px] uppercase tracking-widest transition-colors flex items-center gap-2">
                      <Search className="w-3 h-3" /> BUSCAR TERMINALES
                    </button>
                    <button onClick={async () => {
                      if (!localSettings.mercadoPagoToken || !localSettings.mercadoPagoDeviceId) {
                        return alert("Debes ingresar el Token y el ID de Terminal.");
                      }
                      try {
                        // 1. Primero intentar consultar estado del dispositivo o cancelar orden atorada
                        let response = await fetch(`https://api.mercadopago.com/point/integration-api/devices/${localSettings.mercadoPagoDeviceId}/payment-intents`, {
                          method: 'POST',
                          headers: { "Authorization": "Bearer " + localSettings.mercadoPagoToken, "Content-Type": "application/json" },
                          body: JSON.stringify({ amount: 500 })
                        });
                        let data = await response.json();
                        
                        // Si hay una orden en cola atorada en la nube de Mercado Pago, cancelarla automáticamente
                        if (!response.ok && data.message && data.message.includes('queued intent')) {
                          try {
                            const cancelRes = await fetch(`https://api.mercadopago.com/point/integration-api/devices/${localSettings.mercadoPagoDeviceId}/payment-intents`, {
                              method: 'DELETE',
                              headers: { "Authorization": "Bearer " + localSettings.mercadoPagoToken }
                            });
                            if (cancelRes.ok) {
                              alert("¡Conexión Confirmada!\nLa terminal estaba ocupada con un cobro previo en la nube, pero ya fue liberada y está 100% lista para operar.");
                              return;
                            }
                          } catch(errCancel) {}
                        }

                        if (response.ok) {
                          // Cancelar de inmediato el cobro de prueba de 500 para no dejar la terminal ocupada
                          try {
                            await fetch(`https://api.mercadopago.com/point/integration-api/devices/${localSettings.mercadoPagoDeviceId}/payment-intents`, {
                              method: 'DELETE',
                              headers: { "Authorization": "Bearer " + localSettings.mercadoPagoToken }
                            });
                          } catch(e) {}
                          alert("¡Conexión API Exitosa!\nLa terminal está en línea, vinculada y respondiendo correctamente.");
                        } else {
                          alert("Respuesta de Mercado Pago:\n" + (data.message || JSON.stringify(data)));
                        }
                      } catch (e) {
                        alert("Error de conexión: " + (e as Error).message);
                      }
                    }} className="bg-emerald-900/30 hover:bg-emerald-900/50 text-emerald-500 border border-emerald-900/50 px-4 py-2 rounded-xl font-black text-[10px] uppercase tracking-widest transition-colors">
                      PROBAR CONEXIÓN API
                    </button>
                  </div>
                </div>
              </div>

              {/* INTEGRACIÓN DE TERMINALES: MERCADO PAGO, CLIP Y BANCOS */}
              <div className="bg-[#0b1120] border border-nexus-800 rounded-2xl p-5 space-y-6">
                <div>
                  <h4 className="text-white font-black text-sm uppercase tracking-widest flex items-center gap-2 mb-1">
                    <CreditCard className="w-4 h-4 text-emerald-400" /> VINCULACIÓN DE TERMINALES DE PAGO (MULTIPROVEEDOR)
                  </h4>
                  <p className="text-xs text-slate-400">Configura tus maquinitas de cobro. Mercado Pago y Clip operan sin interferir entre sí.</p>
                </div>

                {/* 1. MERCADO PAGO POINT */}
                <div className="bg-nexus-900/80 border border-blue-500/30 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-blue-400 flex items-center gap-1.5 uppercase">
                      💙 1. TERMINAL MERCADO PAGO POINT (SMART / AIR)
                    </span>
                    <span className="text-[10px] bg-blue-900/50 text-blue-300 font-bold px-2 py-0.5 rounded-full border border-blue-700">API ACTIVA</span>
                  </div>
                  <div>
                    <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-1">MERCADO PAGO ACCESS TOKEN</label>
                    <input
                      type="text"
                      value={localSettings.mercadoPagoToken}
                      onChange={e => setLocalSettings({...localSettings, mercadoPagoToken: e.target.value})}
                      placeholder="APP_USR-7550911274372329..."
                      className="w-full bg-[#0b1120] border border-nexus-700 text-emerald-400 px-3 py-2 rounded-lg font-mono text-xs font-bold focus:border-blue-500 outline-none"
                    />
                  </div>
                  <div>
                    <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-1">DEVICE ID (NÚMERO DE TERMINAL POINT)</label>
                    <input
                      type="text"
                      value={localSettings.mercadoPagoDeviceId}
                      onChange={e => setLocalSettings({...localSettings, mercadoPagoDeviceId: e.target.value})}
                      placeholder="POINT_SMART_01"
                      className="w-full bg-[#0b1120] border border-nexus-700 text-white px-3 py-2 rounded-lg font-bold text-xs focus:border-blue-500 outline-none"
                    />
                  </div>
                </div>

                {/* 2. TERMINAL CLIP */}
                <div className="bg-nexus-900/80 border border-amber-500/40 rounded-xl p-4 space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-amber-400 flex items-center gap-1.5 uppercase">
                      🧡 2. TERMINAL CLIP (TOTAL / PRO / STAND / PLUS 2)
                    </span>
                    <span className="text-[10px] bg-amber-900/50 text-amber-300 font-bold px-2.5 py-0.5 rounded-full border border-amber-700">COMPATIBLE</span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-1">MODO DE OPERACIÓN CLIP</label>
                      <select
                        value={localSettings.clipModo}
                        onChange={e => setLocalSettings({...localSettings, clipModo: e.target.value})}
                        className="w-full bg-[#0b1120] border border-nexus-700 text-amber-300 px-3 py-2 rounded-lg font-bold text-xs focus:border-amber-500 outline-none"
                      >
                        <option value="MANUAL">💳 MODO DIRECTO / MANUAL (DIGITAR EN TERMINAL - ULTRA-RÁPIDO Y RECOMENDADO)</option>
                        <option value="API_NUBE">☁️ MODO NUBE PINPAD (AUTOMÁTICO VÍA WIFI / INTERNET)</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-1">NO. DE SERIE O SERIAL CLIP</label>
                      <input
                        type="text"
                        value={localSettings.clipSerialNumber}
                        onChange={e => setLocalSettings({...localSettings, clipSerialNumber: e.target.value})}
                        placeholder="Ej. AA61B532620402393"
                        className="w-full bg-[#0b1120] border border-nexus-700 text-white px-3 py-2 rounded-lg font-bold text-xs focus:border-amber-500 outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-1">API KEY DE CLIP (MODO NUBE)</label>
                      <input
                        type="text"
                        value={localSettings.clipApiKey}
                        onChange={e => setLocalSettings({...localSettings, clipApiKey: e.target.value})}
                        placeholder="Ej. c4fa1c30-635f-412c-b4ae-52c4b911d30a"
                        className="w-full bg-[#0b1120] border border-nexus-700 text-white px-3 py-2 rounded-lg font-mono text-xs focus:border-amber-500 outline-none"
                      />
                    </div>
                    <div>
                      <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-1">CLAVE SECRETA CLIP (OPCIONAL)</label>
                      <input
                        type="password"
                        value={localSettings.clipSecretKey}
                        onChange={e => setLocalSettings({...localSettings, clipSecretKey: e.target.value})}
                        placeholder="Clave secreta dashboard.clip.mx"
                        className="w-full bg-[#0b1120] border border-nexus-700 text-white px-3 py-2 rounded-lg font-mono text-xs focus:border-amber-500 outline-none"
                      />
                    </div>
                  </div>

                  {/* BOTÓN PROBAR CONEXIÓN CLIP PINPAD */}
                  <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2 border-t border-amber-900/40">
                    <button
                      type="button"
                      disabled={clipTesting}
                      onClick={async () => {
                        setClipTesting(true);
                        setClipTestResult(null);
                        try {
                          const hostUrl = localSettings.servidorIp ? ("http://" + (localSettings.servidorIp.includes(":") ? localSettings.servidorIp : localSettings.servidorIp + ":3008")) : "http://127.0.0.1:3008";
                          const res = await fetch(`${hostUrl}/api/clip/test-connection`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                              apiKey: localSettings.clipApiKey,
                              serialNumber: localSettings.clipSerialNumber
                            })
                          }).catch(async () => {
                            return await fetch("http://127.0.0.1:3008/api/clip/test-connection", {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                apiKey: localSettings.clipApiKey,
                                serialNumber: localSettings.clipSerialNumber
                              })
                            }).catch(() => null);
                          });

                          if (!res) {
                            const errM = "No se pudo conectar con el servidor local en puerto :3008. Verifica que esté activo.";
                            setClipTestResult({ ok: false, message: errM });
                            alert(errM);
                            return;
                          }

                          const data = await res.json().catch(() => ({}));
                          setClipTestResult({
                            ok: data.success,
                            message: data.message || (data.success ? 'Conexión exitosa' : 'Respuesta recibida')
                          });
                          alert(data.message || (data.success ? "¡Conexión Exitosa con Terminal Clip!" : "Diagnóstico de conexión Clip"));
                        } catch (err: any) {
                          const msg = "Error: " + (err?.message || "Fallo de conexión");
                          setClipTestResult({ ok: false, message: msg });
                          alert(msg);
                        } finally {
                          setClipTesting(false);
                        }
                      }}
                      className="bg-amber-600/30 hover:bg-amber-600/50 text-amber-300 border border-amber-500/50 px-4 py-2.5 rounded-xl font-black text-[10px] uppercase tracking-widest transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-lg"
                    >
                      {clipTesting ? (
                        <>
                          <span className="w-3.5 h-3.5 border-2 border-amber-400 border-t-transparent rounded-full animate-spin"></span>
                          DIAGNOSTICANDO TERMINAL CLIP...
                        </>
                      ) : (
                        <>
                          <Wifi className="w-4 h-4" /> PROBAR CONEXIÓN CON PINPAD CLIP
                        </>
                      )}
                    </button>

                    {clipTestResult && (
                      <span className={`text-[11px] font-bold px-3 py-1.5 rounded-lg border ${clipTestResult.ok ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300' : 'bg-amber-950/60 border-amber-500/50 text-amber-300'}`}>
                        {clipTestResult.ok ? '✅ Terminal en línea y autorizada' : '⚠️ ' + (clipTestResult.message || "").substring(0, 45) + '...'}
                      </span>
                    )}
                  </div>

                  <div className="bg-amber-950/30 border border-amber-800/40 rounded-lg p-3 text-[10px] text-amber-200/90 leading-relaxed">
                    💡 <strong>Guía de operación Clip:</strong>
                    <br />
                    • <strong>Modo Directo / Manual (Ultra-rápido):</strong> Cobras digitando el total directamente en tu maquinita Clip. El cliente pasa su tarjeta y al salir el voucher, presionas <strong>CONFIRMAR PAGO (F12)</strong> en Nexus POS. ¡Instantáneo, sin esperas ni caídas de internet!
                    <br />
                    • <strong>Modo Nube PinPad:</strong> Envía la orden por internet a terminales Clip Total o Pro. Requiere tener la app <em>Clip PinPad</em> activada en tu cuenta por Clip (solicítala enviando tu número de serie a <strong>sdk@payclip.com</strong>).
                  </div>
                </div>

                {/* 3. TERMINALES BANCARIAS TRADICIONALES */}
                <div className="bg-nexus-900/80 border border-slate-700 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-black text-slate-200 flex items-center gap-1.5 uppercase">
                      🏛️ 3. TERMINAL BANCARIA (BBVA, BANORTE, CITIBANAMEX, HSBC, INBURSA, SANTANDER)
                    </span>
                    <span className="text-[10px] bg-slate-800 text-slate-400 font-bold px-2 py-0.5 rounded-full border border-slate-600">PINPAD / TPV</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-1">BANCO DE LA TERMINAL</label>
                      <select
                        value={localSettings.bancoDefault}
                        onChange={e => setLocalSettings({...localSettings, bancoDefault: e.target.value})}
                        className="w-full bg-[#0b1120] border border-nexus-700 text-white px-3 py-2 rounded-lg font-bold text-xs focus:border-blue-500 outline-none"
                      >
                        <option value="BBVA / BANCOMER">BBVA (BANCOMER)</option>
                        <option value="BANORTE">BANORTE (PAYWORKS)</option>
                        <option value="CITIBANAMEX">CITIBANAMEX</option>
                        <option value="HSBC">HSBC</option>
                        <option value="INBURSA">INBURSA</option>
                        <option value="SANTANDER">SANTANDER (GETNET)</option>
                        <option value="SCOTIABANK">SCOTIABANK</option>
                        <option value="NETPAY">NETPAY / SMART POS</option>
                        <option value="OTRO BANCO">OTRO BANCO NACIONAL</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[9px] font-black text-slate-400 uppercase tracking-widest block mb-1">MODO DE REGISTRO</label>
                      <select
                        value={localSettings.terminalBancariaModo}
                        onChange={e => setLocalSettings({...localSettings, terminalBancariaModo: e.target.value})}
                        className="w-full bg-[#0b1120] border border-nexus-700 text-white px-3 py-2 rounded-lg font-bold text-xs focus:border-blue-500 outline-none"
                      >
                        <option value="TERMINAL_MANUAL_PINPAD">REGISTRO MANUAL CON VOUCHER</option>
                        <option value="TERMINAL_INTEGRADA_PINPAD">PINPAD BANCARIO INTEGRADO</option>
                      </select>
                    </div>
                  </div>
                </div>
              </div>

              <button onClick={() => { setSettings(localSettings); alert("Configuración general y Token de Mercado Pago guardados correctamente."); }} className="w-full bg-[#2a68ff] hover:bg-[#1a55e6] text-white py-5 rounded-2xl font-black text-xl uppercase tracking-widest shadow-lg shadow-blue-600/20 transition-colors mt-4">
                GUARDAR CONFIGURACIÓN
              </button>
            </div>
          </div>

          {/* BITÁCORA DE ACCIONES (AUDITORÍA) */}
          <div className="bg-nexus-900/30 border border-nexus-800 rounded-3xl p-6 relative overflow-hidden">
            <h3 className="text-sm font-black text-white uppercase tracking-widest mb-6 flex items-center gap-2">
              <span className="w-4 h-4 bg-nexus-700 rounded-sm flex flex-col gap-[2px] p-[3px] justify-center">
                <span className="w-full h-[2px] bg-white rounded-full"></span>
                <span className="w-full h-[2px] bg-white rounded-full"></span>
                <span className="w-full h-[2px] bg-white rounded-full"></span>
              </span>
              BITÁCORA DE ACCIONES (AUDITORÍA)
            </h3>
            <div className="space-y-3 max-h-64 overflow-y-auto custom-scrollbar">
              {recentLogs.length === 0 ? (
                <p className="text-xs text-slate-500 italic">No hay registros aún en la bitácora.</p>
              ) : recentLogs.map((log, idx) => (
                <div key={log.id || idx} className="flex items-start gap-3 pb-3 border-b border-nexus-800/50 last:border-0">
                  <span className="text-blue-400 font-mono text-[10px] font-bold shrink-0 pt-0.5">
                    {log.fecha?.includes(',') ? log.fecha.split(',')[1] : log.fecha?.slice(11, 16) || log.fecha}
                  </span>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-black text-white text-xs uppercase">{log.tipo}</span>
                      <span className="text-[9px] font-bold text-amber-400 font-mono">{log.folio}</span>
                      <span className="text-[9px] font-bold text-emerald-400 bg-emerald-900/30 px-1.5 py-0.5 rounded">{log.usuario || 'ADMINISTRADOR'}</span>
                    </div>
                    <p className="text-slate-300 text-xs font-black uppercase mt-0.5">{log.productName} ({log.sku})</p>
                    <p className="text-slate-500 text-[10px] italic">
                      Cant: {log.cantidad} | {log.caja || 'CAJA 1'} | {log.detalles || 'Movimiento de inventario'}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* COLUMNA DERECHA */}
        <div className="col-span-1 space-y-6">
          
          {/* ACCESO MÓVIL */}
          <div className="bg-nexus-900/30 border border-nexus-800 rounded-3xl p-6 relative overflow-hidden group">
            <div className="flex items-center gap-3 mb-4 relative z-10">
              <SmartphoneNfc className="text-blue-400 w-5 h-5" />
              <h3 className="font-black text-blue-400 uppercase tracking-widest text-sm">ACCESO MÓVIL / TABLET</h3>
            </div>
            <p className="text-[10px] font-bold text-slate-400 uppercase leading-relaxed mb-4 relative z-10">USA TUS DISPOSITIVOS PARA VENDER EN CASO DE APAGÓN (REQUIERE CONEXIÓN AL MISMO WIFI).</p>
            <div className="bg-[#0b1120] border border-nexus-700 rounded-xl p-4 mb-4 relative z-10">
              <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-1">DIRECCIÓN IP / ENLACE CELULAR (EDITABLE):</p>
              <input
                type="text"
                value={localSettings.servidorIp}
                onChange={(e) => {
                  const val = e.target.value;
                  setLocalSettings(prev => ({ ...prev, servidorIp: val }));
                  setSettings({ servidorIp: val });
                }}
                className="w-full bg-nexus-900 border border-nexus-700 text-emerald-400 font-mono font-black text-lg px-3 py-2 rounded-xl focus:border-blue-500 outline-none"
              />
              <p className="text-[9px] text-slate-500 mt-2 italic">* Tu PC debe estar encendida y en la misma red local.</p>
            </div>
            <button onClick={() => alert(`Enlace móvil actualizado a: ${localSettings.servidorIp}`)} className="w-full text-blue-400 text-xs font-black uppercase tracking-widest hover:text-blue-300 relative z-10">ACTUALIZAR CONEXIÓN</button>
          </div>

          {/* RESGUARDOS */}
          <div className="bg-nexus-900/30 border border-nexus-800 rounded-3xl p-6">
            <div className="flex items-center gap-3 mb-6">
              <ShieldCheck className="text-emerald-400 w-5 h-5" />
              <h3 className="font-black text-white uppercase tracking-widest text-sm">RESGUARDOS</h3>
            </div>
            <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-4">SISTEMA DE SEGURIDAD AUTOMÁTICO ACTIVO.</p>
            <ul className="space-y-2 mb-6 text-[10px] font-bold text-slate-500 uppercase tracking-widest">
              <li className="flex items-center gap-2"><CheckCircle className="w-3 h-3" /> RESPALDO AUTOMÁTICO A DISCO CADA 1 MIN (SI HAY CAMBIOS)</li>
              <li className="flex items-center gap-2"><CheckCircle className="w-3 h-3" /> ESPEJO DE RESPALDOS CONSERVANDO ÚLTIMOS 10</li>
              <li className="flex items-center gap-2"><CheckCircle className="w-3 h-3" /> RECUPERACIÓN AUTOMÁTICA SI LA BASE LOCAL ESTÁ VACÍA</li>
            </ul>
            <div className="space-y-3">
              <button onClick={() => fetch('/api/open-folder').catch(() => alert('Abre la app con INICIAR_NUEVA_CAJA.bat para usar esta función.'))} className="w-full bg-blue-900/10 border border-blue-900/30 text-blue-400 hover:bg-blue-900/20 px-4 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-colors flex items-center justify-center gap-2">
                Abrir Carpeta de Respaldos (Documentos)
              </button>
              <button onClick={() => alert("Para importar productos masivamente, por favor dirígete al módulo: Inventario > Catálogo Maestro, y usa el botón de subir Excel.")} className="w-full bg-[#3d2417]/50 border border-[#5c3722]/50 text-[#e08953] hover:bg-[#5c3722]/80 px-4 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-colors flex items-center justify-center gap-2">
                Importar Catálogo desde Excel (Escritorio)
              </button>
              <button onClick={() => downloadManualBackup()} disabled={isMigrating} className="w-full bg-emerald-900/10 border border-emerald-900/30 text-emerald-500 hover:bg-emerald-900/20 px-4 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-colors flex items-center justify-center gap-2">
                <Download className="w-4 h-4" /> Descargar Respaldo Manual
              </button>
              
              <input type="file" ref={manualBackupRef} className="hidden" accept=".json" onChange={handleSmartRestore} />
              <button onClick={() => manualBackupRef.current?.click()} disabled={isMigrating} className="w-full bg-blue-900/10 border border-blue-900/30 text-blue-500 hover:bg-blue-900/20 px-4 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-colors flex items-center justify-center gap-2">
                <UploadCloud className="w-4 h-4" /> {isMigrating ? migrationMsg : 'Restaurar / Migrar Respaldo (.JSON)'}
              </button>
            </div>
          </div>

          {/* PELIGRO */}
          <div className="bg-red-950/10 border border-red-900/30 rounded-3xl p-6">
            <div className="flex items-center gap-3 mb-4">
              <AlertTriangle className="text-red-500 w-5 h-5" />
              <h3 className="font-black text-red-500 uppercase tracking-widest text-sm">PELIGRO</h3>
            </div>
            <p className="text-[10px] font-bold text-red-500/70 uppercase leading-relaxed mb-6">ESTA OPCIÓN BORRARÁ PERMANENTEMENTE TODA LA INFORMACIÓN. NO SE RECOMIENDA A MENOS QUE DESEE UN SISTEMA LIMPIO.</p>
            <button onClick={handleRestablecerTodo} className="w-full bg-red-950/50 hover:bg-red-900/80 border border-red-900/50 text-red-400 px-4 py-3 rounded-xl font-black text-[10px] uppercase tracking-widest transition-colors flex items-center justify-center gap-2">
              RESTABLECER TODO
            </button>
          </div>

          {/* SISTEMA INFO */}
          <div className="bg-[#0b1329] border border-nexus-800 rounded-2xl p-5 mb-4 space-y-3">
            <div className="flex justify-between items-center">
              <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">SISTEMA:</span>
              <span className="text-[10px] font-black text-white uppercase tracking-widest">NEXUS POS ENTERPRISE</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-[10px] font-black text-slate-500 uppercase tracking-widest">VERSIÓN:</span>
              <span className="text-[10px] font-black text-emerald-400 uppercase tracking-widest font-mono">V2.0 MASTER SOLID</span>
            </div>
            <div className="flex justify-between items-center pt-2 border-t border-nexus-800/60">
              <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">PROPIETARIO / DUEÑO:</span>
              <span className="text-[11px] font-black text-amber-400 uppercase tracking-wider">JOSUE HERNANDEZ GUTIERREZ</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">CONTACTO / TEL:</span>
              <span className="text-[11px] font-black text-sky-400 font-mono tracking-wider">9612765041</span>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}

// Icono faltante
function CheckCircle(props: any) {
  return (
    <svg {...props} xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
      <polyline points="22 4 12 14.01 9 11.01" />
    </svg>
  );
}